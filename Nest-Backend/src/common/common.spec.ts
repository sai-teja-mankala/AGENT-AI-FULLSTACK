import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { QueryFailedError } from 'typeorm';
import { Role } from './decorators/roles.decorator';
import { AllExceptionsFilter } from './filters/all-exceptions.filter';
import { RolesGuard } from './guards/roles.guard';
import { ResponseTransformInterceptor } from './interceptors/response-transform.interceptor';
import { PaginationPipe } from './pipes/pagination.pipe';

describe('Common Production Building Blocks', () => {
  describe('RolesGuard', () => {
    const makeCtx = (headers: Record<string, string> = {}, user?: any) =>
      ({
        getType: () => 'http',
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({
          getRequest: () => ({ method: 'POST', url: '/assessments', headers, user }),
        }),
      }) as any;

    it('rejects VIEWER on AUTHOR-only endpoints with 403 Forbidden', () => {
      const reflector = {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(false) // isPublic
          .mockReturnValueOnce([Role.AUTHOR, Role.ADMIN]),
      } as unknown as Reflector;
      const config = { get: jest.fn().mockReturnValue('false') } as any;
      const guard = new RolesGuard(reflector, config);

      expect(() => guard.canActivate(makeCtx({ 'x-user-role': 'VIEWER' }))).toThrow(
        ForbiddenException,
      );
      expect(guard.canActivate(makeCtx({ 'x-user-role': 'ADMIN' }))).toBe(true);
    });

    it('throws 401 Unauthorized when REQUIRE_AUTH_HEADERS=true and role missing', () => {
      const reflector = {
        getAllAndOverride: jest
          .fn()
          .mockReturnValueOnce(false)
          .mockReturnValueOnce([Role.AUTHOR]),
      } as unknown as Reflector;
      const config = { get: jest.fn().mockReturnValue('true') } as any;
      const guard = new RolesGuard(reflector, config);

      expect(() => guard.canActivate(makeCtx())).toThrow(UnauthorizedException);
    });
  });

  describe('PaginationPipe', () => {
    const pipe = new PaginationPipe();

    it('normalizes defaults and rejects invalid limit/UUID', () => {
      expect(pipe.transform({})).toEqual({ page: 1, limit: 20 });
      expect(() => pipe.transform({ limit: '500' })).toThrow(BadRequestException);
      expect(() => pipe.transform({ assessmentId: 'bad-uuid' })).toThrow(
        BadRequestException,
      );
    });
  });

  describe('ResponseTransformInterceptor', () => {
    it('wraps HTTP responses in standard envelope and skips @SkipResponseTransform', (done) => {
      const reflector = {
        getAllAndOverride: jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true),
      } as unknown as Reflector;
      const interceptor = new ResponseTransformInterceptor(reflector);

      const ctx = {
        getType: () => 'http',
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({
          getRequest: () => ({ originalUrl: '/assessments', requestId: 'req-1' }),
          getResponse: () => ({ statusCode: 200 }),
        }),
      } as any;

      interceptor.intercept(ctx, { handle: () => of({ items: [] }) }).subscribe((out: any) => {
        expect(out.success).toBe(true);
        expect(out.statusCode).toBe(200);
        expect(out.data).toEqual({ items: [] });
        expect(out.meta.requestId).toBe('req-1');

        interceptor.intercept(ctx, { handle: () => of({ raw: true }) }).subscribe((rawOut: any) => {
          expect(rawOut).toEqual({ raw: true });
          done();
        });
      });
    });
  });

  describe('AllExceptionsFilter', () => {
    it('maps HttpException, Postgres 23505 Conflict, and connection errors to proper HTTP status codes', () => {
      const filter = new AllExceptionsFilter();
      const json = jest.fn();
      const status = jest.fn().mockReturnValue({ json });
      const host = {
        getType: () => 'http',
        switchToHttp: () => ({
          getRequest: () => ({ method: 'GET', originalUrl: '/assessments/1', requestId: 'r-1' }),
          getResponse: () => ({ status }),
        }),
      } as any;

      filter.catch(new NotFoundException('Missing assessment'), host);
      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({ success: false, statusCode: 404 }),
      );

      const uniqueErr = new QueryFailedError('INSERT', [], { code: '23505' } as any);
      filter.catch(uniqueErr, host);
      expect(status).toHaveBeenCalledWith(409);

      filter.catch(Object.assign(new Error('down'), { code: 'ECONNREFUSED' }), host);
      expect(status).toHaveBeenCalledWith(503);
    });
  });
});
