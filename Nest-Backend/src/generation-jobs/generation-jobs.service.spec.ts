import { RmqContext } from '@nestjs/microservices';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { JobStatus } from '../database/enums';
import { LearningObjectivesService } from '../learning-objectives/learning-objectives.service';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';
import { GenerationJobsService } from './generation-jobs.service';

function createMockQueryRunner(overrides: Record<string, any> = {}) {
  const qr: any = {
    isTransactionActive: true,
    connect: jest.fn().mockResolvedValue(undefined),
    startTransaction: jest.fn().mockResolvedValue(undefined),
    commitTransaction: jest.fn().mockResolvedValue(undefined),
    rollbackTransaction: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockResolvedValue([]),
    ...overrides,
  };
  return { qr };
}

describe('GenerationJobsService', () => {
  let service: GenerationJobsService;
  let dataSourceMock: { createQueryRunner: jest.Mock };
  let rmqServiceMock: {
    publishGenerationTask: jest.Mock;
    handleResultRetryOrDeadLetter: jest.Mock;
  };
  let loServiceMock: {
    persistJobOutputInTx: jest.Mock;
    fetchQuestionsByJobInTx: jest.Mock;
  };

  beforeEach(async () => {
    dataSourceMock = { createQueryRunner: jest.fn() };
    rmqServiceMock = {
      publishGenerationTask: jest.fn(),
      handleResultRetryOrDeadLetter: jest.fn(),
    };
    loServiceMock = {
      persistJobOutputInTx: jest.fn().mockResolvedValue(2),
      fetchQuestionsByJobInTx: jest.fn().mockResolvedValue([]),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        GenerationJobsService,
        { provide: getDataSourceToken(), useValue: dataSourceMock },
        { provide: RabbitmqService, useValue: rmqServiceMock },
        { provide: LearningObjectivesService, useValue: loServiceMock },
      ],
    }).compile();

    service = moduleRef.get(GenerationJobsService);
  });

  it('returns read-only internal job status (isActive vs already completed)', async () => {
    const jobRow = {
      id: '11111111-1111-4111-8111-111111111111',
      status: JobStatus.QUEUED,
      result_payload: null as unknown,
    };

    const { qr } = createMockQueryRunner();
    qr.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM generation_jobs WHERE id = $1')) {
        return [jobRow];
      }
      if (sql.includes('COUNT(*)::text AS count FROM questions')) {
        return [{ count: '0' }];
      }
      return [];
    });
    dataSourceMock.createQueryRunner.mockReturnValue(qr);

    const res1 = await service.getInternalJobStatus(jobRow.id);
    expect(res1.isActive).toBe(true);
    expect(res1.hasResult).toBe(false);
    expect(res1.isCancelled).toBe(false);

    jobRow.status = JobStatus.COMPLETED;
    const res2 = await service.getInternalJobStatus(jobRow.id);
    expect(res2.isActive).toBe(false);
    expect(res2.hasResult).toBe(true);
  });

  it('dead-letters result messages with missing or invalid jobId immediately', async () => {
    rmqServiceMock.handleResultRetryOrDeadLetter.mockResolvedValue({
      action: 'dead_lettered',
      retryCount: 0,
    });

    const channel = { ack: jest.fn() };
    const msg = { properties: { headers: {} }, content: Buffer.from('{}') };
    const ctx = {
      getChannelRef: () => channel,
      getMessage: () => msg,
    } as unknown as RmqContext;

    await service.handleResultEvent(
      { jobId: 'not-a-uuid', status: 'COMPLETED' },
      ctx,
    );
    expect(rmqServiceMock.handleResultRetryOrDeadLetter).toHaveBeenCalledWith(
      channel,
      msg,
      { permanent: true },
    );
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('persists questions via LearningObjectivesService on COMPLETED and acks only after commit', async () => {
    const jobId = '11111111-1111-4111-8111-111111111111';
    const messageId = '33333333-3333-4333-8333-333333333333';
    const jobRow = {
      id: jobId,
      assessment_id: '22222222-2222-4222-8222-222222222222',
      learning_objective_id: null,
      status: JobStatus.RUNNING,
    };

    const { qr } = createMockQueryRunner();
    qr.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM processed_messages')) {
        return [];
      }
      if (sql.includes('FROM generation_jobs WHERE id = $1 FOR UPDATE')) {
        return [jobRow];
      }
      return [];
    });
    dataSourceMock.createQueryRunner.mockReturnValue(qr);

    const channel = { ack: jest.fn() };
    const msg = { properties: { headers: {} }, content: Buffer.from('{}') };
    const ctx = {
      getChannelRef: () => channel,
      getMessage: () => msg,
    } as unknown as RmqContext;

    await service.handleResultEvent(
      {
        jobId,
        messageId,
        messageType: 'generation.result',
        payload: {
          status: 'COMPLETED',
          output: [{ LearningObjective: 'LO1', questions: [] }],
        },
      },
      ctx,
    );

    expect(loServiceMock.persistJobOutputInTx).toHaveBeenCalledTimes(1);
    expect(qr.commitTransaction).toHaveBeenCalledTimes(1);
    expect(channel.ack).toHaveBeenCalledWith(msg);
  });

  it('ignores duplicate messageId deliveries cleanly', async () => {
    const jobId = '11111111-1111-4111-8111-111111111111';
    const messageId = '33333333-3333-4333-8333-333333333333';

    const { qr } = createMockQueryRunner();
    qr.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM processed_messages')) {
        return [{ message_id: messageId }];
      }
      return [];
    });
    dataSourceMock.createQueryRunner.mockReturnValue(qr);

    const channel = { ack: jest.fn() };
    const msg = { properties: { headers: {} }, content: Buffer.from('{}') };
    const ctx = {
      getChannelRef: () => channel,
      getMessage: () => msg,
    } as unknown as RmqContext;

    await service.handleResultEvent(
      {
        jobId,
        messageId,
        messageType: 'generation.result',
        payload: { status: 'COMPLETED', output: [] },
      },
      ctx,
    );

    expect(qr.commitTransaction).toHaveBeenCalledTimes(1);
    expect(channel.ack).toHaveBeenCalledWith(msg);
    expect(loServiceMock.persistJobOutputInTx).not.toHaveBeenCalled();
  });

  it('retries via handleResultRetryOrDeadLetter when DB transaction throws transient error', async () => {
    const jobId = '11111111-1111-4111-8111-111111111111';
    const messageId = '33333333-3333-4333-8333-333333333333';

    const { qr } = createMockQueryRunner();
    qr.connect.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    dataSourceMock.createQueryRunner.mockReturnValue(qr);
    rmqServiceMock.handleResultRetryOrDeadLetter.mockResolvedValue({
      action: 'retried',
      retryCount: 1,
    });

    const channel = { ack: jest.fn() };
    const msg = { properties: { headers: {} }, content: Buffer.from('{}') };
    const ctx = {
      getChannelRef: () => channel,
      getMessage: () => msg,
    } as unknown as RmqContext;

    await service.handleResultEvent(
      {
        jobId,
        messageId,
        payload: { status: 'COMPLETED', output: [] },
      },
      ctx,
    );

    expect(channel.ack).not.toHaveBeenCalled();
    expect(rmqServiceMock.handleResultRetryOrDeadLetter).toHaveBeenCalledWith(
      channel,
      msg,
      { permanent: false, retryDelayMs: 1500 },
    );
  });
});
