import { ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { AssessmentStatus, JobStatus, QuestionType } from '../database/enums';
import { GenerationJobsService } from '../generation-jobs/generation-jobs.service';
import { LearningObjectivesService } from '../learning-objectives/learning-objectives.service';
import { AssessmentsService } from './assessments.service';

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

describe('AssessmentsService', () => {
  let service: AssessmentsService;
  let dataSourceMock: { createQueryRunner: jest.Mock };
  let jobsServiceMock: {
    createPendingJobInTx: jest.Mock;
    dispatchJobById: jest.Mock;
  };
  let loServiceMock: {
    createForAssessmentInTx: jest.Mock;
    findByAssessmentInTx: jest.Mock;
  };

  beforeEach(async () => {
    dataSourceMock = { createQueryRunner: jest.fn() };
    jobsServiceMock = {
      createPendingJobInTx: jest.fn(),
      dispatchJobById: jest.fn(),
    };
    loServiceMock = {
      createForAssessmentInTx: jest.fn(),
      findByAssessmentInTx: jest.fn(),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        AssessmentsService,
        { provide: getDataSourceToken(), useValue: dataSourceMock },
        { provide: GenerationJobsService, useValue: jobsServiceMock },
        { provide: LearningObjectivesService, useValue: loServiceMock },
      ],
    }).compile();

    service = moduleRef.get(AssessmentsService);
  });

  it('creates assessment, delegates LOs, and enqueues pending job in one QueryRunner transaction', async () => {
    const { qr } = createMockQr();
    const now = new Date();
    const assessmentRow = {
      id: 'assess-1',
      title: 'Bio Test',
      description: null,
      owner_id: 'owner-1',
      duration_minutes: 45,
      version: 2,
      source_text: 'Photosynthesis text...',
      question_types: [QuestionType.MULTIPLE_CHOICE],
      difficulty_levels: ['Beginner'],
      number_of_questions: 1,
      locale: 'en-US',
      num_correct_options: null,
      num_incorrect_options: null,
      quality_rubric: null,
      quality_threshold: null,
      relevancy_threshold: null,
      ks_prioritize_enabled: false,
      research_config: null,
      status: AssessmentStatus.GENERATING,
      created_at: now,
      updated_at: now,
    };

    qr.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO assessments')) {
        return [assessmentRow];
      }
      if (sql.includes('SELECT * FROM assessments WHERE id = $1')) {
        return [assessmentRow];
      }
      if (sql.includes('FROM generation_jobs')) {
        return [];
      }
      return [];
    });
    dataSourceMock.createQueryRunner.mockReturnValue(qr);

    loServiceMock.createForAssessmentInTx.mockResolvedValue([
      {
        id: 'lo-1',
        external_uuid: 'lo-1',
        text: 'Explain light reactions',
        order_index: 0,
      },
    ]);
    loServiceMock.findByAssessmentInTx.mockResolvedValue({
      questionCount: 0,
      learningObjectives: [
        {
          id: 'lo-1',
          externalUuid: 'lo-1',
          text: 'Explain light reactions',
          orderIndex: 0,
          levelOfQuiz: null,
          isUploaded: false,
          questions: [],
        },
      ],
    });
    jobsServiceMock.createPendingJobInTx.mockResolvedValue({ id: 'job-1' });
    jobsServiceMock.dispatchJobById.mockResolvedValue(true);

    const result = await service.createAssessment({
      title: 'Bio Test',
      ownerId: 'owner-1',
      durationMinutes: 45,
      version: 2,
      sourceText: 'Photosynthesis text...',
      learningObjectives: [{ uuid: 'lo-1', text: 'Explain light reactions' }],
      questionTypes: [QuestionType.MULTIPLE_CHOICE],
      difficultyLevels: ['Beginner'],
      numberOfQuestions: 1,
      autoGenerate: true,
    });

    expect(loServiceMock.createForAssessmentInTx).toHaveBeenCalledTimes(1);
    expect(loServiceMock.findByAssessmentInTx).toHaveBeenCalledWith(qr, 'assess-1');
    expect(jobsServiceMock.createPendingJobInTx).toHaveBeenCalledTimes(1);
    expect(jobsServiceMock.dispatchJobById).toHaveBeenCalledWith('job-1');
    expect(result.triggeredJobId).toBe('job-1');
    expect(result.ownerId).toBe('owner-1');
    expect(result.durationMinutes).toBe(45);
    expect(result.version).toBe(2);
  });

  it('rejects duplicate assessment generation when an active job already exists', async () => {
    const { qr } = createMockQr();
    qr.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM assessments')) {
        return [{ id: 'assess-1', status: AssessmentStatus.GENERATING }];
      }
      if (sql.includes('FROM generation_jobs')) {
        return [{ id: 'active-job-1', status: JobStatus.RUNNING }];
      }
      return [];
    });
    dataSourceMock.createQueryRunner.mockReturnValue(qr);

    await expect(
      service.triggerAssessmentGeneration('assess-1'),
    ).rejects.toThrow(ConflictException);
    expect(qr.rollbackTransaction).toHaveBeenCalledTimes(1);
  });
});
