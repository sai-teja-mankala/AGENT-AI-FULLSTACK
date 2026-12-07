import { Test, TestingModule } from '@nestjs/testing';
import { LearningObjectivesController } from './learning-objectives.controller';
import { LearningObjectivesService } from './learning-objectives.service';

describe('LearningObjectivesController', () => {
  let controller: LearningObjectivesController;
  let service: jest.Mocked<LearningObjectivesService>;

  beforeEach(async () => {
    const mockService = {
      getByAssessment: jest.fn(),
      getLearningObjectiveQuestions: jest.fn(),
      regenerateQuestion: jest.fn(),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [LearningObjectivesController],
      providers: [
        { provide: LearningObjectivesService, useValue: mockService },
      ],
    }).compile();

    controller = moduleRef.get(LearningObjectivesController);
    service = moduleRef.get(LearningObjectivesService);
  });

  it('fetches all learning objectives and questions by assessmentId', async () => {
    service.getByAssessment.mockResolvedValue({
      assessmentId: 'a-1',
      questionCount: 2,
      learningObjectives: [],
    });

    const result = await controller.findAllByAssessment('a-1');
    expect(service.getByAssessment).toHaveBeenCalledWith('a-1');
    expect(result.questionCount).toBe(2);
  });

  it('fetches questions for a specific learning objective under an assessment', async () => {
    service.getLearningObjectiveQuestions.mockResolvedValue({
      id: 'lo-1',
      assessmentId: 'a-1',
      questions: [],
    } as any);

    const result = await controller.findQuestionsByLearningObjective(
      'a-1',
      'lo-1',
    );
    expect(service.getLearningObjectiveQuestions).toHaveBeenCalledWith(
      'a-1',
      'lo-1',
    );
    expect(result.id).toBe('lo-1');
  });

  it('regenerates an individual question scoped by assessmentId and loId', async () => {
    service.regenerateQuestion.mockResolvedValue({
      id: 'q-1',
      regenerationCount: 1,
    } as any);

    const result = await controller.regenerateSingleQuestion(
      'a-1',
      'lo-1',
      'q-1',
      { instructions: 'Keep 5 options', difficultyLevel: 'Intermediate' },
    );

    expect(service.regenerateQuestion).toHaveBeenCalledWith(
      'a-1',
      'lo-1',
      'q-1',
      { instructions: 'Keep 5 options', difficultyLevel: 'Intermediate' },
    );
    expect(result.regenerationCount).toBe(1);
  });
});
