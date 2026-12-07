import { ConsumerDeserializer, IncomingEvent, IncomingRequest } from '@nestjs/microservices';

/**
 * Normalizes incoming RabbitMQ JSON messages for NestJS @EventPattern handlers.
 * Supports both standard NestJS `{ pattern, data }` envelopes and raw
 * MessageEnvelope payloads `{ messageType, schemaVersion, messageId, jobId, payload }`.
 */
export class RmqEventDeserializer implements ConsumerDeserializer {
  deserialize(
    value: unknown,
    options?: Record<string, any>,
  ): IncomingRequest | IncomingEvent {
    let parsed: any = value;
    if (Buffer.isBuffer(value)) {
      parsed = JSON.parse(value.toString('utf-8'));
    } else if (typeof value === 'string') {
      parsed = JSON.parse(value);
    }

    if (parsed && typeof parsed === 'object' && 'pattern' in parsed && 'data' in parsed) {
      return {
        pattern: parsed.pattern,
        data: parsed.data,
      };
    }

    const fallbackPattern =
      (parsed && typeof parsed === 'object' && (parsed.messageType || parsed.pattern)) ||
      options?.channel ||
      'generation.result';

    return {
      pattern: fallbackPattern,
      data: parsed,
    };
  }
}
