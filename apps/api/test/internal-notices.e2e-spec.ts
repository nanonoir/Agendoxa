import { type INestApplication, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  internalNoticePageSchema,
  problemSchema,
  SESSION_UNAUTHORIZED_REASONS,
} from '@agendoxa/shared';
import type { Request } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  INTERNAL_NOTICES_REQUEST_CONTEXT,
  InternalNoticesController,
  type InternalNoticesRequestContext,
} from '../src/modules/notifications/adapters/in/http/internal-notices.controller.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import { InMemoryInternalNoticeStore } from '../src/modules/notifications/adapters/out/memory/in-memory-internal-notice-store.js';
import { INTERNAL_NOTICE_STORE } from '../src/modules/notifications/application/ports/internal-notice-store.js';
import { ProjectInternalNotice } from '../src/modules/notifications/application/use-cases/project-internal-notice.js';
import {
  listInternalNoticesProvider,
  NotificationsModule,
} from '../src/modules/notifications/index.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../src/platform/context/tenant-context.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import { SessionProblemException } from '../src/platform/http/session-problem.js';
import {
  FakePermissionChecker,
  memberContext,
} from './doubles/tenant-context.double.js';

const TENANT_A = '2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01';
const TENANT_B = '7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b';
const USER_A = '6f1c2a1e-6d7b-4b8e-9a4f-2f1d5c3b7a10';
const USER_NO_PERM = '6f1c2a1e-6d7b-4b8e-9a4f-2f1d5c3b7a11';

describe('GET /api/v1/tenants/:tenantId/internal-notices (NOT-01 HTTP contract)', () => {
  let app: INestApplication<App>;
  const store = new InMemoryInternalNoticeStore();

  const viewerChecker = new FakePermissionChecker(['schedule.view']);
  const emptyChecker = new FakePermissionChecker([]);
  const permissions: PermissionChecker = {
    require(context, key) {
      return (
        context.actor.userId === USER_A ? viewerChecker : emptyChecker
      ).require(context, key);
    },
    requireInScope(scope, context, key) {
      return (
        context.actor.userId === USER_A ? viewerChecker : emptyChecker
      ).requireInScope(scope, context, key);
    },
  };

  const requestContext: InternalNoticesRequestContext = {
    resolve(req: Request, tenantId: string) {
      const actor = req.headers['x-test-actor'];
      if (actor === 'anon' || typeof actor !== 'string') {
        return Promise.reject(
          new SessionProblemException({
            status: 401,
            reason: SESSION_UNAUTHORIZED_REASONS.sessionRequired,
          }),
        );
      }
      if (actor === 'tenant-a-member' && tenantId === TENANT_A) {
        return Promise.resolve(
          memberContext({ tenantId: TENANT_A, userId: USER_A }),
        );
      }
      if (actor === 'tenant-a-no-perm' && tenantId === TENANT_A) {
        return Promise.resolve(
          memberContext({ tenantId: TENANT_A, userId: USER_NO_PERM }),
        );
      }
      return Promise.reject(new NotFoundException());
    },
  };

  beforeAll(async () => {
    const projector = new ProjectInternalNotice(store, {
      now: () => new Date('2026-12-09T17:00:00Z'),
    });
    await projector.project({
      version: '1.0',
      tenantId: TENANT_A,
      operationId: '11111111-2222-4333-8444-555555555521',
      bookingId: '99999999-8888-4777-8666-555555555521',
      operation: 'CREATE',
      confirmedAt: '2026-12-09T13:00:00Z',
    });
    await projector.project({
      version: '1.0',
      tenantId: TENANT_A,
      operationId: '11111111-2222-4333-8444-555555555522',
      bookingId: '99999999-8888-4777-8666-555555555522',
      operation: 'CANCEL',
      confirmedAt: '2026-12-09T14:00:00Z',
    });
    await projector.project({
      version: '1.0',
      tenantId: TENANT_B,
      operationId: '11111111-2222-4333-8444-555555555523',
      bookingId: '99999999-8888-4777-8666-555555555523',
      operation: 'RESCHEDULE',
      confirmedAt: '2026-12-09T15:00:00Z',
    });

    const moduleRef = await Test.createTestingModule({
      imports: [NotificationsModule],
      controllers: [InternalNoticesController],
      providers: [
        { provide: PERMISSION_CHECKER, useValue: permissions },
        { provide: INTERNAL_NOTICES_REQUEST_CONTEXT, useValue: requestContext },
        listInternalNoticesProvider,
      ],
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(null)
      .overrideProvider(INTERNAL_NOTICE_STORE)
      .useValue(store)
      .compile();

    app = moduleRef.createNestApplication();
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns authorized tenant notices with no-store and supports cursor pagination', async () => {
    const first = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${TENANT_A}/internal-notices?limit=1`)
      .set('x-test-actor', 'tenant-a-member')
      .expect(200);

    expect(first.headers['cache-control']).toBe('no-store');
    const page1 = internalNoticePageSchema.parse(first.body);
    expect(page1.items).toHaveLength(1);
    expect(page1.items[0]?.operation).toBe('CANCEL');
    expect(page1.nextCursor).not.toBeNull();

    const second = await request(app.getHttpServer())
      .get(
        `/api/v1/tenants/${TENANT_A}/internal-notices?limit=1&cursor=${encodeURIComponent(page1.nextCursor!)}`,
      )
      .set('x-test-actor', 'tenant-a-member')
      .expect(200);

    const page2 = internalNoticePageSchema.parse(second.body);
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.operation).toBe('CREATE');
    expect(page2.nextCursor).toBeNull();
  });

  it('enforces session (401), RBAC (403 missing_permission), and tenant isolation (404)', async () => {
    const unauth = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${TENANT_A}/internal-notices`)
      .expect(401);
    expect(problemSchema.parse(unauth.body)).toMatchObject({
      code: 'unauthorized',
      reason: 'session_required',
    });

    const forbidden = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${TENANT_A}/internal-notices`)
      .set('x-test-actor', 'tenant-a-no-perm')
      .expect(403);
    expect(problemSchema.parse(forbidden.body)).toMatchObject({
      code: 'forbidden',
      reason: 'missing_permission',
    });

    const crossTenant = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${TENANT_B}/internal-notices`)
      .set('x-test-actor', 'tenant-a-member')
      .expect(404);
    expect(problemSchema.parse(crossTenant.body).code).toBe('not_found');
  });

  it('rejects unknown query params (like status=UNKNOWN), HOLD operation, and invalid cursor with 400 validation', async () => {
    for (const query of [
      'status=UNKNOWN',
      'operation=HOLD',
      'limit=0',
      'limit=101',
      'cursor=not-a-valid-cursor',
    ]) {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/tenants/${TENANT_A}/internal-notices?${query}`)
        .set('x-test-actor', 'tenant-a-member')
        .expect(400);
      expect(problemSchema.parse(res.body).code).toBe('validation');
    }
  });

  it('maps temporary store outage to 503 external_dependency without turning into 401 or 404', async () => {
    store.setUnavailable(true);
    try {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/tenants/${TENANT_A}/internal-notices`)
        .set('x-test-actor', 'tenant-a-member')
        .expect(503);
      expect(problemSchema.parse(res.body).code).toBe('external_dependency');
    } finally {
      store.setUnavailable(false);
    }
  });
});
