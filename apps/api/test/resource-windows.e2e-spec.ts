import {
  NotFoundException,
  UnauthorizedException,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  CATALOG_REQUEST_CONTEXT,
  type CatalogRequestContext,
} from '../src/modules/catalog/adapters/in/http/catalog-admin.controller.js';
import { ResourceWindowsController } from '../src/modules/catalog/adapters/in/http/resource-windows.controller.js';
import {
  LOCAL_DATE_RESOURCE_WINDOWS_READER,
  type LocalDateResourceWindowsReader,
} from '../src/modules/catalog/contracts/effective-resource-windows-reader.js';
import { PERMISSION_CHECKER } from '../src/platform/context/tenant-context.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import { TRANSACTION_RUNNER } from '../src/platform/transactions/transaction-runner.js';
import {
  FakePermissionChecker,
  memberContext,
} from './doubles/tenant-context.double.js';
import { RecordingTransactionRunner } from './doubles/transaction-runner.double.js';

const context = memberContext();
const resourceId = '00000000-0000-4000-8000-0000000000d1';
const foreignId = '00000000-0000-4000-8000-0000000000d2';
const dates = { from: '2026-04-04', to: '2026-04-05' };
const path = (resource: string) =>
  `/api/v1/tenants/${context.tenantId}/resources/${resource}/windows`;

describe('GET /api/v1/tenants/:tenantId/resources/:resourceId/windows', () => {
  let app: INestApplication<App>;
  const runner = new RecordingTransactionRunner();
  const permissions = new FakePermissionChecker(['schedule.view']);
  const denied = new FakePermissionChecker();
  const auth: CatalogRequestContext = {
    resolve(req) {
      const actor = req.header('x-test-actor');
      if (!actor) throw new UnauthorizedException();
      if (actor === 'foreign') throw new NotFoundException();
      if (actor === 'mismatched') {
        return Promise.resolve(memberContext({ tenantId: foreignId }));
      }
      if (actor === 'denied') {
        return Promise.resolve(memberContext({ membershipId: foreignId }));
      }
      return Promise.resolve(context);
    },
  };
  const reader: LocalDateResourceWindowsReader = {
    readLocalDates(scope, input) {
      runner.use(scope, 'preview', input.tenantId);
      if (input.resourceId !== resourceId)
        return Promise.resolve({ kind: 'not_found' });
      expect(input).toEqual({
        ...dates,
        tenantId: context.tenantId,
        resourceId,
      });
      return Promise.resolve({
        kind: 'found',
        windows: [
          {
            startAt: new Date('2026-04-05T02:15:00Z'),
            endAt: new Date('2026-04-05T02:45:00Z'),
          },
        ],
      });
    },
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ResourceWindowsController],
      providers: [
        { provide: CATALOG_REQUEST_CONTEXT, useValue: auth },
        { provide: LOCAL_DATE_RESOURCE_WINDOWS_READER, useValue: reader },
        { provide: TRANSACTION_RUNNER, useValue: runner },
        {
          provide: PERMISSION_CHECKER,
          useValue: {
            require: (actor: typeof context, key: string) =>
              (actor.actor.membershipId === foreignId
                ? denied
                : permissions
              ).require(actor, key),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => app?.close());

  it('checks schedule.view and returns ISO UTC windows for inclusive local dates', async () => {
    const response = await request(app.getHttpServer())
      .get(path(resourceId))
      .query(dates)
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect('Cache-Control', 'no-store');

    expect(response.body).toEqual({
      resourceId,
      windows: [
        {
          startAt: '2026-04-05T02:15:00.000Z',
          endAt: '2026-04-05T02:45:00.000Z',
        },
      ],
    });
    expect(permissions.checks.at(-1)).toMatchObject({
      permission: 'schedule.view',
      allowed: true,
    });
    expect(runner.events.slice(-3).map(({ type }) => type)).toEqual([
      'lockTenant',
      'use',
      'commit',
    ]);
  });

  it('rejects invalid resource IDs and date ranges before opening a transaction', async () => {
    const before = runner.events.length;
    await request(app.getHttpServer())
      .get(path('invalid'))
      .query(dates)
      .set('x-test-actor', 'viewer')
      .expect(400);
    const outOfRange = await request(app.getHttpServer())
      .get(path(resourceId))
      .query({ from: dates.from, to: '2026-05-05' })
      .set('x-test-actor', 'viewer')
      .expect(400);
    expect(outOfRange.body).toMatchObject({
      code: 'validation',
      reason: 'range_too_large',
      errors: [{ path: '/to' }],
    });
    expect(runner.events).toHaveLength(before);
  });

  it('rejects missing, denied and mismatched context and hides foreign resources', async () => {
    const before = runner.events.length;
    await request(app.getHttpServer())
      .get(path(resourceId))
      .query(dates)
      .expect(401);
    await request(app.getHttpServer())
      .get(path(resourceId))
      .query(dates)
      .set('x-test-actor', 'denied')
      .expect(403);
    await request(app.getHttpServer())
      .get(path(resourceId))
      .query(dates)
      .set('x-test-actor', 'foreign')
      .expect(404);
    await request(app.getHttpServer())
      .get(path(resourceId))
      .query(dates)
      .set('x-test-actor', 'mismatched')
      .expect(404);
    expect(runner.events).toHaveLength(before);
    await request(app.getHttpServer())
      .get(path(foreignId))
      .query(dates)
      .set('x-test-actor', 'viewer')
      .expect(404);
  });

  it('is absent from the production AppModule until IAM-02 wiring', async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue({})
      .compile();
    const production = module.createNestApplication<INestApplication<App>>();
    try {
      configureHttp(production);
      await production.init();
      await request(production.getHttpServer())
        .get(path(resourceId))
        .query(dates)
        .expect(404);
    } finally {
      await production.close();
    }
  });
});
