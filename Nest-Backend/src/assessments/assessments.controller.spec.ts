import { Test, TestingModule } from '@nestjs/testing';
import { QuestionType } from '../database/enums';
import { AssessmentsController } from './assessments.controller';
import { AssessmentsService } from './assessments.service';

describe('AssessmentsController', () => {
  let controller: AssessmentsController;
  let service: jest.Mocked<AssessmentsService>;

  beforeEach(async () => {
    const mockService = {
      createAssessment: jest.fn(),
      listAssessments: jest.fn(),
      getAssessmentById: jest.fn(),
      triggerAssessmentGeneration: jest.fn(),
      regenerateLearningObjective: jest.fn(),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [AssessmentsController],
      providers: [{ provide: AssessmentsService, useValue: mockService }],
    }).compile();

    controller = moduleRef.get(AssessmentsController);
    service = moduleRef.get(AssessmentsService);
  });

  it('creates an assessment with metadata and delegates to AssessmentsService', async () => {
    const dto = {
      title: 'Photosynthesis Quiz',
      ownerId: 'author-1',
      durationMinutes: 30,
      version: 1,
      sourceText: 'Plants convert sunlight into chemical energy.',
      learningObjectives: [{ text: 'Explain photosynthesis' }],
      questionTypes: [QuestionType.MULTIPLE_CHOICE],
      difficultyLevels: ['Beginner'],
      numberOfQuestions: 2,
      autoGenerate: true,
    };
    service.createAssessment.mockResolvedValue({
      id: 'a-1',
      triggeredJobId: 'j-1',
    });

    const result = await controller.create(dto);
    expect(service.createAssessment).toHaveBeenCalledWith(dto);
    expect(result).toEqual({ id: 'a-1', triggeredJobId: 'j-1' });
  });

  it('lists assessments with normalized pagination query', async () => {
    service.listAssessments.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });

    const result = await controller.findAll({ page: 1, limit: 20 });
    expect(service.listAssessments).toHaveBeenCalledWith(1, 20);
    expect(result.total).toBe(0);
  });

  it('fetches assessment details and triggers assessment/LO LangGraph generation', async () => {
    service.getAssessmentById.mockResolvedValue({ id: 'a-1', hasQuestions: true });
    service.triggerAssessmentGeneration.mockResolvedValue({
      id: 'j-2',
      status: 'QUEUED',
    });
    service.regenerateLearningObjective.mockResolvedValue({
      id: 'j-3',
      scope: 'LEARNING_OBJECT',
    });

    expect(await controller.findOne('a-1')).toEqual({
      id: 'a-1',
      hasQuestions: true,
    });
    expect(
      await controller.generateAssessment('a-1', { numberOfQuestions: 3 }),
    ).toEqual({
      id: 'j-2',
      status: 'QUEUED',
    });
    expect(await controller.regenerateLearningObjective('a-1', 'lo-1', {})).toEqual({
      id: 'j-3',
      scope: 'LEARNING_OBJECT',
    });
  });
});
