import {
  Controller,
  Get,
  Inject,
  Logger,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { problemSchema } from '@agendoxa/shared';
import { vi } from 'vitest';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../src/platform/context/tenant-context.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import {
  TenantNotFoundError,
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import {
  FakePermissionChecker,
  memberContext,
} from './doubles/tenant-context.double.js';

const context = memberContext();

// Test-only routes that reach the platform contracts the way a use case does.
@Controller('probe')
class ProbeController {
  constructor(
    @Inject(TRANSACTION_RUNNER) private readonly runner: TransactionRunner,
    @Inject(PERMISSION_CHECKER) private readonly checker: PermissionChecker,
  ) {}

  @Get('write')
  async write(): Promise<void> {
    await this.runner.runInTenant(context.tenantId, () => Promise.resolve());
  }

  @Get('guarded')
  async guarded(): Promise<void> {
    await this.checker.require(context, 'bookings.manage');
  }
}

/** A runner that fails before the work runs, as the PostgreSQL one can. */
function failingRunner(error: Error): TransactionRunner {
  return { runInTenant: () => Promise.reject(error) };
}

// Shape of a lock timeout through Drizzle: the SQL is on the surface and the
// SQLSTATE only on the driver error in `cause`.
const lockTimeout = new Error(
  'Failed query: select "id" from "tenants" where "tenants"."id" = $1 for no key update',
  {
    cause: Object.assign(new Error('canceling statement due to lock timeout'), {
      code: '55P03',
    }),
  },
);

describe('Platform errors over HTTP', () => {
  let app: INestApplication<App>;

  async function start(
    runner: TransactionRunner,
    checker: PermissionChecker = new FakePermissionChecker(),
  ): Promise<void> {
    const moduleFixture = await Test.createTestingModule({
      controllers: [ProbeController],
      providers: [
        { provide: TRANSACTION_RUNNER, useValue: {} },
        { provide: PERMISSION_CHECKER, useValue: {} },
      ],
    })
      .overrideProvider(TRANSACTION_RUNNER)
      .useValue(runner)
      .overrideProvider(PERMISSION_CHECKER)
      .useValue(checker)
      .compile();
    app = moduleFixture.createNestApplication();
    configureHttp(app);
    await app.init();
  }

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  async function problemFrom(path: string, status: number) {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/probe/${path}`)
      .set('X-Request-Id', 'req_platform_01')
      .expect(status)
      .expect('Content-Type', /application\/problem\+json/)
      .expect('Cache-Control', 'no-store')
      .expect('X-Request-Id', 'req_platform_01');
    expect(response.text).not.toMatch(/\bat\s|select|tenants|Error/);
    return { text: response.text, problem: problemSchema.parse(response.body) };
  }

  it('answers a tenant the runner cannot guard with 404 not_found', async () => {
    await start(failingRunner(new TenantNotFoundError(context.tenantId)));

    const { text, problem } = await problemFrom('write', 404);

    expect(problem).toEqual({
      type: 'urn:agendoxa:problem:not-found',
      title: 'Not found',
      status: 404,
      code: 'not_found',
      requestId: 'req_platform_01',
    });
    expect(text).not.toContain(context.tenantId);
  });

  it('answers a denied permission with 403 missing_permission', async () => {
    await start(failingRunner(new Error('unused')));

    const { text, problem } = await problemFrom('guarded', 403);

    expect(problem).toEqual({
      type: 'urn:agendoxa:problem:forbidden',
      title: 'The operation is not allowed',
      status: 403,
      code: 'forbidden',
      reason: 'missing_permission',
      requestId: 'req_platform_01',
    });
    expect(text).not.toContain('bookings.manage');
    expect(text).not.toContain(context.actor.membershipId);
  });

  it('answers a lock timeout with 409 resource_busy', async () => {
    await start(failingRunner(lockTimeout));

    const { text, problem } = await problemFrom('write', 409);

    expect(problem).toEqual({
      type: 'urn:agendoxa:problem:conflict',
      title: 'A resource is busy',
      status: 409,
      code: 'conflict',
      reason: 'resource_busy',
      requestId: 'req_platform_01',
    });
    expect(text).not.toContain('55P03');
    expect(text).not.toContain('lock timeout');
  });
});
