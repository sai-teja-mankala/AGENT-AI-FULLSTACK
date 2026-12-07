import { rmqHelpers } from './rabbitmq.helpers';
import { RmqEventDeserializer } from './rmq-deserializer';

describe('RmqEventDeserializer & rmqHelpers', () => {
  const deserializer = new RmqEventDeserializer();

  it('unwraps standard NestJS { pattern, data } messages', () => {
    const payload = {
      pattern: 'generation.result',
      data: { jobId: 'job-1', status: 'COMPLETED' },
    };
    const result = deserializer.deserialize(Buffer.from(JSON.stringify(payload)));
    expect(result).toEqual({
      pattern: 'generation.result',
      data: { jobId: 'job-1', status: 'COMPLETED' },
    });
  });

  it('normalizes raw MessageEnvelope messages using messageType as pattern', () => {
    const env = rmqHelpers.createEnvelope('generation.result', 'job-2', {
      status: 'FAILED',
    });
    const result = deserializer.deserialize(Buffer.from(JSON.stringify(env)));
    expect(result).toEqual({
      pattern: 'generation.result',
      data: env,
    });
  });

  it('creates standard v1 envelopes and extracts retry counts safely', () => {
    const env = rmqHelpers.createEnvelope('generation.task', 'job-3', {
      foo: 'bar',
    });
    expect(env.schemaVersion).toBe(1);
    expect(env.jobId).toBe('job-3');
    expect(env.messageId).toBeTruthy();

    expect(rmqHelpers.getRetryCount({ properties: { headers: {} } })).toBe(0);
    expect(
      rmqHelpers.getRetryCount({ properties: { headers: { 'x-retry-count': 2 } } }),
    ).toBe(2);
    expect(
      rmqHelpers.getRetryCount({
        properties: { headers: { 'x-retry-count': -1 } },
      }),
    ).toBe(0);
  });

  it('formats MessageEnvelope into Celery Protocol v2 headers and tuple body', () => {
    const env = rmqHelpers.createEnvelope('generation.task', 'job-42', {
      assessmentId: 'a-1',
    });
    const celeryMsg = rmqHelpers.buildCeleryTaskMessage(
      'agents_for_question_generation.generate_questions_task',
      env,
    );

    expect(celeryMsg.body[0]).toEqual([env]);
    expect(celeryMsg.body[1]).toEqual({});
    expect(celeryMsg.body[2]).toEqual({
      callbacks: null,
      errbacks: null,
      chain: null,
      chord: null,
    });
    expect(celeryMsg.headers.lang).toBe('py');
    expect(celeryMsg.headers.task).toBe(
      'agents_for_question_generation.generate_questions_task',
    );
    expect(celeryMsg.headers.id).toBe('job-42');
    expect(celeryMsg.headers.root_id).toBe('job-42');
    expect(celeryMsg.properties.contentType).toBe('application/json');
    expect(celeryMsg.properties.contentEncoding).toBe('utf-8');
    expect(celeryMsg.properties.persistent).toBe(true);
  });
});
