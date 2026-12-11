import { NotFoundException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  FREE_SLOTS_REQUEST_CONTEXT,
  FreeSlotsController,
  type FreeSlotsRequestContext,
} from '../src/modules/bookings/adapters/in/http/free-slots.controller.js';
import {
  AVAILABILITY_READER,
  type AvailabilityReader,
} from '../src/modules/bookings/contracts/availability-reader.js';
import { PERMISSION_CHECKER } from '../src/platform/context/tenant-context.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import { SessionProblemException } from '../src/platform/http/session-problem.js';
import {
  FakePermissionChecker,
  memberContext,
} from './doubles/tenant-context.double.js';

const context = memberContext();
const serviceId = '00000000-0000-4000-8000-000000000201';
const resourceId = '00000000-0000-4000-8000-000000000202';
const other = '00000000-0000-4000-8000-000000000203';
const path = `/api/v1/tenants/${context.tenantId}/free-slots`;
const query = { serviceId, from: '2026-12-14', to: '2026-12-14' };

describe('GET /free-slots', () => {
  let app: INestApplication<App>;
  const permits = new FakePermissionChecker(['schedule.view']);
  const denies = new FakePermissionChecker();
  const findFreeSlots = vi.fn<AvailabilityReader['findFreeSlots']>();
  const auth: FreeSlotsRequestContext = {
    resolve(req) {
      const actor = req.header('x-test-actor');
      if (!actor)
        throw new SessionProblemException({
          status: 401,
          reason: 'session_required',
        });
      if (actor === 'foreign') throw new NotFoundException();
      if (actor === 'mismatched')
        return Promise.resolve(memberContext({ tenantId: other }));
      if (actor === 'denied')
        return Promise.resolve(memberContext({ membershipId: other }));
      return Promise.resolve(context);
    },
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FreeSlotsController],
      providers: [
        { provide: FREE_SLOTS_REQUEST_CONTEXT, useValue: auth },
        { provide: AVAILABILITY_READER, useValue: { findFreeSlots } },
        {
          provide: PERMISSION_CHECKER,
          useValue: {
            require: (current: typeof context, key: string) =>
              (current.actor.membershipId === other ? denies : permits).require(
                current,
                key,
              ),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    configureHttp(app);
    await app.init();
  });
  beforeEach(() => {
    findFreeSlots.mockReset();
  });
  afterAll(async () => app?.close());

  it('passes an authorized explicit selection and projects only documented fields', async () => {
    const slot = {
      resourceId,
      startAt: '2026-12-14T13:30:00.000Z',
      endAt: '2026-12-14T14:00:00.000Z',
    };
    findFreeSlots.mockResolvedValue({
      kind: 'found',
      serviceId,
      items: [{ ...slot, price: '7500.00' }],
    });
    const response = await request(app.getHttpServer())
      .get(path)
      .query({ ...query, resourceId })
      .set('x-test-actor', 'viewer')
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(response.body).toEqual({ serviceId, items: [slot] });
    expect(findFreeSlots).toHaveBeenCalledWith(
      { kind: 'crm', context },
      {
        ...query,
        resource: { mode: 'SPECIFIC', resourceId },
      },
    );
    expect(permits.checks.at(-1)).toMatchObject({
      permission: 'schedule.view',
      allowed: true,
    });
  });

  it('searches any compatible resource when omitted and returns an empty list', async () => {
    findFreeSlots.mockResolvedValue({ kind: 'found', serviceId, items: [] });
    const response = await request(app.getHttpServer())
      .get(path)
      .query(query)
      .set('x-test-actor', 'viewer')
      .expect(200);
    expect(response.body).toEqual({ serviceId, items: [] });
    expect(findFreeSlots).toHaveBeenCalledWith(
      { kind: 'crm', context },
      { ...query, resource: { mode: 'ANY' } },
    );
  });

  it('rejects repeated scalars and maps 15 dates to range_too_large without invoking availability', async () => {
    await request(app.getHttpServer())
      .get(path)
      .query({ ...query, resourceId: [resourceId, other] })
      .set('x-test-actor', 'viewer')
      .expect(400);
    const { body } = await request(app.getHttpServer())
      .get(path)
      .query({ ...query, to: '2026-12-28' })
      .set('x-test-actor', 'viewer')
      .expect(400)
      .expect('Content-Type', /problem\+json/);
    expect(body).toMatchObject({
      code: 'validation',
      reason: 'range_too_large',
      errors: [{ path: '/to' }],
    });
    expect(findFreeSlots).not.toHaveBeenCalled();
  });

  it('requires an authenticated tenant member with schedule.view', async () => {
    const { body } = await request(app.getHttpServer())
      .get(path)
      .query(query)
      .expect(401);
    expect(body).toMatchObject({ reason: 'session_required' });
    const denied = await request(app.getHttpServer())
      .get(path)
      .query(query)
      .set('x-test-actor', 'denied')
      .expect(403);
    expect(denied.body).toMatchObject({ reason: 'missing_permission' });
    for (const actor of ['foreign', 'mismatched']) {
      await request(app.getHttpServer())
        .get(path)
        .query(query)
        .set('x-test-actor', actor)
        .expect(404);
    }
    expect(findFreeSlots).not.toHaveBeenCalled();
  });

  it.each([
    'not_found',
    'inactive_service',
    'inactive_resource',
    'incompatible_resource',
  ] as const)('hides %s behind 404', async (reason) => {
    findFreeSlots.mockResolvedValue({ kind: 'refused', reason });
    const { body } = await request(app.getHttpServer())
      .get(path)
      .query({ ...query, resourceId })
      .set('x-test-actor', 'viewer')
      .expect(404);
    expect(body).toMatchObject({ code: 'not_found' });
    expect(body).not.toHaveProperty('reason');
  });

  it('maps a tenant-guard timeout to resource_busy', async () => {
    findFreeSlots.mockRejectedValue(
      Object.assign(new Error('lock timeout'), { code: '55P03' }),
    );
    const { body } = await request(app.getHttpServer())
      .get(path)
      .query(query)
      .set('x-test-actor', 'viewer')
      .expect(409);
    expect(body).toMatchObject({ code: 'conflict', reason: 'resource_busy' });
  });

  it('is absent from AppModule pending IAM-02', async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue({})
      .compile();
    const production = module.createNestApplication<INestApplication<App>>();
    try {
      configureHttp(production);
      await production.init();
      await request(production.getHttpServer())
        .get(path)
        .query(query)
        .expect(404);
    } finally {
      await production.close();
    }
  });
});
