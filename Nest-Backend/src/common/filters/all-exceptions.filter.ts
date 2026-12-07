import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

interface MappedError {
  statusCode: number;
  error: string;
  message: string;
  details?: unknown;
}

// Uniform lookup table for PostgreSQL error codes instead of nested if/else branches
const PG_ERROR_MAP: Record<string, MappedError> = {
  '23505': {
    statusCode: HttpStatus.CONFLICT,
    error: 'Conflict',
    message: 'A record with the same unique key already exists',
  },
  '23503': {
    statusCode: HttpStatus.BAD_REQUEST,
    error: 'Bad Request',
    message: 'Invalid relational reference',
  },
  '22P02': {
    statusCode: HttpStatus.BAD_REQUEST,
    error: 'Bad Request',
    message: 'Invalid input format',
  },
  '23502': {
    statusCode: HttpStatus.BAD_REQUEST,
    error: 'Bad Request',
    message: 'Missing required database column',
  },
  '57P01': {
    statusCode: HttpStatus.SERVICE_UNAVAILABLE,
    error: 'Service Unavailable',
    message: 'Database is temporarily unavailable',
  },
};

/**
 * [ERROR STEP — EXCEPTION FILTER] Catches any error thrown by Guards, Pipes,
 * Interceptors, Controllers, or Services and formats a safe JSON error response.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;

    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const request = ctx.getRequest();
    const requestId = request.requestId || null;
    const path = request.originalUrl || request.url;

    const mapped = this.mapException(exception);

    if (mapped.statusCode >= 500) {
      this.logger.error(
        `[Error Filter] [${requestId}] ${request.method} ${path} -> ${mapped.statusCode} ${mapped.message}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    } else {
      this.logger.warn(
        `[Error Filter] [${requestId}] ${request.method} ${path} -> ${mapped.statusCode} ${mapped.message}`,
      );
    }

    response.status(mapped.statusCode).json({
      success: false,
      statusCode: mapped.statusCode,
      error: mapped.error,
      message: mapped.message,
      ...(mapped.details ? { details: mapped.details } : {}),
      meta: {
        timestamp: new Date().toISOString(),
        path,
        requestId,
      },
    });
  }

  private mapException(exception: unknown): MappedError {
    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        return {
          statusCode,
          error: HttpStatus[statusCode] || 'HttpException',
          message: body,
        };
      }
      const obj = body as Record<string, unknown>;
      const rawMsg = obj.message;
      return {
        statusCode,
        error: String(obj.error || HttpStatus[statusCode] || 'HttpException'),
        message: Array.isArray(rawMsg)
          ? rawMsg.join('; ')
          : typeof rawMsg === 'string'
            ? rawMsg
            : exception.message,
        details: Array.isArray(rawMsg) ? rawMsg : undefined,
      };
    }

    if (exception instanceof QueryFailedError) {
      const code = (exception as any).driverError?.code as string | undefined;
      if (code && PG_ERROR_MAP[code]) return PG_ERROR_MAP[code];
    }

    const err = exception as { code?: string; message?: string };
    if (
      err?.code === 'ECONNREFUSED' ||
      err?.code === 'ETIMEDOUT' ||
      err?.message?.includes('Connection terminated')
    ) {
      return {
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        error: 'Service Unavailable',
        message: 'Downstream service is temporarily unavailable',
      };
    }

    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: 'Internal Server Error',
      message: 'An unexpected error occurred',
    };
  }
}
