import { ServiceUnavailableException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  let controller: HealthController;
  let dataSourceMock: { createQueryRunner: jest.Mock };
  let rmqMock: { isConnected: jest.Mock };

  beforeEach(async () => {
    dataSourceMock = { createQueryRunner: jest.fn() };
    rmqMock = { isConnected: jest.fn() };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: getDataSourceToken(), useValue: dataSourceMock },
        { provide: RabbitmqService, useValue: rmqMock },
      ],
    }).compile();

    controller = moduleRef.get(HealthController);
  });

  it('returns ok when PostgreSQL and RabbitMQ are both up', async () => {
    dataSourceMock.createQueryRunner.mockReturnValue({
      isTransactionActive: true,
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      query: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
    });
    rmqMock.isConnected.mockReturnValue(true);

    expect(await controller.check()).toEqual({
      status: 'ok',
      database: 'up',
      rabbitmq: 'up',
    });
  });

  it('throws 503 ServiceUnavailableException when PostgreSQL is down', async () => {
    dataSourceMock.createQueryRunner.mockReturnValue({
      isTransactionActive: false,
      connect: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      release: jest.fn().mockResolvedValue(undefined),
    });
    rmqMock.isConnected.mockReturnValue(true);

    await expect(controller.check()).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});
