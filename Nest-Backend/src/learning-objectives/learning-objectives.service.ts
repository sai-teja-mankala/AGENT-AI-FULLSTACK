import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryRunner } from 'typeorm';
import { runInTransaction } from '../common/db/transaction.helper';
import { QuestionType } from '../database/enums';
import {
  FewShotRegeneratorService,
  RegeneratedMatchingResult,
  RegeneratedMcqResult,
} from './few-shot-regenerator.service';
import {
  fetchSerializedQuestionsInTx,
  GenerationJobRow,
  LearningObjectiveRow,
  persistPipelineOutputInTx,
  QuestionOptionRow,
  RawPipelineLoGroup,
} from './question-persistence.helper';

@Injectable()
export class LearningObjectivesService {
  private readonly logger = new Logger(LearningObjectivesService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly fewShotRegenerator: FewShotRegeneratorService,
  ) {}

  async createForAssessmentInTx(
    qr: QueryRunner,
    assessmentId: string,
    items: Array<{ uuid?: string; text: string }>,
  ): Promise<LearningObjectiveRow[]> {
    const saved: LearningObjectiveRow[] = [];
    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx];
      const rows: LearningObjectiveRow[] = await qr.query(
        `
        INSERT INTO learning_objectives (assessment_id, external_uuid, text, order_index, is_uploaded)
        VALUES ($1, $2, $3, $4, false)
        RETURNING id, assessment_id, external_uuid, text, order_index, level_of_quiz,
                  is_uploaded, created_at, updated_at
        `,
        [assessmentId, item.uuid || null, item.text, idx],
      );
      saved.push(rows[0]);
    }
    return saved;
  }

  /**
   * Fetches all learning objectives and their nested questions for an assessment
   * inside an active QueryRunner transaction using raw SQL.
   */
  async findByAssessmentInTx(qr: QueryRunner, assessmentId: string) {
    const learningObjectives: LearningObjectiveRow[] = await qr.query(
      `
      SELECT id, assessment_id, external_uuid, text, order_index, level_of_quiz,
             is_uploaded, created_at, updated_at
      FROM learning_objectives
      WHERE assessment_id = $1
      ORDER BY order_index ASC
      `,
      [assessmentId],
    );

    const questions = await fetchSerializedQuestionsInTx(
      qr,
      'assessment_id = $1',
      [assessmentId],
    );

    const questionsByLo = new Map<string, typeof questions>();
    for (const q of questions) {
      const list = questionsByLo.get(q.learningObjectiveId) || [];
      list.push(q);
      questionsByLo.set(q.learningObjectiveId, list);
    }

    return {
      questionCount: questions.length,
      learningObjectives: learningObjectives.map((lo) => ({
        id: lo.id,
        assessmentId: lo.assessment_id,
        externalUuid: lo.external_uuid,
        text: lo.text,
        description: lo.text,
        orderIndex: lo.order_index,
        levelOfQuiz: lo.level_of_quiz,
        isUploaded: lo.is_uploaded,
        createdAt: lo.created_at,
        updatedAt: lo.updated_at,
        questions: questionsByLo.get(lo.id) || [],
      })),
    };
  }

  async getByAssessment(assessmentId: string) {
    return runInTransaction(this.dataSource, async (qr) => {
      const existing: Array<{ id: string }> = await qr.query(
        `SELECT id FROM assessments WHERE id = $1`,
        [assessmentId],
      );
      if (!existing.length) {
        throw new NotFoundException(`Assessment ${assessmentId} not found`);
      }

      const data = await this.findByAssessmentInTx(qr, assessmentId);
      return { assessmentId, ...data };
    });
  }

  async getLearningObjectiveQuestions(assessmentId: string, loId: string) {
    return runInTransaction(this.dataSource, async (qr) => {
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

      const lo = loRows[0];
      const questions = await fetchSerializedQuestionsInTx(
        qr,
        'assessment_id = $1 AND learning_objective_id = $2',
        [assessmentId, loId],
      );

      return {
        id: lo.id,
        assessmentId: lo.assessment_id,
        externalUuid: lo.external_uuid,
        text: lo.text,
        description: lo.text,
        orderIndex: lo.order_index,
        levelOfQuiz: lo.level_of_quiz,
        isUploaded: lo.is_uploaded,
        questions,
      };
    });
  }

  async regenerateQuestion(
    assessmentId: string,
    loId: string,
    questionId: string,
    options?: {
      instructions?: string;
      difficultyLevel?: string;
    },
  ) {
    const context = await runInTransaction(this.dataSource, async (qr) => {
      const rows: Array<{
        id: string;
        question_type: string;
        ai_generated_difficulty: string;
        question_text: string;
        lo_text: string;
        source_text: string;
        locale: string;
        num_correct_options: number | null;
        num_incorrect_options: number | null;
      }> = await qr.query(
        `
        SELECT q.id, q.question_type, q.ai_generated_difficulty, q.question_text,
               lo.text AS lo_text,
               a.source_text, a.locale, a.num_correct_options, a.num_incorrect_options
        FROM questions q
        INNER JOIN learning_objectives lo ON lo.id = q.learning_objective_id
        INNER JOIN assessments a ON a.id = q.assessment_id
        WHERE q.id = $1 AND q.learning_objective_id = $2 AND q.assessment_id = $3
        `,
        [questionId, loId, assessmentId],
      );

      if (!rows.length) {
        throw new NotFoundException(
          `Question ${questionId} not found under learning objective ${loId} of assessment ${assessmentId}`,
        );
      }

      const row = rows[0];
      const existingOptions: QuestionOptionRow[] = await qr.query(
        `SELECT id, is_correct FROM question_options WHERE question_id = $1`,
        [questionId],
      );

      return {
        questionType: row.question_type,
        difficultyLevel:
          options?.difficultyLevel ||
          row.ai_generated_difficulty ||
          'Intermediate',
        learningObjectiveText: row.lo_text,
        sourceText: row.source_text,
        locale: row.locale,
        previousQuestionText: row.question_text,
        numCorrectOptions: row.num_correct_options,
        numIncorrectOptions: row.num_incorrect_options,
        previousOptionCount: existingOptions.length || undefined,
        previousCorrectCount:
          existingOptions.filter((opt) => opt.is_correct).length || undefined,
      };
    });

    const regenerated = await this.fewShotRegenerator.regenerateQuestion({
      ...context,
      instructions: options?.instructions,
    });

    return runInTransaction(this.dataSource, async (qr) => {
      const locked: Array<{ id: string; question_type: string; regeneration_count: number }> =
        await qr.query(
          `
          SELECT id, question_type, regeneration_count
          FROM questions
          WHERE id = $1 AND learning_objective_id = $2 AND assessment_id = $3
          FOR UPDATE
          `,
          [questionId, loId, assessmentId],
        );

      if (!locked.length) {
        throw new NotFoundException(
          `Question ${questionId} not found under learning objective ${loId} of assessment ${assessmentId}`,
        );
      }

      if (locked[0].question_type === QuestionType.MATCHING) {
        const m = regenerated as RegeneratedMatchingResult;
        await qr.query(
          `
          UPDATE questions
          SET question_text = $1,
              ai_generated_difficulty = $2,
              regeneration_count = regeneration_count + 1,
              column_a_answers = $3::jsonb,
              column_b_answers = $4::jsonb,
              updated_at = NOW()
          WHERE id = $5
          `,
          [
            m.questionText,
            context.difficultyLevel,
            JSON.stringify(m.column_a_answers),
            JSON.stringify(m.column_b_answers),
            questionId,
          ],
        );

        await qr.query(`DELETE FROM matching_pairs WHERE question_id = $1`, [
          questionId,
        ]);
        for (let idx = 0; idx < m.answers.length; idx += 1) {
          const pair = m.answers[idx];
          await qr.query(
            `
            INSERT INTO matching_pairs (question_id, term, definition, explanation, order_index)
            VALUES ($1, $2, $3, $4, $5)
            `,
            [
              questionId,
              pair.term,
              pair.definition,
              pair.explanation || '',
              idx,
            ],
          );
        }
      } else {
        const mcq = regenerated as RegeneratedMcqResult;
        await qr.query(
          `
          UPDATE questions
          SET question_text = $1,
              ai_generated_difficulty = $2,
              regeneration_count = regeneration_count + 1,
              updated_at = NOW()
          WHERE id = $3
          `,
          [mcq.questionText, context.difficultyLevel, questionId],
        );

        await qr.query(`DELETE FROM question_options WHERE question_id = $1`, [
          questionId,
        ]);
        for (let idx = 0; idx < mcq.answer.length; idx += 1) {
          const opt = mcq.answer[idx];
          await qr.query(
            `
            INSERT INTO question_options (question_id, answer_text, is_correct, explanation, order_index)
            VALUES ($1, $2, $3, $4, $5)
            `,
            [
              questionId,
              opt.answerText,
              Boolean(opt.isCorrect),
              opt.explanation || '',
              idx,
            ],
          );
        }
      }

      const reloaded = await fetchSerializedQuestionsInTx(qr, 'id = $1', [
        questionId,
      ]);
      this.logger.log(
        `Question ${questionId} (assessment=${assessmentId}, lo=${loId}) regenerated`,
      );
      return reloaded[0];
    });
  }

  async persistJobOutputInTx(
    qr: QueryRunner,
    job: Pick<GenerationJobRow, 'id' | 'assessment_id' | 'learning_objective_id'>,
    output: RawPipelineLoGroup[],
  ): Promise<number> {
    return persistPipelineOutputInTx(qr, job, output);
  }

  async fetchQuestionsByJobInTx(qr: QueryRunner, jobId: string) {
    return fetchSerializedQuestionsInTx(qr, 'generation_job_id = $1', [jobId]);
  }
}
