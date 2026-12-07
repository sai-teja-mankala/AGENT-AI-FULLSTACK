import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

/**
 * [STEP 1 of 4 — INTERNAL GUARD] Protects /internal/* routes called by Django-Backend.
 * Verifies the `x-internal-token` header against INTERNAL_API_SECRET in constant time.
 */
@Injectable()
export class InternalAuthGuard implements CanActivate {
  private readonly logger = new Logger(InternalAuthGuard.name);

  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const expected = this.configService.get<string>('INTERNAL_API_SECRET') || '';
    const header = request.headers['x-internal-token'];
    const provided = Array.isArray(header) ? header[0] : header;

    if (!expected || typeof provided !== 'string') {
      throw new UnauthorizedException('Invalid internal service token');
    }

    const expectedBuf = Buffer.from(expected, 'utf8');
    const providedBuf = Buffer.from(provided, 'utf8');
    const matches =
      expectedBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, providedBuf);

    if (!matches) {
      this.logger.warn(`[1/4 InternalGuard] BLOCKED ${request.method} ${request.url}`);
      throw new UnauthorizedException('Invalid internal service token');
    }

    this.logger.debug(`[1/4 InternalGuard] ALLOWED ${request.method} ${request.url}`);
    return true;
  }
}
