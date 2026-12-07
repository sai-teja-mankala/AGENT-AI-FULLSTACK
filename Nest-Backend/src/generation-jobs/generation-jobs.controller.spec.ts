import { ConfigService } from '@nestjs/config';
import { RmqContext } from '@nestjs/microservices';
import { Test, TestingModule } from '@nestjs/testing';
import { GenerationJobsController } from './generation-jobs.controller';
import { GenerationJobsService } from './generation-jobs.service';
import { InternalGenerationJobsController } from './internal-generation-jobs.controller';

describe('GenerationJobsController & InternalGenerationJobsController', () => {
  let controller: GenerationJobsController;
  let internalController: InternalGenerationJobsController;
  let service: jest.Mocked<GenerationJobsService>;

  beforeEach(async () => {
    const mockService = {
      listJobsAndResults: jest.fn(),
      getJobById: jest.fn(),
      cancelJob: jest.fn(),
      handleResultEvent: jest.fn(),
      getInternalJobStatus: jest.fn(),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [GenerationJobsController, InternalGenerationJobsController],
      providers: [
        { provide: GenerationJobsService, useValue: mockService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('secret') },
        },
      ],
    }).compile();

    controller = moduleRef.get(GenerationJobsController);
    internalController = moduleRef.get(InternalGenerationJobsController);
    service = moduleRef.get(GenerationJobsService);
  });

  it('routes public job/result/cancel endpoints and RMQ EventPattern to GenerationJobsService', async () => {
    service.listJobsAndResults.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    service.getJobById.mockResolvedValue({ id: 'j-1', status: 'COMPLETED' });
    service.cancelJob.mockResolvedValue({ id: 'j-1', status: 'CANCELLED' });

    expect(await controller.listJobs({ page: 1, limit: 20 })).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    expect(
      await controller.getAllResults({
        page: 2,
        limit: 10,
        assessmentId: 'a-1',
      }),
    ).toEqual({ items: [], total: 0, page: 1, limit: 20 });
    expect(service.listJobsAndResults).toHaveBeenCalledWith(2, 10, 'a-1');
    expect(await controller.getJobById('j-1')).toEqual({
      id: 'j-1',
      status: 'COMPLETED',
    });
    expect(await controller.cancelJob('j-1')).toEqual({
      id: 'j-1',
      status: 'CANCELLED',
    });

    const ctx = {} as RmqContext;
    await controller.onGenerationResult({ jobId: 'j-1', status: 'COMPLETED' }, ctx);
    expect(service.handleResultEvent).toHaveBeenCalledWith(
      { jobId: 'j-1', status: 'COMPLETED' },
      ctx,
    );
  });

  it('routes read-only internal status check for Django Celery worker', async () => {
    service.getInternalJobStatus.mockResolvedValue({
      jobId: 'j-1',
      status: 'QUEUED' as any,
      isActive: true,
      isCancelled: false,
      hasResult: false,
    });

    expect(await internalController.getStatus('j-1')).toMatchObject({
      isActive: true,
    });
  });
});
