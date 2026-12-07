import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { RmqContext } from '@nestjs/microservices';
import { InjectDataSource } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { DataSource, QueryRunner } from 'typeorm';
import { runInTransaction } from '../common/db/transaction.helper';
import {
  AssessmentStatus,
  JobScope,
  JobStatus,
  TERMINAL_JOB_STATUSES,
} from '../database/enums';
import { LearningObjectivesService } from '../learning-objectives/learning-objectives.service';
import {
  GenerationJobRow,
  RawPipelineLoGroup,
} from '../learning-objectives/question-persistence.helper';
import { rmqHelpers } from '../rabbitmq/rabbitmq.helpers';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';

export interface GenerationResultEventData {
  messageType?: string;
  schemaVersion?: number;
  messageId?: string;
  jobId?: string;
  timestamp?: string;
  status?: string;
  claimToken?: string;
  output?: RawPipelineLoGroup[];
  pipelineStats?: Record<string, unknown>;
  pipelineErrors?: unknown[];
  errorReason?: string;
  payload?: {
    status?: string;
    claimToken?: string;
    output?: RawPipelineLoGroup[];
    pipelineStats?: Record<string, unknown>;
    pipelineErrors?: unknown[];
    errorReason?: string;
  };
}

@Injectable()
export class GenerationJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GenerationJobsService.name);
  private relayTimer: NodeJS.Timeout | null = null;
  private isRelaying = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly rabbitmqService: RabbitmqService,
    private readonly learningObjectivesService: LearningObjectivesService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Math.max(
      1000,
      Number(process.env.OUTBOX_RELAY_INTERVAL_MS || 10000),
    );
    this.relayTimer = setInterval(() => {
      void this.relayPendingJobs();
    }, intervalMs);
  }

  onModuleDestroy(): void {
    if (this.relayTimer) {
      clearInterval(this.relayTimer);
      this.relayTimer = null;
    }
  }

  async createPendingJobInTx(
    qr: QueryRunner,
    params: {
      assessmentId: string;
      learningObjectiveId?: string | null;
      scope: JobScope;
      requestPayloadBuilder: (jobId: string) => Record<string, unknown>;
    },
  ): Promise<GenerationJobRow> {
    const jobId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const requestPayload = params.requestPayloadBuilder(jobId);

    const rows: GenerationJobRow[] = await qr.query(
      `
      INSERT INTO generation_jobs (
        id, assessment_id, learning_objective_id, scope, status,
        message_id, request_payload, publish_attempts, next_publish_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 0, NOW())
      RETURNING *
      `,
      [
        jobId,
        params.assessmentId,
        params.learningObjectiveId ?? null,
        params.scope,
        JobStatus.PENDING_PUBLISH,
        messageId,
        JSON.stringify(requestPayload),
      ],
    );
    return rows[0];
  }

  async dispatchJobById(jobId: string): Promise<boolean> {
    const job = await runInTransaction(this.dataSource, async (qr) => {
      const rows: GenerationJobRow[] = await qr.query(
        `
        SELECT id, assessment_id, learning_objective_id, scope, status,
               message_id, request_payload, publish_attempts
        FROM generation_jobs
        WHERE id = $1
          AND status = $2
        FOR UPDATE SKIP LOCKED
        `,
        [jobId, JobStatus.PENDING_PUBLISH],
      );
      if (!rows.length) {
        return null;
      }
      await qr.query(
        `
        UPDATE generation_jobs
        SET publish_attempts = publish_attempts + 1,
            next_publish_at = NOW() + INTERVAL '15 seconds',
            updated_at = NOW()
        WHERE id = $1
        `,
        [jobId],
      );
      return rows[0];
    });

    if (!job) {
      return false;
    }

    return this.publishClaimedOutboxRow(job);
  } 

  async relayPendingJobs(): Promise<void> {
    if (this.isRelaying) {
      return;
    }
    this.isRelaying = true;
    try {
      const pendingRows = await runInTransaction(this.dataSource, async (qr) => {
        const rows: GenerationJobRow[] = await qr.query(
          `
          SELECT id, assessment_id, learning_objective_id, scope, status,
                 message_id, request_payload, publish_attempts
          FROM generation_jobs
          WHERE status = $1
            AND (next_publish_at IS NULL OR next_publish_at <= NOW())
          ORDER BY created_at ASC
          LIMIT 10
          FOR UPDATE SKIP LOCKED
          `,
          [JobStatus.PENDING_PUBLISH],
        );
        for (const row of rows) {
          await qr.query(
            `
            UPDATE generation_jobs
            SET publish_attempts = publish_attempts + 1,
                next_publish_at = NOW() + INTERVAL '15 seconds',
                updated_at = NOW()
            WHERE id = $1
            `,
            [row.id],
          );
        }
        return rows;
      });

      for (const row of pendingRows) {
        await this.publishClaimedOutboxRow(row);
      }
    } catch (error) {
      this.logger.warn(
        `Outbox relay tick skipped/failed (will retry): ${(error as Error).message}`,
      );
    } finally {
      this.isRelaying = false;
    }
  }

  private async publishClaimedOutboxRow(row: {
    id: string;
    assessment_id: string;
    learning_objective_id: string | null;
    scope: string;
    message_id: string;
    request_payload: Record<string, unknown>;
    publish_attempts: number;
  }): Promise<boolean> {
    const envelope = rmqHelpers.createEnvelope(
      rmqHelpers.topology.queues.generationTask.routingKey,
      row.id,
      {
        assessmentId: row.assessment_id,
        learningObjectiveId: row.learning_objective_id,
        scope: row.scope,
        pipelineInput: row.request_payload,
      },
      { messageId: row.message_id },
    );

    try {
      await this.rabbitmqService.publishGenerationTask(envelope);
      await runInTransaction(this.dataSource, async (qr) => {
        await qr.query(
          `
          UPDATE generation_jobs
          SET status = $1,
              next_publish_at = NULL,
              updated_at = NOW()
          WHERE id = $2
            AND status = $3
          `,
          [JobStatus.QUEUED, row.id, JobStatus.PENDING_PUBLISH],
        );
      });
      return true;
    } catch (error) {
      const attempts = Number(row.publish_attempts || 0) + 1;
      const delaySec = Math.min(60, Math.pow(2, Math.min(attempts, 6)));
      this.logger.warn(
        `Failed to publish job ${row.id} to RabbitMQ (attempt ${attempts}): ${(error as Error).message}`,
      );
      try {
        await runInTransaction(this.dataSource, async (qr) => {
          await qr.query(
            `
            UPDATE generation_jobs
            SET next_publish_at = NOW() + ($1 || ' seconds')::interval,
                updated_at = NOW()
            WHERE id = $2
              AND status = $3
            `,
            [String(delaySec), row.id, JobStatus.PENDING_PUBLISH],
          );
        });
      } catch (dbErr) {
        this.logger.warn(
          `Failed to update backoff for job ${row.id}: ${(dbErr as Error).message}`,
        );
      }
      return false;
    }
  }

  async listJobsAndResults(
    page = 1,
    limit = 20,
    assessmentId?: string,
  ): Promise<{
    items: Record<string, unknown>[];
    total: number;
    page: number;
    limit: number;
  }> {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const offset = (safePage - 1) * safeLimit;

    return runInTransaction(this.dataSource, async (qr) => {
      const countSql = assessmentId
        ? `SELECT COUNT(*)::text AS total FROM generation_jobs WHERE assessment_id = $1`
        : `SELECT COUNT(*)::text AS total FROM generation_jobs`;
      const countRows: Array<{ total: string }> = await qr.query(
        countSql,
        assessmentId ? [assessmentId] : [],
      );
      const total = Number(countRows[0]?.total || 0);

      const listSql = assessmentId
        ? `
          SELECT j.*, a.title AS assessment_title
          FROM generation_jobs j
          LEFT JOIN assessments a ON a.id = j.assessment_id
          WHERE j.assessment_id = $1
          ORDER BY j.created_at DESC
          LIMIT $2 OFFSET $3
        `
        : `
          SELECT j.*, a.title AS assessment_title
          FROM generation_jobs j
          LEFT JOIN assessments a ON a.id = j.assessment_id
          ORDER BY j.created_at DESC
          LIMIT $1 OFFSET $2
        `;
      const jobs: Array<GenerationJobRow & { assessment_title: string | null }> =
        await qr.query(
          listSql,
          assessmentId
            ? [assessmentId, safeLimit, offset]
            : [safeLimit, offset],
        );

      const items = await Promise.all(
        jobs.map(async (job) => {
          const questions =
            await this.learningObjectivesService.fetchQuestionsByJobInTx(
              qr,
              job.id,
            );

          return {
            id: job.id,
            assessmentId: job.assessment_id,
            assessmentTitle: job.assessment_title || null,
            learningObjectiveId: job.learning_objective_id,
            scope: job.scope,
            status: job.status,
            errorReason: job.error_reason,
            pipelineStats: job.pipeline_stats,
            pipelineErrors: job.pipeline_errors,
            questionCount: questions.length,
            questions,
            resultPayload: job.result_payload,
            createdAt: job.created_at,
            startedAt: job.started_at,
            completedAt: job.completed_at,
          };
        }),
      );

      return { items, total, page: safePage, limit: safeLimit };
    });
  }

  async getJobById(jobId: string): Promise<Record<string, unknown>> {
    return runInTransaction(this.dataSource, async (qr) => {
      const rows: Array<GenerationJobRow & { assessment_title: string | null }> =
        await qr.query(
          `
          SELECT j.*, a.title AS assessment_title
          FROM generation_jobs j
          LEFT JOIN assessments a ON a.id = j.assessment_id
          WHERE j.id = $1
          `,
          [jobId],
        );
      if (!rows.length) {
        throw new NotFoundException(`Job ${jobId} not found`);
      }

      const job = rows[0];
      const questions =
        await this.learningObjectivesService.fetchQuestionsByJobInTx(qr, job.id);

      return {
        id: job.id,
        assessmentId: job.assessment_id,
        assessmentTitle: job.assessment_title || null,
        learningObjectiveId: job.learning_objective_id,
        scope: job.scope,
        status: job.status,
        errorReason: job.error_reason,
        pipelineStats: job.pipeline_stats,
        pipelineErrors: job.pipeline_errors,
        questions,
        resultPayload: job.result_payload,
        createdAt: job.created_at,
        startedAt: job.started_at,
        completedAt: job.completed_at,
      };
    });
  }

  async cancelJob(jobId: string): Promise<Record<string, unknown>> {
    return runInTransaction(this.dataSource, async (qr) => {
      const rows: GenerationJobRow[] = await qr.query(
        `SELECT * FROM generation_jobs WHERE id = $1 FOR UPDATE`,
        [jobId],
      );
      if (!rows.length) {
        throw new NotFoundException(`Job ${jobId} not found`);
      }

      const job = rows[0];
      if (job.status === JobStatus.CANCELLED) {
        return { id: job.id, status: job.status };
      }

      if (
        job.status === JobStatus.COMPLETED ||
        job.status === JobStatus.FAILED
      ) {
        throw new ConflictException(
          `Job ${jobId} is already in terminal state ${job.status}`,
        );
      }

      await qr.query(
        `
        UPDATE generation_jobs
        SET status = $1,
            error_reason = 'Cancelled by user',
            completed_at = NOW(),
            updated_at = NOW()
        WHERE id = $2
        `,
        [JobStatus.CANCELLED, job.id],
      );

      const countRows: Array<{ count: string }> = await qr.query(
        `SELECT COUNT(*)::text AS count FROM questions WHERE assessment_id = $1`,
        [job.assessment_id],
      );
      const nextAssessStatus =
        Number(countRows[0]?.count || 0) > 0
          ? AssessmentStatus.READY
          : AssessmentStatus.DRAFT;

      await qr.query(
        `UPDATE assessments SET status = $1, updated_at = NOW() WHERE id = $2`,
        [nextAssessStatus, job.assessment_id],
      );

      return { id: job.id, status: JobStatus.CANCELLED };
    });
  }

  async getInternalJobStatus(jobId: string): Promise<{
    jobId: string;
    status: JobStatus;
    isActive: boolean;
    isCancelled: boolean;
    hasResult: boolean;
  }> {
    return runInTransaction(this.dataSource, async (qr) => {
      const rows: GenerationJobRow[] = await qr.query(
        `SELECT id, status, result_payload FROM generation_jobs WHERE id = $1`,
        [jobId],
      );
      if (!rows.length) {
        throw new NotFoundException(`Job ${jobId} not found`);
      }

      const job = rows[0];
      const countRows: Array<{ count: string }> = await qr.query(
        `SELECT COUNT(*)::text AS count FROM questions WHERE generation_job_id = $1`,
        [job.id],
      );
      const persistedCount = Number(countRows[0]?.count || 0);
      const hasResult =
        job.status === JobStatus.COMPLETED ||
        persistedCount > 0 ||
        (Array.isArray(job.result_payload) && job.result_payload.length > 0);
      const isCancelled = job.status === JobStatus.CANCELLED;
      const isActive =
        !isCancelled && !hasResult && job.status !== JobStatus.FAILED;

      return {
        jobId: job.id,
        status: job.status as JobStatus,
        isActive,
        isCancelled,
        hasResult,
      };
    });
  }

  async handleResultEvent(
    rawData: GenerationResultEventData,
    context: RmqContext,
  ): Promise<void> {
    const channel = context.getChannelRef();
    const originalMsg = context.getMessage();

    const inner = rawData?.payload || rawData;
    const jobId = rawData?.jobId;
    const messageId = rawData?.messageId || crypto.randomUUID();
    const messageType = rawData?.messageType || 'generation.result';
    const eventStatus = (inner?.status || rawData?.status || '').toUpperCase();

    if (!jobId || !this.isUuid(jobId)) {
      this.logger.error(
        `Invalid or missing jobId in result message: ${JSON.stringify(rawData)}`,
      );
      await this.rabbitmqService.handleResultRetryOrDeadLetter(channel, originalMsg, {
        permanent: true,
      });
      return;
    }

    try {
      await runInTransaction(this.dataSource, async (qr) => {
        if (this.isUuid(messageId)) {
          const existing: Array<{ message_id: string }> = await qr.query(
            `SELECT message_id FROM processed_messages WHERE message_id = $1`,
            [messageId],
          );
          if (existing.length) {
            this.logger.debug(`Duplicate result message ${messageId} ignored`);
            return;
          }
        }

        const jobRows: GenerationJobRow[] = await qr.query(
          `SELECT * FROM generation_jobs WHERE id = $1 FOR UPDATE`,
          [jobId],
        );
        if (!jobRows.length) {
          throw new BadRequestException(`Unknown jobId ${jobId}`);
        }

        const job = jobRows[0];
        const currentStatus = job.status as JobStatus;

        if (eventStatus === JobStatus.RUNNING) {
          if (!TERMINAL_JOB_STATUSES.has(currentStatus)) {
            await qr.query(
              `
              UPDATE generation_jobs
              SET status = $1,
                  started_at = COALESCE(started_at, NOW()),
                  claim_token = COALESCE(claim_token, $2),
                  updated_at = NOW()
              WHERE id = $3
              `,
              [JobStatus.RUNNING, inner?.claimToken ?? null, job.id],
            );
            await qr.query(
              `UPDATE assessments SET status = $1, updated_at = NOW() WHERE id = $2`,
              [AssessmentStatus.GENERATING, job.assessment_id],
            );
          }
        } else if (eventStatus === JobStatus.COMPLETED) {
          if (
            currentStatus === JobStatus.COMPLETED ||
            currentStatus === JobStatus.CANCELLED
          ) {
            this.logger.warn(
              `Ignoring COMPLETED event for job ${job.id} already in status ${currentStatus}`,
            );
          } else {
            const output = Array.isArray(inner?.output) ? inner.output : [];
            const savedCount =
              await this.learningObjectivesService.persistJobOutputInTx(
                qr,
                job,
                output,
              );
            const stats =
              inner?.pipelineStats ||
              (output[0]?.pipeline_stats as Record<string, unknown> | undefined) ||
              null;
            const errors =
              inner?.pipelineErrors ||
              (output[0]?.pipeline_errors as unknown[] | undefined) ||
              null;

            await qr.query(
              `
              UPDATE generation_jobs
              SET status = $1,
                  result_payload = $2::jsonb,
                  pipeline_stats = $3::jsonb,
                  pipeline_errors = $4::jsonb,
                  error_reason = NULL,
                  completed_at = NOW(),
                  updated_at = NOW()
              WHERE id = $5
              `,
              [
                JobStatus.COMPLETED,
                JSON.stringify(output),
                stats ? JSON.stringify(stats) : null,
                errors ? JSON.stringify(errors) : null,
                job.id,
              ],
            );

            await qr.query(
              `UPDATE assessments SET status = $1, updated_at = NOW() WHERE id = $2`,
              [AssessmentStatus.READY, job.assessment_id],
            );
            this.logger.log(
              `Job ${job.id} COMPLETED: persisted ${savedCount} questions for assessment ${job.assessment_id}`,
            );
          }
        } else if (eventStatus === JobStatus.CANCELLED) {
          if (!TERMINAL_JOB_STATUSES.has(currentStatus)) {
            await qr.query(
              `
              UPDATE generation_jobs
              SET status = $1,
                  error_reason = $2,
                  completed_at = NOW(),
                  updated_at = NOW()
              WHERE id = $3
              `,
              [
                JobStatus.CANCELLED,
                inner?.errorReason || 'Job cancelled during execution',
                job.id,
              ],
            );
            await this.refreshAssessmentStatusAfterFailureInTx(
              qr,
              job.assessment_id,
              AssessmentStatus.DRAFT,
            );
          }
        } else {
          if (
            currentStatus !== JobStatus.COMPLETED &&
            currentStatus !== JobStatus.CANCELLED
          ) {
            await qr.query(
              `
              UPDATE generation_jobs
              SET status = $1,
                  error_reason = $2,
                  pipeline_errors = $3::jsonb,
                  pipeline_stats = $4::jsonb,
                  completed_at = NOW(),
                  updated_at = NOW()
              WHERE id = $5
              `,
              [
                JobStatus.FAILED,
                inner?.errorReason || 'Question generation failed',
                inner?.pipelineErrors
                  ? JSON.stringify(inner.pipelineErrors)
                  : null,
                inner?.pipelineStats ? JSON.stringify(inner.pipelineStats) : null,
                job.id,
              ],
            );
            await this.refreshAssessmentStatusAfterFailureInTx(
              qr,
              job.assessment_id,
              AssessmentStatus.FAILED,
            );
          }
        }

        if (this.isUuid(messageId)) {
          await qr.query(
            `
            INSERT INTO processed_messages (message_id, job_id, message_type)
            VALUES ($1, $2, $3)
            ON CONFLICT (message_id) DO NOTHING
            `,
            [messageId, job.id, messageType],
          );
        }
      });

      channel.ack(originalMsg);
    } catch (error) {
      const permanent = error instanceof BadRequestException;
      this.logger.error(
        `Failed to process result event for job ${jobId} (permanent=${permanent}): ${(error as Error).message}`,
      );
      await this.rabbitmqService.handleResultRetryOrDeadLetter(channel, originalMsg, {
        permanent,
        retryDelayMs: permanent ? 0 : 1500,
      });
    }
  }

  private async refreshAssessmentStatusAfterFailureInTx(
    qr: QueryRunner,
    assessmentId: string,
    fallbackStatus: AssessmentStatus,
  ): Promise<void> {
    const countRows: Array<{ count: string }> = await qr.query(
      `SELECT COUNT(*)::text AS count FROM questions WHERE assessment_id = $1`,
      [assessmentId],
    );
    const nextStatus =
      Number(countRows[0]?.count || 0) > 0
        ? AssessmentStatus.READY
        : fallbackStatus;
    await qr.query(
      `UPDATE assessments SET status = $1, updated_at = NOW() WHERE id = $2`,
      [nextStatus, assessmentId],
    );
  }

  private isUuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    );
  }
}
