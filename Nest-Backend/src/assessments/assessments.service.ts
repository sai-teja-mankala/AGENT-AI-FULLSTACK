import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { runInTransaction } from '../common/db/transaction.helper';
import {
  AssessmentStatus,
  JobScope,
  JobStatus,
} from '../database/enums';
import { GenerationJobsService } from '../generation-jobs/generation-jobs.service';
import { LearningObjectivesService } from '../learning-objectives/learning-objectives.service';
import {
  AssessmentRow,
  buildPipelinePayloadForAssessment,
  GenerationJobRow,
  LearningObjectiveRow,
} from '../learning-objectives/question-persistence.helper';
import { CreateAssessmentDto } from './dto/create-assessment.dto';
import {
  GenerateAssessmentDto,
  RegenerateLoDto,
} from './dto/regenerate.dto';

const ACTIVE_JOB_STATUSES = [
  JobStatus.PENDING_PUBLISH,
  JobStatus.QUEUED,
  JobStatus.RUNNING,
];

@Injectable()
export class AssessmentsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly generationJobsService: GenerationJobsService,
    private readonly learningObjectivesService: LearningObjectivesService,
  ) {}

  async createAssessment(dto: CreateAssessmentDto): Promise<Record<string, unknown>> {
    const autoGenerate = Boolean(dto.autoGenerate);
    const initialStatus = autoGenerate
      ? AssessmentStatus.GENERATING
      : AssessmentStatus.DRAFT;

    const { assessmentId, jobId } = await runInTransaction(this.dataSource, async (qr) => {
      const inserted: AssessmentRow[] = await qr.query(
        `
        INSERT INTO assessments (
          title, description, owner_id, duration_minutes, version,
          source_text, question_types, difficulty_levels, number_of_questions,
          locale, num_correct_options, num_incorrect_options, quality_rubric,
          quality_threshold, relevancy_threshold, ks_prioritize_enabled,
          research_config, status
        )
        VALUES (
          $1, $2, $3, $4, $5,
          $6, $7::jsonb, $8::jsonb, $9,
          $10, $11, $12, $13,
          $14, $15, $16,
          $17::jsonb, $18
        )
        RETURNING *
        `,
        [
          dto.title,
          dto.description ?? null,
          dto.ownerId ?? null,
          dto.durationMinutes ?? null,
          dto.version ?? 1,
          dto.sourceText,
          JSON.stringify(dto.questionTypes),
          JSON.stringify(dto.difficultyLevels),
          dto.numberOfQuestions,
          dto.locale || 'en-US',
          dto.numCorrectOptions ?? null,
          dto.numIncorrectOptions ?? null,
          dto.qualityRubric ?? null,
          dto.qualityThreshold ?? null,
          dto.relevancyThreshold ?? null,
          Boolean(dto.ksPrioritizeEnabled ?? false),
          dto.research ? JSON.stringify(dto.research) : null,
          initialStatus,
        ],
      );

      const savedAssessment = inserted[0];
      const savedLos =
        await this.learningObjectivesService.createForAssessmentInTx(
          qr,
          savedAssessment.id,
          dto.learningObjectives,
        );

      let createdJobId: string | null = null;
      if (autoGenerate) {
        const job = await this.generationJobsService.createPendingJobInTx(qr, {
          assessmentId: savedAssessment.id,
          scope: JobScope.ASSESSMENT,
          requestPayloadBuilder: (newJobId) =>
            buildPipelinePayloadForAssessment(savedAssessment, savedLos, newJobId),
        });
        createdJobId = job.id;
      }

      return { assessmentId: savedAssessment.id, jobId: createdJobId };
    });

    if (jobId) {
      await this.generationJobsService.dispatchJobById(jobId);
    }

    const detail = await this.getAssessmentById(assessmentId);
    return {
      ...detail,
      triggeredJobId: jobId,
    };
  }

  async listAssessments(page = 1, limit = 20): Promise<{
    items: Record<string, unknown>[];
    total: number;
    page: number;
    limit: number;
  }> {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const offset = (safePage - 1) * safeLimit;

    return runInTransaction(this.dataSource, async (qr) => {
      const countRows: Array<{ total: string }> = await qr.query(
        `SELECT COUNT(*)::text AS total FROM assessments`,
      );
      const total = Number(countRows[0]?.total || 0);

      const rows: Array<
        AssessmentRow & {
          lo_count: string;
          question_count: string;
          latest_job: Record<string, unknown> | null;
        }
      > = await qr.query(
        `
        SELECT a.*,
               (SELECT COUNT(*) FROM learning_objectives lo WHERE lo.assessment_id = a.id)::text AS lo_count,
               (SELECT COUNT(*) FROM questions q WHERE q.assessment_id = a.id)::text AS question_count,
               (
                 SELECT jsonb_build_object(
                   'id', j.id,
                   'status', j.status,
                   'scope', j.scope,
                   'errorReason', j.error_reason,
                   'createdAt', j.created_at,
                   'completedAt', j.completed_at
                 )
                 FROM generation_jobs j
                 WHERE j.assessment_id = a.id
                 ORDER BY j.created_at DESC
                 LIMIT 1
               ) AS latest_job
        FROM assessments a
        ORDER BY a.created_at DESC
        LIMIT $1 OFFSET $2
        `,
        [safeLimit, offset],
      );

      const items = rows.map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        ownerId: row.owner_id,
        durationMinutes: row.duration_minutes,
        version: row.version,
        ksPrioritizeEnabled: row.ks_prioritize_enabled,
        questionTypes: row.question_types,
        difficultyLevels: row.difficulty_levels,
        numberOfQuestions: row.number_of_questions,
        locale: row.locale,
        status: row.status,
        learningObjectiveCount: Number(row.lo_count || 0),
        questionCount: Number(row.question_count || 0),
        latestJob: row.latest_job || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));

      return { items, total, page: safePage, limit: safeLimit };
    });
  }

  async getAssessmentById(assessmentId: string): Promise<Record<string, unknown>> {
    return runInTransaction(this.dataSource, async (qr) => {
      const assessmentRows: AssessmentRow[] = await qr.query(
        `SELECT * FROM assessments WHERE id = $1`,
        [assessmentId],
      );
      if (!assessmentRows.length) {
        throw new NotFoundException(`Assessment ${assessmentId} not found`);
      }
      const assessment = assessmentRows[0];

      const { questionCount, learningObjectives } =
        await this.learningObjectivesService.findByAssessmentInTx(
          qr,
          assessmentId,
        );

      const jobs: GenerationJobRow[] = await qr.query(
        `
        SELECT id, scope, learning_objective_id, status, error_reason,
               pipeline_stats, created_at, started_at, completed_at
        FROM generation_jobs
        WHERE assessment_id = $1
        ORDER BY created_at DESC
        LIMIT 10
        `,
        [assessmentId],
      );

      return {
        id: assessment.id,
        title: assessment.title,
        description: assessment.description,
        ownerId: assessment.owner_id,
        durationMinutes: assessment.duration_minutes,
        version: assessment.version,
        sourceText: assessment.source_text,
        questionTypes: assessment.question_types,
        difficultyLevels: assessment.difficulty_levels,
        numberOfQuestions: assessment.number_of_questions,
        locale: assessment.locale,
        numCorrectOptions: assessment.num_correct_options,
        numIncorrectOptions: assessment.num_incorrect_options,
        qualityRubric: assessment.quality_rubric,
        qualityThreshold: assessment.quality_threshold,
        relevancyThreshold: assessment.relevancy_threshold,
        ksPrioritizeEnabled: assessment.ks_prioritize_enabled,
        research: assessment.research_config,
        status: assessment.status,
        hasQuestions: questionCount > 0,
        questionCount,
        learningObjectives,
        jobs: jobs.map((j) => ({
          id: j.id,
          scope: j.scope,
          learningObjectiveId: j.learning_objective_id,
          status: j.status,
          errorReason: j.error_reason,
          pipelineStats: j.pipeline_stats,
          createdAt: j.created_at,
          startedAt: j.started_at,
          completedAt: j.completed_at,
        })),
        createdAt: assessment.created_at,
        updatedAt: assessment.updated_at,
      };
    });
  }

  async triggerAssessmentGeneration(
    assessmentId: string,
    dto?: GenerateAssessmentDto,
  ): Promise<Record<string, unknown>> {
    const job = await runInTransaction(this.dataSource, async (qr) => {
      const assessmentRows: AssessmentRow[] = await qr.query(
        `SELECT * FROM assessments WHERE id = $1 FOR UPDATE`,
        [assessmentId],
      );
      if (!assessmentRows.length) {
        throw new NotFoundException(`Assessment ${assessmentId} not found`);
      }

      const activeJobs: Array<{ id: string; status: string }> = await qr.query(
        `
        SELECT id, status
        FROM generation_jobs
        WHERE assessment_id = $1
          AND scope = $2
          AND status = ANY($3::varchar[])
        LIMIT 1
        `,
        [assessmentId, JobScope.ASSESSMENT, ACTIVE_JOB_STATUSES],
      );
      if (activeJobs.length) {
        throw new ConflictException(
          `An assessment-level generation job (${activeJobs[0].id}) is already ${activeJobs[0].status}`,
        );
      }

      const los: LearningObjectiveRow[] = await qr.query(
        `
        SELECT id, assessment_id, external_uuid, text, order_index, level_of_quiz,
               is_uploaded, created_at, updated_at
        FROM learning_objectives
        WHERE assessment_id = $1
        ORDER BY order_index ASC
        `,
        [assessmentId],
      );
      if (!los.length) {
        throw new NotFoundException(
          `Assessment ${assessmentId} has no learning objectives`,
        );
      }

      const current = assessmentRows[0];
      const nextTypes = dto?.questionTypes || current.question_types;
      const nextDiffs = dto?.difficultyLevels || current.difficulty_levels;
      const nextCount = dto?.numberOfQuestions ?? current.number_of_questions;

      const updatedRows: AssessmentRow[] = await qr.query(
        `
        UPDATE assessments
        SET question_types = $1::jsonb,
            difficulty_levels = $2::jsonb,
            number_of_questions = $3,
            status = $4,
            updated_at = NOW()
        WHERE id = $5
        RETURNING *
        `,
        [
          JSON.stringify(nextTypes),
          JSON.stringify(nextDiffs),
          nextCount,
          AssessmentStatus.GENERATING,
          assessmentId,
        ],
      );

      const updatedAssessment = updatedRows[0];
      return this.generationJobsService.createPendingJobInTx(qr, {
        assessmentId: updatedAssessment.id,
        scope: JobScope.ASSESSMENT,
        requestPayloadBuilder: (newJobId) =>
          buildPipelinePayloadForAssessment(updatedAssessment, los, newJobId, {
            overrideQuestionTypes: dto?.questionTypes,
            overrideDifficultyLevels: dto?.difficultyLevels,
            overrideNumberOfQuestions: dto?.numberOfQuestions,
          }),
      });
    });

    await this.generationJobsService.dispatchJobById(job.id);
    return this.generationJobsService.getJobById(job.id);
  }

  async regenerateLearningObjective(
    assessmentId: string,
    loId: string,
    dto?: RegenerateLoDto,
  ): Promise<Record<string, unknown>> {
    const job = await runInTransaction(this.dataSource, async (qr) => {
      const assessmentRows: AssessmentRow[] = await qr.query(
        `SELECT * FROM assessments WHERE id = $1`,
        [assessmentId],
      );
      if (!assessmentRows.length) {
        throw new NotFoundException(`Assessment ${assessmentId} not found`);
      }

      const loRows: LearningObjectiveRow[] = await qr.query(
        `
        SELECT id, assessment_id, external_uuid, text, order_index, level_of_quiz,
               is_uploaded, created_at, updated_at
        FROM learning_objectives
        WHERE id = $1 AND assessment_id = $2
        `,
        [loId, assessmentId],
      );
      if (!loRows.length) {
        throw new NotFoundException(
          `Learning objective ${loId} not found on assessment ${assessmentId}`,
        );
      }

      const activeJobs: Array<{ id: string; status: string }> = await qr.query(
        `
        SELECT id, status
        FROM generation_jobs
        WHERE assessment_id = $1
          AND learning_objective_id = $2
          AND status = ANY($3::varchar[])
        LIMIT 1
        `,
        [assessmentId, loId, ACTIVE_JOB_STATUSES],
      );
      if (activeJobs.length) {
        throw new ConflictException(
          `Regeneration job ${activeJobs[0].id} is already ${activeJobs[0].status} for learning objective ${loId}`,
        );
      }

      await qr.query(
        `UPDATE assessments SET status = $1, updated_at = NOW() WHERE id = $2`,
        [AssessmentStatus.GENERATING, assessmentId],
      );

      const assessment = assessmentRows[0];
      const targetLo = loRows[0];
      return this.generationJobsService.createPendingJobInTx(qr, {
        assessmentId: assessment.id,
        learningObjectiveId: targetLo.id,
        scope: JobScope.LEARNING_OBJECT,
        requestPayloadBuilder: (newJobId) =>
          buildPipelinePayloadForAssessment(assessment, [targetLo], newJobId, {
            overrideQuestionTypes: dto?.questionTypes,
            overrideDifficultyLevels: dto?.difficultyLevels,
            overrideNumberOfQuestions: dto?.numberOfQuestions,
          }),
      });
    });

    await this.generationJobsService.dispatchJobById(job.id);
    return this.generationJobsService.getJobById(job.id);
  }
}
