import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect, AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import { MessageEnvelope, rmqHelpers } from './rabbitmq.helpers';

@Injectable()
export class RabbitmqService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitmqService.name);
  private connection: AmqpConnectionManager | null = null;
  private channelWrapper: ChannelWrapper | null = null;
  private connected = false;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit(): Promise<void> {
    const rabbitmqUrl = this.configService.get<string>('RABBITMQ_URL');
    if (!rabbitmqUrl) {
      throw new Error('RABBITMQ_URL is required');
    }

    this.connection = connect([rabbitmqUrl], {
      heartbeatIntervalInSeconds: 30,
      reconnectTimeInSeconds: 5,
    });

    this.connection.on('connect', () => {
      this.connected = true;
      this.logger.log('Connected to RabbitMQ');
    });

    this.connection.on('disconnect', (params) => {
      this.connected = false;
      this.logger.warn(
        `Disconnected from RabbitMQ: ${params?.err?.message || 'unknown reason'}`,
      );
    });

    this.channelWrapper = this.connection.createChannel({
      json: false,
      confirm: true,
      publishTimeout: 5000,
      setup: async (channel: any) => {
        await rmqHelpers.declareTopology(channel);
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.channelWrapper?.close();
    } catch {
      // ignore close errors during shutdown
    }
    try {
      await this.connection?.close();
    } catch {
      // ignore close errors during shutdown
    }
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async publishGenerationTask(envelope: MessageEnvelope<unknown>): Promise<void> {
    if (!this.channelWrapper) {
      throw new Error('RabbitMQ channel is not initialized');
    }

    const { routingKey, celeryTaskName } = rmqHelpers.topology.queues.generationTask;
    const taskName =
      celeryTaskName || 'agents_for_question_generation.generate_questions_task';
    const celeryMsg = rmqHelpers.buildCeleryTaskMessage(taskName, envelope);

    await this.channelWrapper.publish(
      rmqHelpers.topology.exchanges.direct.name,
      routingKey,
      Buffer.from(JSON.stringify(celeryMsg.body)),
      {
        ...celeryMsg.properties,
        headers: celeryMsg.headers,
        timeout: 5000,
      },
    );
  }

  async handleResultRetryOrDeadLetter(
    channel: any,
    originalMsg: any,
    options: { permanent?: boolean; retryDelayMs?: number } = {},
  ): Promise<{ action: 'retried' | 'dead_lettered'; retryCount: number }> {
    const { routingKey } = rmqHelpers.topology.queues.generationResults;
    return rmqHelpers.handleRetryOrDeadLetter(channel, originalMsg, routingKey, {
      maxRetries: rmqHelpers.topology.maxRetries,
      permanent: options.permanent,
      retryDelayMs: options.retryDelayMs,
    });
  }
}
