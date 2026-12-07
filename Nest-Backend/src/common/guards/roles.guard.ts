import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { Role, ROLES_KEY } from '../decorators/roles.decorator';

/**
 * [STEP 1 of 4 — GUARD] Runs before interceptors, pipes, and controllers.
 * Allows @Public() routes immediately; otherwise checks caller role against @Roles().
 */
@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger = new Logger(RolesGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;

    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets);
    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets);

    if (isPublic || !requiredRoles?.length) return true;

    const request = context.switchToHttp().getRequest();
    const role = this.resolveRole(request);

    if (role !== Role.ADMIN && !requiredRoles.includes(role)) {
      this.logger.warn(
        `[1/4 Guard] BLOCKED role=${role} on ${request.method} ${request.url} (needs ${requiredRoles.join('/')})`,
      );
      throw new ForbiddenException(`Requires one of: ${requiredRoles.join(', ')}`);
    }

    this.logger.debug(`[1/4 Guard] ALLOWED role=${role} on ${request.method} ${request.url}`);
    return true;
  }

  private resolveRole(request: any): Role {
    const raw = request.user?.role ?? request.headers?.['x-user-role'];
    const value = Array.isArray(raw) ? raw[0] : raw;
    const normalized = value ? String(value).trim().toUpperCase() : '';

    if (!normalized) {
      const strict =
        (this.configService.get<string>('REQUIRE_AUTH_HEADERS') || 'false').toLowerCase() ===
        'true';
      if (strict) {
        throw new UnauthorizedException('Missing user role header or session');
      }
      // Local dev convenience before AuthModule login is wired
      return Role.AUTHOR;
    }

    if (!Object.values(Role).includes(normalized as Role)) {
      throw new ForbiddenException(`Unknown role: ${normalized}`);
    }
    return normalized as Role;
  }
}
