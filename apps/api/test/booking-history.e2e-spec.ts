import { NotFoundException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { bookingEventListSchema, type BookingEvent } from '@agendoxa/shared';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  BOOKING_HISTORY_REQUEST_CONTEXT,
  BookingHistoryController,
  type BookingHistoryRequestContext,
} from '../src/modules/bookings/adapters/in/http/booking-history.controller.js';
import { BOOKING_READS } from '../src/modules/bookings/contracts/booking-reads.js';
import { PERMISSION_CHECKER } from '../src/platform/context/tenant-context.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import { SessionProblemException } from '../src/platform/http/session-problem.js';
import {
  FakePermissionChecker,
  memberContext,
} from './doubles/tenant-context.double.js';

const viewer = memberContext();
const other = memberContext({
  tenantId: '00000000-0000-4000-8000-0000000000a2',
});
const bookingId = '00000000-0000-4000-8000-0000000000d1';
const path = (tenantId = viewer.tenantId, id = bookingId) =>
  `/api/v1/tenants/${tenantId}/bookings/${id}/events`;
const event: BookingEvent = {
  id: '00000000-0000-4000-8000-0000000000e1',
  eventType: 'CREATED',
  fromStatus: null,
  toStatus: 'CONFIRMED',
  actorKind: 'MEMBER',
  actorMembershipId: viewer.actor.membershipId,
  reason: null,
  lateChangeKind: null,
  occurredAt: '2026-12-09T12:00:00.000Z',
};

describe('booking history HTTP adapter', () => {
  let app: INestApplication<App>;
  const permissions = new FakePermissionChecker(['schedule.view']);
  const denied = new FakePermissionChecker();
  const listEvents = vi.fn(async (context: typeof viewer, id: string) =>
    context.tenantId === viewer.tenantId && id === bookingId ? [event] : null,
  );
  const auth: BookingHistoryRequestContext = {
    resolve(req, tenantId) {
      switch (req.header('x-test-actor')) {
        case 'viewer':
          if (tenantId !== viewer.tenantId) throw new NotFoundException();
          return Promise.resolve(viewer);
        case 'denied':
          return Promise.resolve(other);
        case 'mismatched':
          return Promise.resolve(other);
        default:
          throw new SessionProblemException({
            status: 401,
            reason: 'session_required',
          });
      }
    },
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [BookingHistoryController],
      providers: [
        { provide: BOOKING_HISTORY_REQUEST_CONTEXT, useValue: auth },
        { provide: BOOKING_READS, useValue: { listEvents } },
        {
          provide: PERMISSION_CHECKER,
          useValue: {
            require: (context: typeof viewer, key: string) =>
              (context.tenantId === viewer.tenantId
                ? permissions
                : denied
              ).require(context, key),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => app?.close());

  it('requires schedule.view and returns the published nonempty list', async () => {
    const response = await request(app.getHttpServer())
      .get(path())
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect('Cache-Control', 'no-store');

    expect(bookingEventListSchema.parse(response.body)).toEqual({
      items: [event],
    });
    expect(permissions.checks.at(-1)).toMatchObject({
      permission: 'schedule.view',
      allowed: true,
    });
    expect(listEvents).toHaveBeenLastCalledWith(viewer, bookingId);
  });

  it('rejects invalid IDs and prevents unauthorized reads', async () => {
    listEvents.mockClear();
    const unauthorized = await request(app.getHttpServer())
      .get(path())
      .expect(401);
    expect(unauthorized.body).toMatchObject({
      code: 'unauthorized',
      reason: 'session_required',
    });
    const forbidden = await request(app.getHttpServer())
      .get(path(other.tenantId))
      .set('x-test-actor', 'denied')
      .expect(403);
    expect(forbidden.body).toMatchObject({
      code: 'forbidden',
      reason: 'missing_permission',
    });
    await request(app.getHttpServer())
      .get(path(other.tenantId))
      .set('x-test-actor', 'viewer')
      .expect(404);
    await request(app.getHttpServer())
      .get(path())
      .set('x-test-actor', 'mismatched')
      .expect(404);
    const invalidBookingId = await request(app.getHttpServer())
      .get(path(viewer.tenantId, 'invalid'))
      .set('x-test-actor', 'viewer')
      .expect(400);
    expect(invalidBookingId.body).toMatchObject({
      code: 'validation',
      errors: [{ path: '/bookingId' }],
    });
    expect(listEvents).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .get(path(viewer.tenantId, other.tenantId))
      .set('x-test-actor', 'viewer')
      .expect(404);
  });

  it('leaves registration for the real IAM context', async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue({})
      .compile();
    const production = module.createNestApplication<INestApplication<App>>();
    try {
      configureHttp(production);
      await production.init();
      await request(production.getHttpServer()).get(path()).expect(404);
    } finally {
      await production.close();
    }
  });
});
