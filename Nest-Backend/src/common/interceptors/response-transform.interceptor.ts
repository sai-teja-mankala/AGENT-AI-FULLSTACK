import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, Observable } from 'rxjs';
import { SKIP_RESPONSE_TRANSFORM_KEY } from '../decorators/skip-response-transform.decorator';

export interface ApiResponseEnvelope<T> {
  success: true;
  statusCode: number;
  message: string;
  data: T;
  meta: {
    timestamp: string;
    path: string;
    requestId: string | null;
  };
}

/**
 * [STEP 4 of 4 — RESPONSE INTERCEPTOR] Runs AFTER the controller returns.
 * Wraps every HTTP response into `{ success, statusCode, message, data, meta }`
 * unless @SkipResponseTransform() is set (used on Django internal endpoints).
 */
@Injectable()
export class ResponseTransformInterceptor<T>
  implements NestInterceptor<T, T | ApiResponseEnvelope<T>>
{
  private readonly logger = new Logger(ResponseTransformInterceptor.name);

  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<T | ApiResponseEnvelope<T>> {
    if (context.getType() !== 'http') return next.handle();

    const skip = this.reflector.getAllAndOverride<boolean>(
      SKIP_RESPONSE_TRANSFORM_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (skip) return next.handle();

    const request = context.switchToHttp().getRequest();
    const response = context.switchToHttp().getResponse();
    const path = request.originalUrl || request.url;

    return next.handle().pipe(
      map((data) => {
        this.logger.debug(
          `[4/4 ResponseTransform] Wrapped ${path} (status=${response.statusCode})`,
        );
        return {
          success: true as const,
          statusCode: response.statusCode,
          message: 'OK',
          data,
          meta: {
            timestamp: new Date().toISOString(),
            path,
            requestId: request.requestId || null,
          },
        };
      }),
    );
  }
}
