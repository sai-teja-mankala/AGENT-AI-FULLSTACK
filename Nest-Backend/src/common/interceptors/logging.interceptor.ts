import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { Observable, tap } from 'rxjs';

/**
 * [STEP 2 & STEP 4 — LOGGING INTERCEPTOR]
 * Before controller: attaches a correlation `x-request-id` and records start time.
 * After controller: logs HTTP status code and total latency in ms.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest();
    const response = http.getResponse();

    const rawId = request.headers?.['x-request-id'];
    const requestId = (Array.isArray(rawId) ? rawId[0] : rawId) || crypto.randomUUID();
    request.requestId = requestId;
    response.setHeader('x-request-id', requestId);

    const startedAt = Date.now();
    const path = request.originalUrl || request.url;
    const role = request.user?.role || request.headers?.['x-user-role'] || 'anonymous';

    this.logger.debug(`[2/4 Interceptor:In] [${requestId}] ${request.method} ${path} role=${role}`);

    return next.handle().pipe(
      tap({
        next: () => {
          const ms = Date.now() - startedAt;
          this.logger.log(
            `[4/4 Interceptor:Out] [${requestId}] ${request.method} ${path} -> ${response.statusCode} (${ms}ms)`,
          );
        },
        error: () => {
          const ms = Date.now() - startedAt;
          this.logger.warn(
            `[4/4 Interceptor:Out] [${requestId}] ${request.method} ${path} -> FAILED (${ms}ms)`,
          );
        },
      }),
    );
  }
}
