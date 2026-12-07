import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
  type ArgumentsHost,
} from '@nestjs/common';
import { vi } from 'vitest';
import { problemSchema, type Problem } from '@agendoxa/shared';
import { PermissionDeniedError } from '../context/tenant-context.js';
import { TenantNotFoundError } from '../transactions/transaction-runner.js';
import { ProblemDetailsFilter } from './problem-details.filter.js';
import { RequestValidationException } from './request-validation.js';

interface Captured {
  status?: number;
  headers: Record<string, string | number | string[]>;
  type?: string;
  body?: string;
  written: string[];
}

function run(
  exception: unknown,
  preset: Record<string, string> = {},
): { captured: Captured; problem: Problem } {
  const captured: Captured = { headers: { ...preset }, written: [] };
  const response = {
    status(value: number) {
      captured.status = value;
      return response;
    },
    getHeader: (name: string) => captured.headers[name],
    setHeader(name: string, value: string | number | string[]) {
      captured.written.push(name);
      captured.headers[name] = value;
      return response;
    },
    type(value: string) {
      captured.type = value;
      return response;
    },
    send(body: string) {
      captured.body = body;
      return response;
    },
  };
  const request = {
    method: 'GET',
    path: '/x',
    header: () => 'req_test_01',
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;

  new ProblemDetailsFilter().catch(exception, host);

  const problem = problemSchema.parse(JSON.parse(captured.body ?? 'null'));
  return { captured, problem };
}

describe('ProblemDetailsFilter', () => {
  beforeEach(() => {
    // Unexpected errors are logged on purpose; keep the test output clean.
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [new BadRequestException(), 400, 'validation'],
    [new UnauthorizedException(), 401, 'unauthorized'],
    [new ForbiddenException(), 403, 'forbidden'],
    [new NotFoundException(), 404, 'not_found'],
    [new ConflictException(), 409, 'conflict'],
    [new UnprocessableEntityException(), 422, 'rule_violation'],
    [new ServiceUnavailableException(), 503, 'external_dependency'],
  ])('keeps the contract status for %o', (exception, status, code) => {
    const { captured, problem } = run(exception);

    expect(captured.status).toBe(status);
    expect(captured.type).toBe('application/problem+json');
    expect(captured.headers['Cache-Control']).toBe('no-store');
    expect(captured.headers['X-Request-Id']).toBe('req_test_01');
    expect(problem).toMatchObject({
      status,
      code,
      requestId: 'req_test_01',
    });
    expect(problem.reason).toBeUndefined();
  });

  it('carries the issues of a request validation failure', () => {
    const { problem } = run(
      new RequestValidationException([{ path: '/slug', message: 'Invalid' }]),
    );

    expect(problem.errors).toEqual([{ path: '/slug', message: 'Invalid' }]);
  });

  it('maps 413 to validation/payload_too_large and keeps the status', () => {
    const { captured, problem } = run(new HttpException('big', 413));

    expect(captured.status).toBe(413);
    expect(problem).toMatchObject({
      status: 413,
      code: 'validation',
      reason: 'payload_too_large',
    });
  });

  it('maps 415 to validation/unsupported_media_type and keeps the status', () => {
    const { captured, problem } = run(new HttpException('media', 415));

    expect(captured.status).toBe(415);
    expect(problem).toMatchObject({
      status: 415,
      code: 'validation',
      reason: 'unsupported_media_type',
    });
  });

  it('maps 429 to the rate_limited code without a reason', () => {
    const { captured, problem } = run(new HttpException('slow down', 429));

    expect(captured.status).toBe(429);
    expect(captured.type).toBe('application/problem+json');
    expect(captured.headers['Cache-Control']).toBe('no-store');
    expect(problem).toMatchObject({
      type: 'urn:agendoxa:problem:rate-limited',
      status: 429,
      code: 'rate_limited',
      requestId: 'req_test_01',
    });
    expect(problem.reason).toBeUndefined();
    expect(captured.body).not.toContain('slow down');
  });

  it('preserves a Retry-After that is already on the response', () => {
    const { captured } = run(new HttpException('slow down', 429), {
      'Retry-After': '30',
    });

    expect(captured.headers['Retry-After']).toBe('30');
    expect(captured.written).not.toContain('Retry-After');
  });

  it('does not invent Retry-After when it is absent', () => {
    const { captured } = run(new HttpException('slow down', 429));

    expect(captured.headers).not.toHaveProperty('Retry-After');
    expect(captured.written).not.toContain('Retry-After');
  });

  it.each([405, 406, 418])(
    'keeps the status of the unlisted client error %i as validation without a reason',
    (status) => {
      const { captured, problem } = run(new HttpException('nope', status));

      expect(captured.status).toBe(status);
      expect(problem).toMatchObject({ status, code: 'validation' });
      expect(problem.reason).toBeUndefined();
    },
  );

  it('never copies an exception message into the problem', () => {
    const { captured } = run(
      new HttpException('select * from secrets; token=abc', 418),
    );

    expect(captured.body).not.toContain('secrets');
    expect(captured.body).not.toContain('token=abc');
  });

  it('answers an unexpected error with a generic internal problem', () => {
    const { captured, problem } = run(
      new Error('connection to db.internal:5432 failed, password=hunter2'),
    );

    expect(captured.status).toBe(500);
    expect(captured.headers['Cache-Control']).toBe('no-store');
    expect(problem).toMatchObject({ status: 500, code: 'internal' });
    expect(problem.detail).toBeUndefined();
    expect(captured.body).not.toContain('hunter2');
    expect(captured.body).not.toContain('db.internal');
  });

  it('reports an unlisted 5xx as a generic 500', () => {
    const { captured, problem } = run(new HttpException('gateway', 502));

    expect(captured.status).toBe(500);
    expect(problem).toMatchObject({ status: 500, code: 'internal' });
    expect(captured.body).not.toContain('gateway');
  });

  describe('platform errors', () => {
    const tenantId = '00000000-0000-4000-8000-000000000999';
    // Shape of a wrapped driver error: the surface message carries the SQL and
    // the SQLSTATE is only on the cause.
    const lockTimeout = (sqlState = '55P03') =>
      new Error('Failed query: select "id" from "tenants" for no key update', {
        cause: Object.assign(
          new Error('canceling statement due to lock timeout'),
          { code: sqlState, table: 'tenants' },
        ),
      });

    function expectSafe(captured: Captured, ...secrets: string[]): void {
      expect(captured.type).toBe('application/problem+json');
      expect(captured.headers['Cache-Control']).toBe('no-store');
      expect(captured.headers['X-Request-Id']).toBe('req_test_01');
      for (const secret of [...secrets, 'select', 'at ']) {
        expect(captured.body).not.toContain(secret);
      }
    }

    it('maps TenantNotFoundError to 404 not_found without a reason', () => {
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const { captured, problem } = run(new TenantNotFoundError(tenantId));

      expect(warn).toHaveBeenCalledTimes(1);
      const logged = warn.mock.calls[0].map(String).join(' ');
      expect(logged).toContain('req_test_01');
      expect(logged).not.toContain(tenantId);
      expect(logged).not.toContain('tenant to lock');

      expect(captured.status).toBe(404);
      expect(problem).toEqual({
        type: 'urn:agendoxa:problem:not-found',
        title: 'Not found',
        status: 404,
        code: 'not_found',
        requestId: 'req_test_01',
      });
      expectSafe(captured, tenantId, 'tenant to lock');
    });

    it('maps PermissionDeniedError to 403 missing_permission without naming the permission', () => {
      const { captured, problem } = run(
        new PermissionDeniedError('bookings.manage'),
      );

      expect(captured.status).toBe(403);
      expect(problem).toEqual({
        type: 'urn:agendoxa:problem:forbidden',
        title: 'The operation is not allowed',
        status: 403,
        code: 'forbidden',
        reason: 'missing_permission',
        requestId: 'req_test_01',
      });
      expectSafe(captured, 'bookings.manage', 'Missing permission');
    });

    it('maps a lock timeout on the surface to 409 resource_busy', () => {
      const surface = Object.assign(new Error('lock timeout'), {
        code: '55P03',
      });
      const { captured, problem } = run(surface);

      expect(captured.status).toBe(409);
      expect(problem).toMatchObject({
        code: 'conflict',
        reason: 'resource_busy',
      });
    });

    it('finds a lock timeout in the cause chain of a wrapped error', () => {
      const { captured, problem } = run(
        new Error('outer', {
          cause: new Error('middle', { cause: lockTimeout().cause }),
        }),
      );

      expect(captured.status).toBe(409);
      expect(problem).toEqual({
        type: 'urn:agendoxa:problem:conflict',
        title: 'A resource is busy',
        status: 409,
        code: 'conflict',
        reason: 'resource_busy',
        requestId: 'req_test_01',
      });
      expectSafe(captured, 'tenants', 'lock timeout', 'outer');
    });

    it('maps a wrapped Drizzle-like lock timeout to 409 resource_busy', () => {
      const { captured, problem } = run(lockTimeout());

      expect(captured.status).toBe(409);
      expect(problem.reason).toBe('resource_busy');
      expectSafe(captured, 'tenants', 'Failed query');
    });

    it('keeps other SQLSTATEs as a generic 500', () => {
      const { captured, problem } = run(lockTimeout('23505'));

      expect(captured.status).toBe(500);
      expect(problem).toMatchObject({ code: 'internal' });
      expectSafe(captured, 'tenants', 'Failed query');
    });

    it('stops on a cyclic cause chain', () => {
      const first = new Error('first');
      const second = new Error('second', { cause: first });
      Object.assign(first, { cause: second });

      const { captured } = run(first);

      expect(captured.status).toBe(500);
    });

    it('lets an HttpException keep its own mapping', () => {
      const { captured, problem } = run(
        new ConflictException(undefined, { cause: lockTimeout() }),
      );

      expect(captured.status).toBe(409);
      expect(problem.reason).toBeUndefined();
    });
  });
});
