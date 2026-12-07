import { QueryRunner } from 'typeorm';
import { QuestionType } from '../database/enums';

export interface AssessmentRow {
  id: string;
  title: string;
  description: string | null;
  owner_id: string | null;
  duration_minutes: number | null;
  version: number;
  source_text: string;
  question_types: string[];
  difficulty_levels: string[];
  number_of_questions: number;
  locale: string;
  num_correct_options: number | null;
  num_incorrect_options: number | null;
  quality_rubric: string | null;
  quality_threshold: number | null;
  relevancy_threshold: number | null;
  ks_prioritize_enabled: boolean;
  research_config: { generationModel?: string; validationModel?: string } | null;
  status: string;
  created_at: Date;
  updated_at: Date;
}

export interface LearningObjectiveRow {
  id: string;
  assessment_id: string;
  external_uuid: string | null;
  text: string;
  order_index: number;
  level_of_quiz: string | null;
  is_uploaded: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface QuestionRow {
  id: string;
  assessment_id: string;
  learning_objective_id: string;
  generation_job_id: string | null;
  question_type: string;
  ai_generated_difficulty: string;
  question_text: string;
  is_uploaded: boolean;
  order_index: number;
  regeneration_count: number;
  column_a_answers: Array<{ label: string; text: string }> | null;
  column_b_answers: Array<{ label: string; text: string }> | null;
  created_at: Date;
  updated_at: Date;
}

export interface QuestionOptionRow {
  id: string;
  question_id: string;
  answer_text: string;
  is_correct: boolean;
  explanation: string;
  order_index: number;
}

export interface MatchingPairRow {
  id: string;
  question_id: string;
  term: string;
  definition: string;
  explanation: string;
  order_index: number;
}

export interface GenerationJobRow {
  id: string;
  assessment_id: string;
  learning_objective_id: string | null;
  scope: string;
  status: string;
  message_id: string;
  request_payload: Record<string, unknown>;
  result_payload: unknown | null;
  pipeline_stats: Record<string, unknown> | null;
  pipeline_errors: unknown[] | null;
  error_reason: string | null;
  publish_attempts: number;
  next_publish_at: Date | null;
  claim_token: string | null;
  claimed_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface RawPipelineAnswer {
  answerId?: string;
  answerText?: string;
  answer?: string;
  isCorrect?: boolean;
  correct?: boolean;
  explanation?: string;
}

export interface RawPipelineMatchingPair {
  term: string;
  definition: string;
  explanation?: string;
}

export interface RawPipelineQuestion {
  id?: string;
  questionType?: string;
  aiGeneratedDifficulty?: string;
  questionText?: string;
  question?: string;
  isUploaded?: boolean;
  answer?: RawPipelineAnswer[];
  answers?: RawPipelineAnswer[] | RawPipelineMatchingPair[];
  column_a_answers?: Array<{ label: string; text: string }>;
  column_b_answers?: Array<{ label: string; text: string }>;
}

export interface RawPipelineLoGroup {
  LearningObjective?: string;
  LevelOfQuiz?: string;
  questions?: RawPipelineQuestion[];
  pipeline_errors?: unknown[];
  pipeline_stats?: Record<string, unknown>;
}

export function buildPipelinePayloadForAssessment(
  assessment: AssessmentRow,
  learningObjectives: LearningObjectiveRow[],
  jobId: string,
  options?: {
    overrideQuestionTypes?: string[];
    overrideDifficultyLevels?: string[];
    overrideNumberOfQuestions?: number;
  },
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    assessment_container_id: assessment.id,
    task_id: jobId,
    learningObjectives: learningObjectives.map((lo) => ({
      uuid: lo.external_uuid || lo.id,
      id: lo.id,
      text: lo.text,
    })),
    questionTypes: options?.overrideQuestionTypes || assessment.question_types,
    difficultyLevels:
      options?.overrideDifficultyLevels || assessment.difficulty_levels,
    numberOfQuestions:
      options?.overrideNumberOfQuestions ?? assessment.number_of_questions,
    locale: assessment.locale,
    sourceText: assessment.source_text,
    ksPrioritizeEnabled: assessment.ks_prioritize_enabled,
  };

  if (assessment.num_correct_options != null) {
    payload.numCorrectOptions = assessment.num_correct_options;
  }
  if (assessment.num_incorrect_options != null) {
    payload.numIncorrectOptions = assessment.num_incorrect_options;
  }
  if (assessment.quality_rubric) {
    payload.qualityRubric = assessment.quality_rubric;
  }
  if (assessment.quality_threshold != null) {
    payload.qualityThreshold = assessment.quality_threshold;
  }
  if (assessment.relevancy_threshold != null) {
    payload.relevancyThreshold = assessment.relevancy_threshold;
  }
  if (assessment.research_config) {
    payload.research = assessment.research_config;
  }

  return payload;
}

export async function fetchSerializedQuestionsInTx(
  qr: QueryRunner,
  whereClauseSql: string,
  params: unknown[],
) {
  const questions: QuestionRow[] = await qr.query(
    `
    SELECT id, assessment_id, learning_objective_id, generation_job_id,
           question_type, ai_generated_difficulty, question_text, is_uploaded,
           order_index, regeneration_count, column_a_answers, column_b_answers,
           created_at, updated_at
    FROM questions
    WHERE ${whereClauseSql}
    ORDER BY order_index ASC, created_at ASC
    `,
    params,
  );

  if (!questions.length) {
    return [];
  }

  const questionIds = questions.map((q) => q.id);
  const options: QuestionOptionRow[] = await qr.query(
    `
    SELECT id, question_id, answer_text, is_correct, explanation, order_index
    FROM question_options
    WHERE question_id = ANY($1::uuid[])
    ORDER BY order_index ASC
    `,
    [questionIds],
  );

  const pairs: MatchingPairRow[] = await qr.query(
    `
    SELECT id, question_id, term, definition, explanation, order_index
    FROM matching_pairs
    WHERE question_id = ANY($1::uuid[])
    ORDER BY order_index ASC
    `,
    [questionIds],
  );

  const optionsByQ = new Map<string, QuestionOptionRow[]>();
  for (const opt of options) {
    const list = optionsByQ.get(opt.question_id) || [];
    list.push(opt);
    optionsByQ.set(opt.question_id, list);
  }

  const pairsByQ = new Map<string, MatchingPairRow[]>();
  for (const pair of pairs) {
    const list = pairsByQ.get(pair.question_id) || [];
    list.push(pair);
    pairsByQ.set(pair.question_id, list);
  }

  return questions.map((q) =>
    serializeQuestionRow(q, optionsByQ.get(q.id) || [], pairsByQ.get(q.id) || []),
  );
}

export async function persistPipelineOutputInTx(
  qr: QueryRunner,
  job: Pick<GenerationJobRow, 'id' | 'assessment_id' | 'learning_objective_id'>,
  output: RawPipelineLoGroup[],
): Promise<number> {
  const assessmentLos: LearningObjectiveRow[] = await qr.query(
    `
    SELECT id, assessment_id, external_uuid, text, order_index, level_of_quiz,
           is_uploaded, created_at, updated_at
    FROM learning_objectives
    WHERE assessment_id = $1
    ORDER BY order_index ASC
    `,
    [job.assessment_id],
  );

  if (job.learning_objective_id) {
    await qr.query(
      `DELETE FROM questions WHERE assessment_id = $1 AND learning_objective_id = $2`,
      [job.assessment_id, job.learning_objective_id],
    );
  } else {
    await qr.query(`DELETE FROM questions WHERE assessment_id = $1`, [
      job.assessment_id,
    ]);
  }

  let savedCount = 0;

  for (const loGroup of output) {
    const groupText = (loGroup.LearningObjective || '').trim().toLowerCase();
    let targetLo: LearningObjectiveRow | undefined;

    if (job.learning_objective_id) {
      targetLo = assessmentLos.find((lo) => lo.id === job.learning_objective_id);
    } else {
      targetLo = assessmentLos.find(
        (lo) => lo.text.trim().toLowerCase() === groupText,
      );
    }

    if (!targetLo && assessmentLos.length === 1) {
      targetLo = assessmentLos[0];
    }
    if (!targetLo) {
      continue;
    }

    if (loGroup.LevelOfQuiz) {
      await qr.query(
        `UPDATE learning_objectives SET level_of_quiz = $1, updated_at = NOW() WHERE id = $2`,
        [loGroup.LevelOfQuiz, targetLo.id],
      );
    }

    const rawQuestions = Array.isArray(loGroup.questions)
      ? loGroup.questions
      : [];
    for (let qIdx = 0; qIdx < rawQuestions.length; qIdx += 1) {
      const rawQ = rawQuestions[qIdx];
      const qType = rawQ.questionType || QuestionType.MULTIPLE_CHOICE;
      const colA =
        qType === QuestionType.MATCHING
          ? JSON.stringify(rawQ.column_a_answers || [])
          : null;
      const colB =
        qType === QuestionType.MATCHING
          ? JSON.stringify(rawQ.column_b_answers || [])
          : null;

      const insertedQuestions: Array<{ id: string }> = await qr.query(
        `
        INSERT INTO questions (
          assessment_id, learning_objective_id, generation_job_id,
          question_type, ai_generated_difficulty, question_text,
          is_uploaded, order_index, column_a_answers, column_b_answers
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)
        RETURNING id
        `,
        [
          job.assessment_id,
          targetLo.id,
          job.id,
          qType,
          rawQ.aiGeneratedDifficulty || loGroup.LevelOfQuiz || 'Intermediate',
          rawQ.questionText || rawQ.question || '',
          Boolean(rawQ.isUploaded ?? false),
          qIdx,
          colA,
          colB,
        ],
      );

      const savedQuestionId = insertedQuestions[0].id;
      savedCount += 1;

      if (qType === QuestionType.MATCHING) {
        const pairs = (rawQ.answers || []) as RawPipelineMatchingPair[];
        for (let pIdx = 0; pIdx < pairs.length; pIdx += 1) {
          const pair = pairs[pIdx];
          await qr.query(
            `
            INSERT INTO matching_pairs (question_id, term, definition, explanation, order_index)
            VALUES ($1, $2, $3, $4, $5)
            `,
            [
              savedQuestionId,
              pair.term || '',
              pair.definition || '',
              pair.explanation || '',
              pIdx,
            ],
          );
        }
      } else {
        const answerList = (rawQ.answer ||
          rawQ.answers ||
          []) as RawPipelineAnswer[];
        for (let oIdx = 0; oIdx < answerList.length; oIdx += 1) {
          const opt = answerList[oIdx];
          await qr.query(
            `
            INSERT INTO question_options (question_id, answer_text, is_correct, explanation, order_index)
            VALUES ($1, $2, $3, $4, $5)
            `,
            [
              savedQuestionId,
              opt.answerText || opt.answer || '',
              opt.isCorrect !== undefined
                ? Boolean(opt.isCorrect)
                : Boolean(opt.correct),
              opt.explanation || '',
              oIdx,
            ],
          );
        }
      }
    }
  }

  return savedCount;
}

export function serializeQuestionRow(
  question: QuestionRow,
  options: QuestionOptionRow[] = [],
  matchingPairs: MatchingPairRow[] = [],
) {
  const base = {
    id: question.id,
    learningObjectiveId: question.learning_objective_id,
    assessmentId: question.assessment_id,
    generationJobId: question.generation_job_id,
    questionType: question.question_type,
    aiGeneratedDifficulty: question.ai_generated_difficulty,
    questionText: question.question_text,
    isUploaded: question.is_uploaded,
    orderIndex: question.order_index,
    regenerationCount: question.regeneration_count,
    createdAt: question.created_at,
    updatedAt: question.updated_at,
  };

  if (question.question_type === QuestionType.MATCHING) {
    return {
      ...base,
      column_a_answers: question.column_a_answers || [],
      column_b_answers: question.column_b_answers || [],
      answers: matchingPairs
        .slice()
        .sort((a, b) => a.order_index - b.order_index)
        .map((pair) => ({
          id: pair.id,
          term: pair.term,
          definition: pair.definition,
          explanation: pair.explanation,
        })),
    };
  }

  return {
    ...base,
    answer: options
      .slice()
      .sort((a, b) => a.order_index - b.order_index)
      .map((opt) => ({
        answerId: opt.id,
        answerText: opt.answer_text,
        isCorrect: opt.is_correct,
        explanation: opt.explanation,
      })),
  };
}
