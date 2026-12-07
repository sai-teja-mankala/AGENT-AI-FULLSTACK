import * as crypto from 'crypto';
import * as os from 'os';

export interface QueueConfig {
  name: string;
  routingKey: string;
  dlq: string;
  dlqRoutingKey: string;
  durable: boolean;
  celeryTaskName?: string;
}

export interface RabbitmqTopology {
  vhost: string;
  schemaVersion: number;
  maxRetries: number;
  exchanges: {
    direct: { name: string; type: string; durable: boolean };
    dlx: { name: string; type: string; durable: boolean };
  };
  queues: {
    generationTask: QueueConfig;
    generationResults: QueueConfig;
  };
}

export interface MessageEnvelope<T = unknown> {
  messageType: string;
  schemaVersion: number;
  messageId: string;
  jobId: string;
  timestamp: string;
  payload: T;
}

export const RETRY_HEADER = 'x-retry-count';

export const RABBITMQ_TOPOLOGY: RabbitmqTopology = {
  vhost: '/',
  schemaVersion: 1,
  maxRetries: Number(process.env.RABBITMQ_MAX_RETRIES || 3),
  exchanges: {
    direct: {
      name: process.env.RABBITMQ_DIRECT_EXCHANGE || 'question-generation.direct',
      type: 'direct',
      durable: true,
    },
    dlx: {
      name: process.env.RABBITMQ_DLX_EXCHANGE || 'question-generation.dlx',
      type: 'direct',
      durable: true,
    },
  },
  queues: {
    generationTask: {
      name:
        process.env.RABBITMQ_TASK_QUEUE ||
        'agent-question-generation-task-queue',
      routingKey: process.env.RABBITMQ_TASK_ROUTING_KEY || 'generation.task',
      dlq:
        process.env.RABBITMQ_TASK_DLQ || 'agent-question-generation-task-dlq',
      dlqRoutingKey:
        process.env.RABBITMQ_TASK_DLQ || 'agent-question-generation-task-dlq',
      durable: true,
      celeryTaskName:
        process.env.CELERY_GENERATION_TASK_NAME ||
        'agents_for_question_generation.generate_questions_task',
    },
    generationResults: {
      name:
        process.env.RABBITMQ_RESULTS_QUEUE ||
        'agent-question-generation-results-queue',
      routingKey:
        process.env.RABBITMQ_RESULTS_ROUTING_KEY || 'generation.result',
      dlq:
        process.env.RABBITMQ_RESULTS_DLQ ||
        'agent-question-generation-results-dlq',
      dlqRoutingKey:
        process.env.RABBITMQ_RESULTS_DLQ ||
        'agent-question-generation-results-dlq',
      durable: true,
    },
  },
};

export function getQueueArguments(
  queueConfig: QueueConfig,
): Record<string, string> {
  return {
    'x-dead-letter-exchange': RABBITMQ_TOPOLOGY.exchanges.dlx.name,
    'x-dead-letter-routing-key': queueConfig.dlqRoutingKey,
  };
}

export function createEnvelope<T>(
  messageType: string,
  jobId: string,
  payload: T,
  options: { messageId?: string } = {},
): MessageEnvelope<T> {
  return {
    messageType,
    schemaVersion: RABBITMQ_TOPOLOGY.schemaVersion,
    messageId: options.messageId || crypto.randomUUID(),
    jobId,
    timestamp: new Date().toISOString(),
    payload,
  };
}

export interface CeleryTaskWireMessage<T = unknown> {
  body: [[MessageEnvelope<T>], Record<string, never>, {
    callbacks: null;
    errbacks: null;
    chain: null;
    chord: null;
  }];
  headers: {
    lang: 'py';
    task: string;
    id: string;
    root_id: string;
    parent_id: null;
    group: null;
    argsrepr: string;
    kwargsrepr: '{}';
    origin: string;
  };
  properties: {
    persistent: true;
    contentType: 'application/json';
    contentEncoding: 'utf-8';
    correlationId: string;
    messageId: string;
    timestamp: number;
  };
}

/**
 * Formats a MessageEnvelope as a Celery Message Protocol v2 task message
 * (`[[args], kwargs, embed]` + Celery headers) so Celery consumes directly
 * from `agent-question-generation-task-queue` with zero intermediary queue hop.
 */
export function buildCeleryTaskMessage<T>(
  taskName: string,
  envelope: MessageEnvelope<T>,
): CeleryTaskWireMessage<T> {
  return {
    body: [
      [envelope],
      {},
      { callbacks: null, errbacks: null, chain: null, chord: null },
    ],
    headers: {
      lang: 'py',
      task: taskName,
      id: envelope.jobId,
      root_id: envelope.jobId,
      parent_id: null,
      group: null,
      argsrepr: `(${JSON.stringify({ jobId: envelope.jobId, messageId: envelope.messageId })},)`,
      kwargsrepr: '{}',
      origin: `nestjs@${os.hostname()}`,
    },
    properties: {
      persistent: true,
      contentType: 'application/json',
      contentEncoding: 'utf-8',
      correlationId: envelope.jobId,
      messageId: envelope.messageId,
      timestamp: Date.now(),
    },
  };
}

export async function declareTopology(channel: any): Promise<void> {
  const { direct, dlx } = RABBITMQ_TOPOLOGY.exchanges;
  await channel.assertExchange(direct.name, direct.type, {
    durable: direct.durable,
  });
  await channel.assertExchange(dlx.name, dlx.type, { durable: dlx.durable });

  for (const queueConfig of Object.values(RABBITMQ_TOPOLOGY.queues)) {
    await channel.assertQueue(queueConfig.dlq, {
      durable: queueConfig.durable,
    });
    await channel.bindQueue(
      queueConfig.dlq,
      dlx.name,
      queueConfig.dlqRoutingKey,
    );

    await channel.assertQueue(queueConfig.name, {
      durable: queueConfig.durable,
      arguments: getQueueArguments(queueConfig),
    });
    await channel.bindQueue(
      queueConfig.name,
      direct.name,
      queueConfig.routingKey,
    );
  }
}

export function getRetryCount(msg: any): number {
  const headers = msg?.properties?.headers || {};
  const raw = headers[RETRY_HEADER];
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export async function handleRetryOrDeadLetter(
  channel: any,
  msg: any,
  routingKey: string,
  options: {
    maxRetries?: number;
    permanent?: boolean;
    retryDelayMs?: number;
  } = {},
): Promise<{ action: 'retried' | 'dead_lettered'; retryCount: number }> {
  const maxRetries = options.maxRetries ?? RABBITMQ_TOPOLOGY.maxRetries;
  const retryCount = getRetryCount(msg);

  if (retryCount < maxRetries && !options.permanent) {
    const nextHeaders = {
      ...(msg?.properties?.headers || {}),
      [RETRY_HEADER]: retryCount + 1,
    };
    const publishOpts = {
      persistent: true,
      contentType: msg?.properties?.contentType || 'application/json',
      headers: nextHeaders,
      messageId: msg?.properties?.messageId,
    };

    if (options.retryDelayMs && options.retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs));
    }

    await new Promise<void>((resolve, reject) => {
      channel.publish(
        RABBITMQ_TOPOLOGY.exchanges.direct.name,
        routingKey,
        msg.content,
        publishOpts,
        (err: unknown) => (err ? reject(err) : resolve()),
      );
    });
    channel.ack(msg);
    return { action: 'retried', retryCount: retryCount + 1 };
  }

  channel.nack(msg, false, false);
  return { action: 'dead_lettered', retryCount };
}

export const rmqHelpers = {
  RETRY_HEADER,
  topology: RABBITMQ_TOPOLOGY,
  getQueueArguments,
  createEnvelope,
  buildCeleryTaskMessage,
  declareTopology,
  getRetryCount,
  handleRetryOrDeadLetter,
};
