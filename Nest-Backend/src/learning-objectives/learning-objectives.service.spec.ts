import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { QuestionType } from '../database/enums';
import { FewShotRegeneratorService } from './few-shot-regenerator.service';
import { LearningObjectivesService } from './learning-objectives.service';

function createMockQr() {
  const qr: any = {
    isTransactionActive: true,
    connect: jest.fn().mockResolvedValue(undefined),
    startTransaction: jest.fn().mockResolvedValue(undefined),
    commitTransaction: jest.fn().mockResolvedValue(undefined),
    rollbackTransaction: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockResolvedValue([]),
  };
  return { qr };
}

describe('LearningObjectivesService', () => {
  let service: LearningObjectivesService;
  let dataSourceMock: { createQueryRunner: jest.Mock };
  let fewShotMock: { regenerateQuestion: jest.Mock };

  beforeEach(async () => {
    dataSourceMock = { createQueryRunner: jest.fn() };
    fewShotMock = { regenerateQuestion: jest.fn() };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        LearningObjectivesService,
        { provide: getDataSourceToken(), useValue: dataSourceMock },
        { provide: FewShotRegeneratorService, useValue: fewShotMock },
      ],
    }).compile();

    service = moduleRef.get(LearningObjectivesService);
  });

  it('fetches learning objectives and nested questions by assessmentId via raw QueryRunner SQL', async () => {
    const { qr } = createMockQr();
    const now = new Date();
    qr.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM assessments')) {
        return [{ id: 'a-1' }];
      }
      if (sql.includes('FROM learning_objectives')) {
        return [
          {
            id: 'lo-1',
            assessment_id: 'a-1',
            external_uuid: 'ext-1',
            text: 'Explain photosynthesis',
            order_index: 0,
            level_of_quiz: 'Beginner',
            is_uploaded: false,
            created_at: now,
            updated_at: now,
          },
        ];
      }
      if (sql.includes('FROM questions')) {
        return [
          {
            id: 'q-1',
            assessment_id: 'a-1',
            learning_objective_id: 'lo-1',
            generation_job_id: 'job-1',
            question_type: QuestionType.MULTIPLE_CHOICE,
            ai_generated_difficulty: 'Beginner',
            question_text: 'What absorbs light?',
            is_uploaded: false,
            order_index: 0,
            regeneration_count: 0,
            column_a_answers: null,
            column_b_answers: null,
            created_at: now,
            updated_at: now,
          },
        ];
      }
      if (sql.includes('FROM question_options')) {
        return [
          {
            id: 'opt-1',
            question_id: 'q-1',
            answer_text: 'Chlorophyll',
            is_correct: true,
            explanation: 'Yes',
            order_index: 0,
          },
        ];
      }
      if (sql.includes('FROM matching_pairs')) {
        return [];
      }
      return [];
    });
    dataSourceMock.createQueryRunner.mockReturnValue(qr);

    const res = await service.getByAssessment('a-1');
    expect(res.assessmentId).toBe('a-1');
    expect(res.questionCount).toBe(1);
    expect(res.learningObjectives).toHaveLength(1);
    expect(res.learningObjectives[0].questions).toHaveLength(1);
  });

  it('throws NotFoundException when loId does not belong to assessmentId', async () => {
    const { qr } = createMockQr();
    dataSourceMock.createQueryRunner.mockReturnValue(qr);

    await expect(
      service.getLearningObjectiveQuestions('a-1', 'wrong-lo'),
    ).rejects.toThrow(NotFoundException);
  });

  it('preserves 6-option count during scoped single-question regeneration', async () => {
    const { qr } = createMockQr();
    const now = new Date();
    let regeneratedSaved = false;

    const existingOptions = Array.from({ length: 6 }, (_, i) => ({
      id: `o-${i + 1}`,
      question_id: 'q-1',
      answer_text: `Opt ${i + 1}`,
      is_correct: i === 0,
      explanation: 'Exp',
      order_index: i,
    }));

    qr.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INNER JOIN learning_objectives')) {
        return [
          {
            id: 'q-1',
            question_type: QuestionType.MULTIPLE_CHOICE,
            ai_generated_difficulty: 'Intermediate',
            question_text: 'Old question?',
            lo_text: 'Explain photosynthesis',
            source_text: 'Chlorophyll absorbs sunlight.',
            locale: 'en-US',
            num_correct_options: null,
            num_incorrect_options: null,
          },
        ];
      }
      if (sql.includes('SELECT id, is_correct FROM question_options')) {
        return existingOptions.map((o) => ({ id: o.id, is_correct: o.is_correct }));
      }
      if (sql.includes('FOR UPDATE')) {
        return [
          {
            id: 'q-1',
            question_type: QuestionType.MULTIPLE_CHOICE,
            regeneration_count: 0,
          },
        ];
      }
      if (sql.includes('UPDATE questions')) {
        regeneratedSaved = true;
        return [];
      }
      if (sql.includes('FROM questions')) {
        return [
          {
            id: 'q-1',
            assessment_id: 'assess-1',
            learning_objective_id: 'lo-1',
            generation_job_id: 'job-1',
            question_type: QuestionType.MULTIPLE_CHOICE,
            ai_generated_difficulty: 'Intermediate',
            question_text: regeneratedSaved
              ? 'New 6-option question?'
              : 'Old question?',
            is_uploaded: false,
            order_index: 0,
            regeneration_count: regeneratedSaved ? 1 : 0,
            column_a_answers: null,
            column_b_answers: null,
            created_at: now,
            updated_at: now,
          },
        ];
      }
      if (sql.includes('FROM question_options')) {
        return existingOptions;
      }
      return [];
    });
    dataSourceMock.createQueryRunner.mockReturnValue(qr);

    fewShotMock.regenerateQuestion.mockResolvedValue({
      questionText: 'New 6-option question?',
      answer: existingOptions.map((o) => ({
        answerText: o.answer_text,
        isCorrect: o.is_correct,
        explanation: o.explanation,
      })),
    });

    const updated = await service.regenerateQuestion('assess-1', 'lo-1', 'q-1', {
      instructions: 'Keep 6 choices',
    });

    expect(fewShotMock.regenerateQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        previousOptionCount: 6,
        previousCorrectCount: 1,
      }),
    );

    const executedSql = qr.query.mock.calls.map(([s]: [string]) => s.trim());
    expect(
      executedSql.some((s: string) => s.startsWith('DELETE FROM question_options')),
    ).toBe(true);
    expect(
      executedSql.filter((s: string) => s.startsWith('INSERT INTO question_options')),
    ).toHaveLength(6);
    expect(updated.regenerationCount).toBe(1);
  });

  it('regenerates MATCHING questions and replaces matching_pairs inside QueryRunner tx', async () => {
    const { qr } = createMockQr();
    const now = new Date();
    let updatedPairs = false;

    qr.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INNER JOIN learning_objectives')) {
        return [
          {
            id: 'q-m1',
            question_type: QuestionType.MATCHING,
            ai_generated_difficulty: 'Beginner',
            question_text: 'Match items',
            lo_text: 'LO',
            source_text: 'Text',
            locale: 'en-US',
            num_correct_options: null,
            num_incorrect_options: null,
          },
        ];
      }
      if (sql.includes('SELECT id, is_correct FROM question_options')) {
        return [];
      }
      if (sql.includes('FOR UPDATE')) {
        return [
          {
            id: 'q-m1',
            question_type: QuestionType.MATCHING,
            regeneration_count: 0,
          },
        ];
      }
      if (sql.includes('UPDATE questions')) {
        updatedPairs = true;
        return [];
      }
      if (sql.includes('FROM questions')) {
        return [
          {
            id: 'q-m1',
            assessment_id: 'assess-1',
            learning_objective_id: 'lo-1',
            generation_job_id: 'job-1',
            question_type: QuestionType.MATCHING,
            ai_generated_difficulty: 'Beginner',
            question_text: updatedPairs ? 'Match updated items' : 'Match items',
            is_uploaded: false,
            order_index: 0,
            regeneration_count: updatedPairs ? 1 : 0,
            column_a_answers: [{ label: 'Option-A', text: 'T1' }],
            column_b_answers: [{ label: 'Option-A', text: 'D1' }],
            created_at: now,
            updated_at: now,
          },
        ];
      }
      if (sql.includes('FROM matching_pairs')) {
        return [
          {
            id: 'p-1',
            question_id: 'q-m1',
            term: 'T1',
            definition: 'D1',
            explanation: 'E1',
            order_index: 0,
          },
        ];
      }
      return [];
    });
    dataSourceMock.createQueryRunner.mockReturnValue(qr);

    fewShotMock.regenerateQuestion.mockResolvedValue({
      questionText: 'Match updated items',
      column_a_answers: [{ label: 'Option-A', text: 'T1' }],
      column_b_answers: [{ label: 'Option-A', text: 'D1' }],
      answers: [{ term: 'T1', definition: 'D1', explanation: 'E1' }],
    });

    const updated = (await service.regenerateQuestion(
      'assess-1',
      'lo-1',
      'q-m1',
    )) as any;

    const executedSql = qr.query.mock.calls.map(([s]: [string]) => s.trim());
    expect(
      executedSql.some((s: string) => s.startsWith('DELETE FROM matching_pairs')),
    ).toBe(true);
    expect(
      executedSql.filter((s: string) => s.startsWith('INSERT INTO matching_pairs')),
    ).toHaveLength(1);
    expect(updated.answers).toHaveLength(1);
  });
});
