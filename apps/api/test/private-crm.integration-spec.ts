import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  availabilityCalendars,
  availabilityExceptions,
  availabilityRules,
  bookingEvents,
  bookings,
  createDatabase,
  customerRestrictions,
  customers,
  resources,
  serviceResources,
  services,
  slotClaims,
  tenantMemberships,
  tenants,
  users,
} from '@agendoxa/database';
import {
  agendaViewSchema,
  availabilityExceptionListSchema,
  availabilityExceptionSchema,
  bookingDetailSchema,
  bookingEventListSchema,
  bookingPageSchema,
  bookingPolicyListSchema,
  bookingPolicySchema,
  effectiveBookingPolicySchema,
  type RestrictionKind,
  calendarListSchema,
  calendarSchema,
  confirmedCrmBookingWithoutDepositSchema,
  customerDetailSchema,
  customerPageSchema,
  restrictionListSchema,
  restrictionSchema,
  freeSlotListSchema,
  rescheduleResultSchema,
  resourceWindowsSchema,
  sessionViewSchema,
} from '@agendoxa/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { and, eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { CrmCustomerViews } from '../src/composition/crm-customer-views.js';
import { readIdentityRuntimeConfig } from '../src/composition/identity-runtime-config.js';
import {
  CUSTOMER_RESTRICTIONS,
  type CustomerRestrictions,
} from '../src/modules/customers/contracts/customer-restrictions.js';
import { verifiedTenantContext } from '../src/platform/context/tenant-context.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import { configureHttp } from '../src/platform/http/configure-http.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_crm_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);
const origin = 'http://crm.example.test';
const password = 'synthetic-crm-password';
const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const at = (time: string) => new Date(`${tomorrow}T${time}:00Z`);
const cancelBody = { cause: 'BUSINESS_OPERATIONAL', reason: 'Mantenimiento' };

function fixture(label: string) {
  return {
    label,
    tenantId: randomUUID(),
    userId: randomUUID(),
    membershipId: randomUUID(),
    serviceId: randomUUID(),
    resourceId: randomUUID(),
    customerId: randomUUID(),
    bookingId: randomUUID(),
    email: `${label}@example.test`,
  };
}

const a = fixture('crm-a');
const b = fixture('crm-b');
const calendarBusiness = fixture('crm-calendar');
const policyBusiness = fixture('crm-policy');
const base = (tenantId: string) => `/api/v1/tenants/${tenantId}`;
const agendaPath = (data: typeof a) => `${base(data.tenantId)}/agenda`;
const calendarsPath = (data: typeof a) => `${base(data.tenantId)}/calendars`;
const detail = (data: typeof a) =>
  `${base(data.tenantId)}/bookings/${data.bookingId}`;
const cancel = (data: typeof a) => `${detail(data)}/cancel`;
const changeRoutes = [
  ['cancel', cancelBody],
  [
    'reschedule',
    { cause: 'CUSTOMER_REQUEST', startAt: at('11:00').toISOString() },
  ],
  ['outcome', { outcome: 'COMPLETED' }],
  [
    'outcome-correction',
    { outcome: 'NO_SHOW', reason: 'Asistencia verificada' },
  ],
  [
    'remainder-walk-ins',
    {
      customer: { customerId: a.customerId },
      serviceId: a.serviceId,
      startAt: at('11:00').toISOString(),
    },
  ],
] as const;
const reads = [
  [
    `${base(a.tenantId)}/free-slots`,
    {
      serviceId: a.serviceId,
      from: tomorrow,
      to: tomorrow,
    },
  ],
  [`${base(a.tenantId)}/bookings`, {}],
  [detail(a), {}],
  [`${detail(a)}/events`, {}],
  [
    `${base(a.tenantId)}/resources/${a.resourceId}/windows`,
    { from: tomorrow, to: tomorrow },
  ],
  [agendaPath(a), { from: tomorrow, to: tomorrow }],
  [calendarsPath(a), {}],
] as const;

describe('private CRM routes through the runtime composition', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const { db, pool } = observer;
  let created = false;
  let app: INestApplication<App>;
  let sessionA: { Cookie: string; 'X-CSRF-Token': string };
  let sessionB: typeof sessionA;
  let calendarSession: typeof sessionA;
  let policySession: typeof sessionA;
  let viewerMembership: ReturnType<typeof randomUUID>;
  const api = () => request(app.getHttpServer());

  async function seed(data: typeof a, credentialRef: string) {
    const {
      tenantId,
      userId,
      membershipId,
      serviceId,
      resourceId,
      customerId,
      label,
    } = data;
    await db.insert(tenants).values({
      id: tenantId,
      name: label,
      slug: label,
      timezone: 'UTC',
      currency: 'ARS',
    });
    await db.insert(users).values({
      id: userId,
      email: data.email,
      fullName: label,
      credentialRef,
    });
    await pool.query(
      `WITH role AS (INSERT INTO roles (tenant_id, name, system_key, is_protected)
           VALUES ($1, 'Admin', 'ADMIN', true) RETURNING id)
       INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id)
       SELECT $2, $1, $3, id FROM role`,
      [tenantId, membershipId, userId],
    );
    await db.insert(services).values({
      id: serviceId,
      tenantId,
      name: `Service ${label}`,
      duration: 30,
      price: '2500.00',
    });
    await db.insert(resources).values({
      id: resourceId,
      tenantId,
      name: `Resource ${label}`,
      kind: 'PHYSICAL',
    });
    await db
      .insert(serviceResources)
      .values({ tenantId, serviceId, resourceId });
    const calendarId = randomUUID();
    await db
      .insert(availabilityCalendars)
      .values({ id: calendarId, tenantId, scope: 'TENANT' });
    await db.insert(availabilityRules).values({
      tenantId,
      calendarId,
      weekday: at('09:00').getUTCDay(),
      startTime: '09:00',
      endTime: '12:00',
    });
    await db
      .insert(customers)
      .values({ id: customerId, tenantId, fullName: `Customer ${label}` });
    await seedBooking(data, at('10:00'), at('10:30'));
  }

  async function seedBooking(data: typeof a, startAt: Date, endAt: Date) {
    const {
      tenantId,
      bookingId,
      customerId,
      serviceId,
      resourceId,
      membershipId,
    } = data;
    await db.insert(bookings).values({
      id: bookingId,
      tenantId,
      customerId,
      serviceId,
      status: 'CONFIRMED',
      origin: 'CRM',
      agreedPrice: '2500.00',
      noticeSnapshot: 0,
      collectionModeSnapshot: 'ALL_PROFESSIONAL',
      createdByMembershipId: membershipId,
    });
    await db.insert(slotClaims).values({
      tenantId,
      bookingId,
      resourceId,
      startAt,
      endAt,
    });
    await db.insert(bookingEvents).values({
      tenantId,
      bookingId,
      eventType: 'CREATED',
      toStatus: 'CONFIRMED',
      actorKind: 'MEMBER',
      actorMembershipId: membershipId,
    });
  }

  async function login(email: string) {
    const response = await api()
      .post('/api/v1/session')
      .set('Origin', origin)
      .send({ email, password })
      .expect(200);
    const [cookie] = response.headers['set-cookie'] as unknown as string[];
    const { csrfToken } = sessionViewSchema.parse(response.body);
    return { Cookie: cookie.split(';')[0]!, 'X-CSRF-Token': csrfToken };
  }

  function restrictionCommands(data: typeof a) {
    const restrictions = app.get<CustomerRestrictions>(CUSTOMER_RESTRICTIONS);
    const transactions = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    const context = verifiedTenantContext({
      tenantId: data.tenantId,
      actor: {
        kind: 'member',
        userId: data.userId,
        membershipId: data.membershipId,
      },
    });
    return {
      apply: (kind: RestrictionKind, reason: string) =>
        transactions.runInTenant(data.tenantId, (scope) =>
          restrictions.applyInScope(scope, context, data.customerId, {
            kind,
            reason,
          }),
        ),
      remove: (reason: string) =>
        transactions.runInTenant(data.tenantId, (scope) =>
          restrictions.removeInScope(scope, context, data.customerId, {
            reason,
          }),
        ),
      read: () =>
        transactions.runInTenant(data.tenantId, (scope) =>
          restrictions.readActiveKind(scope, data.tenantId, data.customerId),
        ),
    };
  }

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(db, { migrationsFolder });
    const credentialRef = await hash(password, 12);
    await seed(a, credentialRef);
    await seed(b, credentialRef);
    await seed(calendarBusiness, credentialRef);
    await seed(policyBusiness, credentialRef);
    viewerMembership = randomUUID();
    await pool.query(
      `WITH role AS (INSERT INTO roles (tenant_id, name) VALUES ($1, 'Limited') RETURNING id)
       INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id)
       SELECT $2, $1, $3, id FROM role`,
      [a.tenantId, viewerMembership, b.userId],
    );

    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    const module = await Test.createTestingModule({
      imports: [
        AppModule.register(
          readIdentityRuntimeConfig({
            NODE_ENV: 'test',
            IDENTITY_HTTP_ENABLED: 'true',
            IDENTITY_COOKIE_PROFILE: 'http',
            IDENTITY_PUBLIC_ORIGIN: origin,
          }),
        ),
      ],
    }).compile();
    app = module.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();
    sessionA = await login(a.email);
    sessionB = await login(b.email);
    calendarSession = await login(calendarBusiness.email);
    policySession = await login(policyBusiness.email);
  }, 60_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      vi.unstubAllEnvs();
      await observer.close();
      try {
        if (created)
          await admin.pool.query(
            `DROP DATABASE "${databaseName}" WITH (FORCE)`,
          );
      } finally {
        await admin.close();
      }
    }
  });

  describe('customer writes with a real session', () => {
    const collection = (tenantId: string = a.tenantId) =>
      `${base(tenantId)}/customers`;
    const customer = (id: string = a.customerId) => `${collection()}/${id}`;
    const write = (
      method: 'post' | 'patch',
      path: string,
      body: object,
      key: string = randomUUID(),
      session = sessionA,
    ) =>
      api()
        [method](path)
        .set(session)
        .set('Origin', origin)
        .set('Idempotency-Key', key)
        .send(body);
    const createInput = { fullName: 'Created through CRM' };

    it('requires the mutation context, key and the operation-specific permission', async () => {
      const cases = [
        ['post', collection(), createInput],
        ['patch', customer(), { fullName: 'Updated' }],
        [
          'post',
          customer() + '/restrictions',
          { kind: 'BLOCKED', reason: 'Reason' },
        ],
        [
          'post',
          customer() + '/restrictions/current/removal',
          { reason: 'Reason' },
        ],
      ] as const;
      for (const [method, path, body] of cases) {
        expect(
          (
            await api()
              [method](path)
              .set('Origin', origin)
              .send(body)
              .expect(401)
          ).body,
        ).toMatchObject({ reason: 'session_required' });
        expect(
          (
            await write(method, path, body)
              .set('Origin', 'https://elsewhere.example')
              .expect(403)
          ).body,
        ).toMatchObject({ reason: 'origin_not_allowed' });
        expect(
          (
            await write(method, path, body)
              .set('X-CSRF-Token', 'wrong')
              .expect(403)
          ).body,
        ).toMatchObject({ reason: 'csrf_token_invalid' });
        expect(
          (
            await api()
              [method](path)
              .set(sessionA)
              .set('Origin', origin)
              .send(body)
              .expect(400)
          ).body,
        ).toMatchObject({ errors: [{ path: '/Idempotency-Key' }] });
        expect(
          (await write(method, path, body, randomUUID(), sessionB).expect(403))
            .body,
        ).toMatchObject({ reason: 'missing_permission' });
      }
      await write('post', collection(b.tenantId), createInput).expect(404);
      await write('patch', customer(b.customerId), {
        fullName: 'Foreign',
      }).expect(404);
      await write('post', customer(b.customerId) + '/restrictions', {
        kind: 'BLOCKED',
        reason: 'Foreign',
      }).expect(404);
      await write(
        'post',
        customer(b.customerId) + '/restrictions/current/removal',
        { reason: 'Foreign' },
      ).expect(404);

      const grant = async (key: string) =>
        pool.query(
          `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
         SELECT m.tenant_id, m.role_id, p.id FROM tenant_memberships m CROSS JOIN permissions p
         WHERE m.id = $1 AND p.key = $2`,
          [viewerMembership, key],
        );
      const revoke = async () =>
        pool.query(
          `DELETE FROM role_permissions rp USING tenant_memberships m, permissions p
         WHERE m.id = $1 AND (rp.tenant_id, rp.role_id, rp.permission_id) = (m.tenant_id, m.role_id, p.id)
         AND p.key IN ('customers.manage', 'customers.restrict')`,
          [viewerMembership],
        );
      try {
        await grant('customers.manage');
        const key = randomUUID();
        await write('post', collection(), createInput, key, sessionB).expect(
          201,
        );
        await write(
          'post',
          customer() + '/restrictions',
          { kind: 'BLOCKED', reason: 'Denied' },
          randomUUID(),
          sessionB,
        ).expect(403);
        await revoke();
        await write('post', collection(), createInput, key, sessionB).expect(
          403,
        );
        await grant('customers.restrict');
        await write(
          'post',
          collection(),
          createInput,
          randomUUID(),
          sessionB,
        ).expect(403);
        const isolated = customerDetailSchema.parse(
          (
            await write('post', collection(), {
              fullName: 'Restricted by a limited member',
            }).expect(201)
          ).body,
        );
        const restriction = restrictionSchema.parse(
          (
            await write(
              'post',
              customer(isolated.id) + '/restrictions',
              {
                kind: 'BLOCKED',
                reason: 'Allowed',
              },
              randomUUID(),
              sessionB,
            ).expect(201)
          ).body,
        );
        expect(restriction.appliedByMembershipId).toBe(viewerMembership);
      } finally {
        await revoke();
      }
    }, 15_000);

    it('serializes competing writes and enforces phone ownership per tenant', async () => {
      const phone = '+12025550961';
      const responses = await Promise.all([
        write('post', collection(), { fullName: 'CRM one', phone }),
        write('post', collection(), { fullName: 'CRM two', phone }),
      ]);
      expect(
        responses
          .map(({ status }) => status)
          .sort((left, right) => left - right),
      ).toEqual([201, 409]);
      expect(
        responses.find(({ status }) => status === 409)?.body,
      ).toMatchObject({ reason: 'phone_already_registered' });
      const first = customerDetailSchema.parse(
        responses.find(({ status }) => status === 201)?.body,
      );
      expect(first).toMatchObject({
        phone,
        currentRestriction: null,
        indicators: { noShowCount: 0 },
      });
      await write(
        'post',
        collection(b.tenantId),
        { ...createInput, phone },
        randomUUID(),
        sessionB,
      ).expect(201);
      const other = customerDetailSchema.parse(
        (await write('post', collection(), createInput).expect(201)).body,
      );
      expect(
        (
          await write('patch', customer(other.id), {
            fullName: 'Must roll back',
            phone,
          }).expect(409)
        ).body,
      ).toMatchObject({ reason: 'phone_already_registered' });
      const [unchanged] = await db
        .select()
        .from(customers)
        .where(eq(customers.id, other.id));
      expect(unchanged).toMatchObject({
        fullName: other.fullName,
        phone: null,
      });

      const changes = await Promise.all([
        write('patch', customer(other.id), { phone: '+12025550962' }),
        write('patch', customer(other.id), { phone: '+12025550963' }),
      ]);
      expect(
        changes.map(({ status }) => status).sort((left, right) => left - right),
      ).toEqual([200, 422]);
      expect(changes.find(({ status }) => status === 422)?.body).toMatchObject({
        reason: 'phone_change_not_supported',
      });
      const [final] = await db
        .select()
        .from(customers)
        .where(eq(customers.id, other.id));
      expect(final?.phone).toBe(
        customerDetailSchema.parse(
          changes.find(({ status }) => status === 200)?.body,
        ).phone,
      );
    }, 15_000);

    it('recovers a committed create and patch after the detail read fails', async () => {
      const phone = '+12025550964';
      const views = app.get(CrmCustomerViews);
      const realGet = views.get.bind(views);
      const failRead = () =>
        vi.spyOn(views, 'get').mockRejectedValueOnce(new Error('Read failed'));
      const createKey = randomUUID();
      const body = { ...createInput, phone };
      const failure = failRead();
      let original: string;
      try {
        const response = await write(
          'post',
          collection(),
          body,
          createKey,
        ).expect(500);
        expect(response.body).toMatchObject({ code: 'internal' });
        const rows = await db
          .select()
          .from(customers)
          .where(
            and(eq(customers.tenantId, a.tenantId), eq(customers.phone, phone)),
          );
        expect(rows).toHaveLength(1);
        original = rows[0]!.id;
      } finally {
        failure.mockRestore();
      }
      const replay = customerDetailSchema.parse(
        (await write('post', collection(), body, createKey).expect(201)).body,
      );
      expect(replay.id).toBe(original);
      expect(
        (
          await write(
            'post',
            collection(),
            { ...body, fullName: 'Different' },
            createKey,
          ).expect(409)
        ).body,
      ).toMatchObject({ reason: 'idempotency_key_reused' });

      const patchKey = randomUUID();
      const patch = { fullName: 'Committed edit' };
      const patchFailure = failRead();
      try {
        await write('patch', customer(replay.id), patch, patchKey).expect(500);
        expect(await realGet(a.tenantId, replay.id)).toMatchObject(patch);
      } finally {
        patchFailure.mockRestore();
      }
      await write('patch', customer(replay.id), {
        fullName: 'Later edit',
      }).expect(200);
      const recovered = customerDetailSchema.parse(
        (await write('patch', customer(replay.id), patch, patchKey).expect(200))
          .body,
      );
      expect(recovered.fullName).toBe('Later edit');
      expect(
        (
          await write('patch', customer(a.customerId), patch, patchKey).expect(
            409,
          )
        ).body,
      ).toMatchObject({ reason: 'idempotency_key_reused' });
    }, 15_000);

    it('replays restriction writes and records the replacement and removal exactly once', async () => {
      const created = customerDetailSchema.parse(
        (
          await write('post', collection(), {
            fullName: 'Restricted CRM customer',
          }).expect(201)
        ).body,
      );
      const path = customer(created.id) + '/restrictions';
      const removal = path + '/current/removal';
      const applyKey = randomUUID();
      const block = { kind: 'BLOCKED', reason: 'Initial block' };
      const first = restrictionSchema.parse(
        (await write('post', path, block, applyKey).expect(201)).body,
      );
      expect(
        (await write('post', path, block, applyKey).expect(201)).body,
      ).toEqual(first);
      const next = restrictionSchema.parse(
        (
          await write('post', path, {
            kind: 'FULL_PREPAYMENT',
            reason: 'Replace block',
          }).expect(201)
        ).body,
      );
      const removeKey = randomUUID();
      const reason = { reason: 'Clear restriction' };
      const removed = restrictionSchema.parse(
        (await write('post', removal, reason, removeKey).expect(200)).body,
      );
      expect(
        (await write('post', removal, reason, removeKey).expect(200)).body,
      ).toEqual(removed);
      expect(
        (await write('post', removal, reason).expect(409)).body,
      ).toMatchObject({ reason: 'no_active_restriction' });
      expect(removed).toMatchObject({
        id: next.id,
        removedByMembershipId: a.membershipId,
        removalReason: reason.reason,
      });
      const history = restrictionListSchema.parse(
        (await api().get(path).set('Cookie', sessionA.Cookie).expect(200)).body,
      );
      expect(history.items).toHaveLength(2);
      expect(history.items.find(({ id }) => id === first.id)).toMatchObject({
        removedByMembershipId: a.membershipId,
        removalReason: next.reason,
        effectiveTo: next.effectiveFrom,
      });
    }, 15_000);
  });

  describe('customer reads with a real session', () => {
    const path = (data: typeof a) => `${base(data.tenantId)}/customers`;
    const customerPath = (data: typeof a) => `${path(data)}/${data.customerId}`;

    it('lists unnamed customers after every named one, across pages', async () => {
      const unnamedIds = [randomUUID(), randomUUID()];
      const namedIds = [randomUUID(), randomUUID()];
      await db.insert(customers).values([
        { tenantId: a.tenantId, id: unnamedIds[0]! },
        { tenantId: a.tenantId, id: unnamedIds[1]! },
        { tenantId: a.tenantId, id: namedIds[0]!, fullName: 'zz Último' },
        { tenantId: a.tenantId, id: namedIds[1]!, fullName: 'AA Primero' },
      ]);

      const seen: { id: string; fullName: string | null }[] = [];
      let cursor: string | null | undefined;
      do {
        const page = customerPageSchema.parse(
          (
            await api()
              .get(path(a))
              .set('Cookie', sessionA.Cookie)
              .query({ limit: 2, ...(cursor && { cursor }) })
              .expect(200)
          ).body,
        );
        seen.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);

      const ids = seen.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(expect.arrayContaining([...unnamedIds, ...namedIds]));
      const firstUnnamed = seen.findIndex(({ fullName }) => fullName === null);
      expect(firstUnnamed).toBeGreaterThan(0);
      expect(
        seen.slice(firstUnnamed).every(({ fullName }) => fullName === null),
      ).toBe(true);
      expect(ids.indexOf(namedIds[1]!)).toBeLessThan(ids.indexOf(namedIds[0]!));
    });

    it('requires schedule.view and scopes search, pagination, detail and history to the tenant', async () => {
      for (const url of [
        path(a),
        customerPath(a),
        `${customerPath(a)}/restrictions`,
      ]) {
        await api().get(url).expect(401);
        await api().get(url).set('Cookie', sessionB.Cookie).expect(403);
      }
      await api().get(path(b)).set('Cookie', sessionA.Cookie).expect(404);
      for (const suffix of ['', '/restrictions']) {
        await api()
          .get(`${path(a)}/${b.customerId}${suffix}`)
          .set('Cookie', sessionA.Cookie)
          .expect(404);
      }

      const prefix = '+120255501';
      const sameName = 'CLI01 100%_ prueba';
      const ids = [randomUUID(), randomUUID()];
      await db.insert(customers).values([
        {
          tenantId: a.tenantId,
          id: ids[0]!,
          fullName: sameName,
          phone: prefix + '01',
        },
        {
          tenantId: a.tenantId,
          id: ids[1]!,
          fullName: sameName,
          phone: prefix + '02',
        },
        { tenantId: b.tenantId, fullName: sameName, phone: prefix + '01' },
        { tenantId: a.tenantId, fullName: 'CLI01 100XX prueba' },
      ]);
      const selected = { ...a, customerId: ids[0]! };
      const restrictions = restrictionCommands(selected);
      const first = await restrictions.apply('BLOCKED', 'Initial block');
      await db
        .update(customerRestrictions)
        .set({ effectiveFrom: new Date('2026-01-01T00:00:00Z') })
        .where(eq(customerRestrictions.id, first.id));
      const newest = await restrictions.apply(
        'FULL_PREPAYMENT',
        'Require full prepayment',
      );

      const list = async (query: string, cursor?: string) =>
        customerPageSchema.parse(
          (
            await api()
              .get(path(a))
              .set('Cookie', sessionA.Cookie)
              .query({ query, limit: 1, ...(cursor && { cursor }) })
              .expect(200)
              .expect('Cache-Control', 'no-store')
          ).body,
        );
      const firstPage = await list('100%_ PRUEBA');
      expect(firstPage.nextCursor).toEqual(expect.any(String));
      const secondPage = await list('100%_ PRUEBA', firstPage.nextCursor!);
      await api()
        .get(path(b))
        .set('Cookie', sessionB.Cookie)
        .query({ query: '100%_ PRUEBA', cursor: firstPage.nextCursor })
        .expect(400);
      expect(secondPage.nextCursor).toBeNull();
      expect([...firstPage.items, ...secondPage.items]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: ids[0],
            currentRestriction: 'FULL_PREPAYMENT',
            problematic: false,
          }),
          expect.objectContaining({
            id: ids[1],
            currentRestriction: null,
            problematic: false,
          }),
        ]),
      );
      expect((await list(prefix + '01')).items.map(({ id }) => id)).toEqual([
        ids[0],
      ]);
      for (const query of [
        { cursor: 'invalid!' },
        { query: ['aa', 'bb'] },
        { limit: 101 },
        { query: 'a\u0000' },
      ]) {
        await api()
          .get(path(a))
          .set('Cookie', sessionA.Cookie)
          .query(query)
          .expect(400);
      }

      const view = customerDetailSchema.parse(
        (
          await api()
            .get(customerPath(selected))
            .set('Cookie', sessionA.Cookie)
            .expect(200)
            .expect('Cache-Control', 'no-store')
        ).body,
      );
      expect(view).toMatchObject({
        id: selected.customerId,
        fullName: sameName,
        phone: prefix + '01',
        currentRestriction: 'FULL_PREPAYMENT',
        reminderPreference: 'UNSET',
        waitlistPreference: 'UNSET',
        deletionStatus: 'NONE',
        deletionDueAt: null,
      });
      const history = restrictionListSchema.parse(
        (
          await api()
            .get(`${customerPath(selected)}/restrictions`)
            .set('Cookie', sessionA.Cookie)
            .expect(200)
            .expect('Cache-Control', 'no-store')
        ).body,
      );
      expect(history.items.map(({ id }) => id)).toEqual([newest.id, first.id]);
      expect(history.items[1]).toMatchObject({
        removedByMembershipId: a.membershipId,
        removalReason: 'Require full prepayment',
      });
      const empty = await api()
        .get(`${customerPath(a)}/restrictions`)
        .set('Cookie', sessionA.Cookie)
        .expect(200);
      expect(empty.body).toEqual({ items: [] });
    });

    it('derives indicators from current outcomes and executed changes of the requester', async () => {
      const data = fixture('customer-indicators');
      await seed(data, await hash(password, 12));
      const session = await login(data.email);
      const attendee = randomUUID();
      await db.insert(customers).values({
        id: attendee,
        tenantId: data.tenantId,
        fullName: 'Another Attendee',
        phone: '+12025550699',
      });
      const past = async (hours: number) => {
        const record = { ...data, bookingId: randomUUID() };
        const start = new Date(Date.now() - hours * 3_600_000);
        await seedBooking(
          record,
          start,
          new Date(start.getTime() + 30 * 60_000),
        );
        return record;
      };
      const first = await past(4);
      const thirdParty = await past(2);
      await db
        .update(bookings)
        .set({
          attendeeName: 'Another Attendee',
          attendeePhone: '+12025550699',
        })
        .where(eq(bookings.id, thirdParty.bookingId));

      const submit = (
        record: typeof a,
        action: string,
        body: unknown,
        key = randomUUID(),
      ) =>
        api()
          .post(`${detail(record)}/${action}`)
          .set(session)
          .set('Origin', origin)
          .set('Idempotency-Key', key)
          .send(body as object);
      const indicators = async (customerId = data.customerId) =>
        customerDetailSchema.parse(
          (
            await api()
              .get(`${path(data)}/${customerId}`)
              .set('Cookie', session.Cookie)
              .expect(200)
          ).body,
        ).indicators;
      const listedProblematic = async () =>
        customerPageSchema
          .parse(
            (
              await api()
                .get(path(data))
                .set('Cookie', session.Cookie)
                .expect(200)
            ).body,
          )
          .items.find(({ id }) => id === data.customerId)?.problematic;

      for (const record of [first, thirdParty]) {
        await submit(record, 'outcome', { outcome: 'NO_SHOW' }).expect(200);
      }
      expect(await indicators()).toMatchObject({
        noShowCount: 2,
        problematic: true,
      });
      expect(await indicators(attendee)).toMatchObject({
        noShowCount: 0,
        problematic: false,
      });
      expect(await listedProblematic()).toBe(true);
      await submit(thirdParty, 'outcome-correction', {
        outcome: 'COMPLETED',
        reason: 'Attendance verified',
      }).expect(200);
      expect(await indicators()).toMatchObject({
        noShowCount: 1,
        problematic: false,
      });
      expect(await listedProblematic()).toBe(false);

      const lateCancel = { ...data, bookingId: randomUUID() };
      await seedBooking(lateCancel, at('09:00'), at('09:30'));
      await db
        .update(bookings)
        .set({ noticeSnapshot: 48 * 60 })
        .where(
          and(
            eq(bookings.tenantId, data.tenantId),
            eq(bookings.status, 'CONFIRMED'),
          ),
        );

      await submit(lateCancel, 'cancel', { cause: 'CUSTOMER_REQUEST' }).expect(
        422,
      );
      expect(await indicators()).toMatchObject({
        lateCancellationCount: 0,
        lateRescheduleCount: 0,
      });
      const customerChange = {
        cause: 'CUSTOMER_REQUEST',
        acceptLateConsequence: true,
      };
      const cancelKey = randomUUID();
      await submit(lateCancel, 'cancel', customerChange, cancelKey).expect(200);
      await submit(lateCancel, 'cancel', customerChange, cancelKey).expect(200);
      const move = { ...customerChange, startAt: at('11:00').toISOString() };
      const moveKey = randomUUID();
      await submit(data, 'reschedule', move, moveKey).expect(200);
      await submit(data, 'reschedule', move, moveKey).expect(200);
      await submit(data, 'cancel', cancelBody).expect(200);
      expect(await indicators()).toEqual({
        noShowCount: 1,
        problematic: false,
        lateCancellationCount: 1,
        lateRescheduleCount: 1,
      });
      await api()
        .get(customerPath(data))
        .set('Cookie', sessionA.Cookie)
        .expect(404);
    }, 15_000);
  });

  it('serves all reads to a real member with schedule.view', async () => {
    const [slots, page, booking, history, windows, agenda, calendars] =
      await Promise.all(
        reads.map(([path, query]) =>
          api()
            .get(path)
            .query(query)
            .set('Cookie', sessionA.Cookie)
            .expect(200)
            .expect('Cache-Control', 'no-store'),
        ),
      );
    expect(freeSlotListSchema.parse(slots!.body).items).toContainEqual({
      resourceId: a.resourceId,
      startAt: at('09:00').toISOString(),
      endAt: at('09:30').toISOString(),
    });
    expect(
      freeSlotListSchema.parse(slots!.body).items.map(({ startAt }) => startAt),
    ).not.toContain(at('10:00').toISOString());
    expect(
      bookingPageSchema.parse(page!.body).items.map(({ id }) => id),
    ).toEqual([a.bookingId]);
    const read = bookingDetailSchema.parse(booking!.body);
    expect(read.booking).toMatchObject({
      id: a.bookingId,
      customer: { fullName: 'Customer crm-a' },
      service: { name: 'Service crm-a' },
      resource: { name: 'Resource crm-a' },
      depositState: 'NOT_REQUIRED',
    });
    expect(
      bookingEventListSchema
        .parse(history!.body)
        .items.map(({ eventType }) => eventType),
    ).toEqual(['CREATED']);
    expect(resourceWindowsSchema.parse(windows!.body).windows).toEqual([
      { startAt: at('09:00').toISOString(), endAt: at('12:00').toISOString() },
    ]);
    expect(
      agendaViewSchema.parse(agenda!.body).bookings.map(({ id }) => id),
    ).toEqual([a.bookingId]);
    expect(calendarListSchema.parse(calendars!.body).items).toMatchObject([
      { scope: 'TENANT', resourceId: null },
    ]);
  });

  it('returns agenda records and exceptions for the selected tenant and resources', async () => {
    const inactiveId = randomUUID();
    const activeId = randomUUID();
    const resourceCalendarId = randomUUID();
    const archivedCalendarId = randomUUID();
    const tenantCalendar = calendarListSchema
      .parse(
        (
          await api()
            .get(calendarsPath(a))
            .set('Cookie', sessionA.Cookie)
            .expect(200)
        ).body,
      )
      .items.find(({ scope }) => scope === 'TENANT')!;
    await db.insert(resources).values([
      {
        id: inactiveId,
        tenantId: a.tenantId,
        name: 'Inactive',
        kind: 'PHYSICAL',
        isActive: false,
      },
      {
        id: activeId,
        tenantId: a.tenantId,
        name: 'Custom',
        kind: 'PROFESSIONAL',
      },
    ]);
    await db.insert(availabilityCalendars).values([
      {
        id: resourceCalendarId,
        tenantId: a.tenantId,
        scope: 'RESOURCE',
        resourceId: activeId,
      },
      {
        id: archivedCalendarId,
        tenantId: a.tenantId,
        scope: 'RESOURCE',
        resourceId: inactiveId,
        archivedAt: at('07:00'),
      },
    ]);

    const appointment = async (
      resourceId: string,
      status: 'COMPLETED' | 'CANCELLED' | 'EXPIRED',
      startAt: Date,
      endAt: Date,
    ) => {
      const id = randomUUID();
      await db.insert(bookings).values({
        id,
        tenantId: a.tenantId,
        customerId: a.customerId,
        serviceId: a.serviceId,
        status,
        origin: 'CRM',
        agreedPrice: '2500.00',
        noticeSnapshot: 0,
        collectionModeSnapshot: 'ALL_PROFESSIONAL',
        createdByMembershipId: a.membershipId,
      });
      await db.insert(slotClaims).values({
        tenantId: a.tenantId,
        bookingId: id,
        resourceId,
        startAt,
        endAt,
        status: 'CLOSED',
        closedAt: endAt,
      });
      return id;
    };
    const historicalId = await appointment(
      inactiveId,
      'COMPLETED',
      at('08:00'),
      at('08:30'),
    );
    await appointment(a.resourceId, 'CANCELLED', at('08:30'), at('09:00'));
    await appointment(a.resourceId, 'EXPIRED', at('08:30'), at('09:00'));

    const addException = async (
      calendarId: string,
      kind: 'BLOCK' | 'OPENING',
      removedAt?: Date,
    ) => {
      const id = randomUUID();
      await db.insert(availabilityExceptions).values({
        id,
        tenantId: a.tenantId,
        calendarId,
        kind,
        startAt: at('12:10'),
        endAt: at('12:40'),
        reason: 'Agenda test',
        createdByMembershipId: a.membershipId,
        ...(removedAt
          ? { removedAt, removedByMembershipId: a.membershipId }
          : {}),
      });
      return id;
    };
    const opening = await addException(tenantCalendar.id, 'OPENING');
    const block = await addException(resourceCalendarId, 'BLOCK');
    await addException(resourceCalendarId, 'BLOCK', at('07:00'));
    await addException(archivedCalendarId, 'BLOCK');

    const readAgenda = async (resourceId?: string[]) =>
      agendaViewSchema.parse(
        (
          await api()
            .get(agendaPath(a))
            .query({ from: tomorrow, to: tomorrow, resourceId })
            .set('Cookie', sessionA.Cookie)
            .expect(200)
        ).body,
      );
    const all = await readAgenda();
    expect(all.resources.map(({ id }) => id).sort()).toEqual(
      [a.resourceId, activeId].sort(),
    );
    expect(all.bookings.map(({ id }) => id)).toEqual([a.bookingId]);
    expect(all.exceptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: opening,
          resourceId: null,
          kind: 'OPENING',
        }),
        expect.objectContaining({
          id: block,
          resourceId: activeId,
          kind: 'BLOCK',
        }),
      ]),
    );
    expect(all.exceptions).toHaveLength(2);
    const selected = await readAgenda([
      inactiveId,
      inactiveId.toUpperCase(),
      b.resourceId,
    ]);
    expect(selected.resources).toMatchObject([
      { id: inactiveId, isActive: false },
    ]);
    expect(selected.bookings).toMatchObject([
      { id: historicalId, status: 'COMPLETED' },
    ]);
    expect(selected.exceptions.map(({ id }) => id)).toEqual([opening]);
    const calendars = calendarListSchema.parse(
      (
        await api()
          .get(calendarsPath(a))
          .set('Cookie', sessionA.Cookie)
          .expect(200)
      ).body,
    );
    expect(calendars.items.map(({ id }) => id).sort()).toEqual(
      [tenantCalendar.id, resourceCalendarId].sort(),
    );
  });

  it('validates agenda ranges and keeps business-local midnight boundaries', async () => {
    const timezone = 'Asia/Tokyo';
    const local = fixture('crm-agenda-tz');
    await seed(local, await hash(password, 12));
    await db
      .update(tenants)
      .set({ timezone })
      .where(eq(tenants.id, local.tenantId));
    const session = await login(local.email);
    const following = new Date(at('00:00').getTime() + 86_400_000)
      .toISOString()
      .slice(0, 10);
    const dates = { from: following, to: following };
    const late = { ...local, bookingId: randomUUID() };
    await seedBooking(late, at('18:00'), at('18:30'));
    const output = await api()
      .get(agendaPath(local))
      .query(dates)
      .set('Cookie', session.Cookie)
      .expect(200);
    expect(agendaViewSchema.parse(output.body)).toMatchObject({
      ...dates,
      timezone,
      bookings: [{ id: late.bookingId, startAt: at('18:00').toISOString() }],
    });
    const tooLong = await api()
      .get(agendaPath(local))
      .query({ from: '2031-01-01', to: '2031-01-15' })
      .set('Cookie', session.Cookie)
      .expect(400);
    expect(tooLong.body).toMatchObject({
      code: 'validation',
      reason: 'range_too_large',
    });
    await api()
      .get(agendaPath(local))
      .query({ ...dates, resourceId: 'invalid' })
      .set('Cookie', session.Cookie)
      .expect(400);
    await api()
      .get(agendaPath(local))
      .query({ ...dates, serviceId: local.serviceId })
      .set('Cookie', session.Cookie)
      .expect(400);
    await api()
      .get(agendaPath(local))
      .query(dates)
      .set('Cookie', sessionA.Cookie)
      .expect(404);
  });

  it('requires a session and the current permission on all the reads', async () => {
    for (const [path, query] of reads) {
      const anonymous = await api().get(path).query(query).expect(401);
      expect(anonymous.body).toMatchObject({ reason: 'session_required' });
      const limited = await api()
        .get(path)
        .query(query)
        .set('Cookie', sessionB.Cookie)
        .expect(403);
      expect(limited.body).toMatchObject({ reason: 'missing_permission' });
    }
  });

  it('offers a slot across midnight only when both local days are requested', async () => {
    const local = fixture('crm-slots-midnight');
    const { tenantId, resourceId, serviceId } = local;
    await seed(local, await hash(password, 12));
    await db
      .update(tenants)
      .set({ timezone: 'Asia/Tokyo' })
      .where(eq(tenants.id, tenantId));

    const firstDate = at('00:00');
    const secondDate = new Date(firstDate.getTime());
    secondDate.setUTCDate(secondDate.getUTCDate() + 1);
    const secondDay = secondDate.toISOString().slice(0, 10);
    const calendarId = randomUUID();
    await db
      .insert(availabilityCalendars)
      .values({ id: calendarId, tenantId, scope: 'RESOURCE', resourceId });
    await db.insert(availabilityRules).values([
      {
        tenantId,
        calendarId,
        weekday: firstDate.getUTCDay(),
        startTime: '23:30',
        endTime: '24:00',
      },
      {
        tenantId,
        calendarId,
        weekday: secondDate.getUTCDay(),
        startTime: '00:00',
        endTime: '00:15',
      },
    ]);

    const session = await login(local.email);
    const slots = async (to: string) => {
      const response = await api()
        .get(base(tenantId) + '/free-slots')
        .query({ from: tomorrow, to, serviceId, resourceId })
        .set('Cookie', session.Cookie)
        .expect(200);
      return freeSlotListSchema.parse(response.body).items;
    };
    const endsAtMidnight = {
      resourceId,
      startAt: new Date(`${tomorrow}T23:30:00+09:00`).toISOString(),
      endAt: new Date(`${secondDay}T00:00:00+09:00`).toISOString(),
    };
    const crossesMidnight = {
      resourceId,
      startAt: new Date(`${tomorrow}T23:45:00+09:00`).toISOString(),
      endAt: new Date(`${secondDay}T00:15:00+09:00`).toISOString(),
    };

    expect(await slots(secondDay)).toEqual([endsAtMidnight, crossesMidnight]);
    expect(await slots(tomorrow)).toEqual([endsAtMidnight]);
  });

  it('reflects CRM calendar edits in free slots and preserves attributed history', async () => {
    const data = calendarBusiness;
    const tenant = base(data.tenantId);
    const get = (path: string) =>
      api()
        .get(tenant + path)
        .set('Cookie', calendarSession.Cookie);
    const mutate = (
      method: 'put' | 'post' | 'delete',
      path: string,
      key = randomUUID(),
    ) =>
      api()
        [method](tenant + path)
        .set(calendarSession)
        .set('Origin', origin)
        .set('Idempotency-Key', key);
    const calendarPath = `/resources/${data.resourceId}/calendar`;
    const ranges = {
      from: at('08:00').toISOString(),
      to: at('17:00').toISOString(),
    };
    const list = await get('/calendars')
      .expect(200)
      .expect('Cache-Control', 'no-store');
    const [tenantCalendar] = calendarListSchema.parse(list.body).items;
    expect(tenantCalendar).toMatchObject({ scope: 'TENANT', resourceId: null });
    const slots = async () => {
      const result = await get('/free-slots')
        .query({
          from: tomorrow,
          to: tomorrow,
          resourceId: data.resourceId,
          serviceId: data.serviceId,
        })
        .expect(200);
      return freeSlotListSchema
        .parse(result.body)
        .items.map((slot) => slot.startAt);
    };
    expect(await slots()).toContain(at('09:00').toISOString());
    const requestKey = randomUUID();
    const created = await mutate('put', calendarPath, requestKey).expect(201);
    const own = calendarSchema.parse(created.body);
    expect(own).toMatchObject({
      scope: 'RESOURCE',
      resourceId: data.resourceId,
    });
    await mutate('put', calendarPath, requestKey).expect(201, created.body);
    await mutate('put', calendarPath).expect(200, created.body);
    await mutate(
      'put',
      `/resources/${a.resourceId}/calendar`,
      requestKey,
    ).expect(409);
    expect(await slots()).toEqual([]);

    const rulesPath = `/calendars/${own.id}/rules`;
    await get(rulesPath).expect(200, { rules: [] });
    const weekday = [
      'SUNDAY',
      'MONDAY',
      'TUESDAY',
      'WEDNESDAY',
      'THURSDAY',
      'FRIDAY',
      'SATURDAY',
    ][at('09:00').getUTCDay()];
    const rules = {
      rules: [{ weekday, startTime: '10:00', endTime: '24:00' }],
    };
    await mutate('put', rulesPath).send(rules).expect(200, rules);
    await mutate('put', rulesPath)
      .send({ rules: [...rules.rules, ...rules.rules] })
      .expect(400);
    await get(rulesPath).expect(200, rules);
    expect(await slots()).toContain(at('10:30').toISOString());
    expect(await slots()).not.toContain(at('10:00').toISOString());
    const addException = (
      calendarId: string,
      kind: 'BLOCK' | 'OPENING',
      start: string,
      end: string,
      key = randomUUID(),
    ) =>
      mutate('post', '/availability-exceptions', key).send({
        calendarId,
        kind,
        startAt: at(start).toISOString(),
        endAt: at(end).toISOString(),
      });
    const block = availabilityExceptionSchema.parse(
      (
        await addException(
          tenantCalendar!.id,
          'BLOCK',
          '10:30',
          '11:00',
        ).expect(201)
      ).body,
    );
    expect(await slots()).not.toContain(at('10:30').toISOString());
    const exceptionKey = randomUUID();
    const opening = availabilityExceptionSchema.parse(
      (
        await addException(
          own.id,
          'OPENING',
          '09:30',
          '10:30',
          exceptionKey,
        ).expect(201)
      ).body,
    );
    expect(opening.createdByMembershipId).toBe(data.membershipId);
    await addException(
      own.id,
      'OPENING',
      '09:30',
      '10:30',
      exceptionKey,
    ).expect(201, opening);
    await addException(
      own.id,
      'OPENING',
      '09:15',
      '10:30',
      exceptionKey,
    ).expect(409);
    expect(await slots()).toContain(at('09:30').toISOString());
    await mutate('delete', calendarPath)
      .expect(409)
      .expect(({ body }) =>
        expect(body.reason).toBe('calendar_has_exceptions'),
      );
    const removalKey = randomUUID();
    for (let count = 0; count < 2; count++) {
      await mutate(
        'delete',
        `/availability-exceptions/${opening.id}`,
        removalKey,
      )
        .expect(409)
        .expect(({ body }) => expect(body.reason).toBe('opening_in_use'));
    }
    const unused = availabilityExceptionSchema.parse(
      (await addException(own.id, 'OPENING', '08:00', '08:30').expect(201))
        .body,
    );
    await mutate('delete', `/availability-exceptions/${unused.id}`).expect(204);
    const visible = await get('/availability-exceptions')
      .query({ ...ranges, calendarId: own.id })
      .expect(200);
    expect(availabilityExceptionListSchema.parse(visible.body).items).toEqual([
      opening,
    ]);
    const [removed] = await db
      .select()
      .from(availabilityExceptions)
      .where(eq(availabilityExceptions.id, unused.id));
    expect(removed).toMatchObject({
      removedByMembershipId: data.membershipId,
      removedAt: expect.any(Date),
    });
    await mutate('delete', `/availability-exceptions/${block.id}`).expect(204);
    expect(await slots()).toContain(at('10:30').toISOString());
    const businessOpening = availabilityExceptionSchema.parse(
      (
        await addException(
          tenantCalendar!.id,
          'OPENING',
          '09:45',
          '10:30',
        ).expect(201)
      ).body,
    );
    await mutate(
      'delete',
      `/availability-exceptions/${businessOpening.id}`,
    ).expect(204);
    await mutate('put', rulesPath).send({ rules: [] }).expect(200);
    await get(rulesPath).expect(200, { rules: [] });

    await db
      .update(slotClaims)
      .set({ status: 'CLOSED', closedAt: new Date() })
      .where(eq(slotClaims.bookingId, data.bookingId));
    const openingPath = `/availability-exceptions/${opening.id}`;
    await mutate('delete', openingPath).expect(204);
    await mutate('delete', openingPath).expect(204);
    const archiveKey = randomUUID();
    await mutate('delete', calendarPath, archiveKey).expect(204);
    await mutate('delete', calendarPath, archiveKey).expect(204);
    await get(rulesPath).expect(404);
    expect(await slots()).toContain(at('09:00').toISOString());
    const recreated = calendarSchema.parse(
      (await mutate('put', calendarPath).expect(201)).body,
    );
    expect(recreated.id).not.toBe(own.id);
    await mutate('delete', calendarPath).expect(204);
  });

  it('authorizes every calendar route in the real session composition', async () => {
    const tenant = base(a.tenantId);
    const [calendar] = await db
      .select()
      .from(availabilityCalendars)
      .where(eq(availabilityCalendars.tenantId, a.tenantId));
    const rules = `/calendars/${calendar!.id}/rules`;
    const exceptions = '/availability-exceptions';
    const resource = `/resources/${a.resourceId}/calendar`;
    const range = {
      from: at('08:00').toISOString(),
      to: at('17:00').toISOString(),
    };
    for (const [path, query] of [
      ['/calendars', {}],
      [rules, {}],
      [exceptions, range],
    ] as const) {
      await api()
        .get(tenant + path)
        .query(query)
        .expect(401);
      await api()
        .get(tenant + path)
        .query(query)
        .set('Cookie', sessionB.Cookie)
        .expect(403);
    }
    const key = randomUUID();
    for (const [method, path] of [
      ['put', resource],
      ['delete', resource],
      ['put', rules],
      ['post', exceptions],
      ['delete', `${exceptions}/${randomUUID()}`],
    ] as const) {
      const write = () => api()[method](tenant + path);
      await write()
        .set('Origin', origin)
        .set('Idempotency-Key', key)
        .expect(401);
      await write()
        .set(sessionA)
        .set('Origin', 'http://other.example.test')
        .set('Idempotency-Key', key)
        .expect(403)
        .expect(({ body }) => expect(body.reason).toBe('origin_not_allowed'));
      await write()
        .set('Cookie', sessionA.Cookie)
        .set('Origin', origin)
        .set('Idempotency-Key', key)
        .expect(403)
        .expect(({ body }) => expect(body.reason).toBe('csrf_token_invalid'));
      await write()
        .set(sessionB)
        .set('Origin', origin)
        .set('Idempotency-Key', key)
        .expect(403)
        .expect(({ body }) => expect(body.reason).toBe('missing_permission'));
      await write().set(sessionA).set('Origin', origin).expect(400);
    }
    await api()
      .get(tenant + exceptions)
      .query({ ...range, calendarId: randomUUID() })
      .set('Cookie', sessionA.Cookie)
      .expect(404);
    await api()
      .get(tenant + exceptions)
      .query({ ...range, unknown: 'value' })
      .set('Cookie', sessionA.Cookie)
      .expect(400);
    await api()
      .put(tenant + `/resources/${b.resourceId}/calendar`)
      .set(sessionA)
      .set('Origin', origin)
      .set('Idempotency-Key', randomUUID())
      .expect(404);
  });

  it('scopes booking and resource IDs to the tenant selected by membership', async () => {
    await api().get(detail(b)).set('Cookie', sessionA.Cookie).expect(404);
    await api()
      .get(`${base(a.tenantId)}/bookings/${b.bookingId}`)
      .set('Cookie', sessionA.Cookie)
      .expect(404);
    await api()
      .get(`${base(a.tenantId)}/bookings/${b.bookingId}/events`)
      .set('Cookie', sessionA.Cookie)
      .expect(404);
    await api()
      .get(`${base(a.tenantId)}/resources/${b.resourceId}/windows`)
      .query({ from: tomorrow, to: tomorrow })
      .set('Cookie', sessionA.Cookie)
      .expect(404);
    const page = await api()
      .get(`${base(b.tenantId)}/bookings`)
      .set('Cookie', sessionB.Cookie)
      .expect(200);
    expect(
      bookingPageSchema.parse(page.body).items.map(({ id }) => id),
    ).toEqual([b.bookingId]);
  });

  it.each(changeRoutes)(
    'checks Origin, session, CSRF, role grant and key for %s',
    async (action, body) => {
      const path = `${detail(a)}/${action}`;
      const key = randomUUID();
      const mutate = () =>
        api().post(path).set('Idempotency-Key', key).send(body);
      const badOrigin = await mutate()
        .set(sessionA)
        .set('Origin', 'http://other.example.test')
        .expect(403);
      expect(badOrigin.body).toMatchObject({ reason: 'origin_not_allowed' });
      const anonymous = await mutate().set('Origin', origin).expect(401);
      expect(anonymous.body).toMatchObject({ reason: 'session_required' });
      const badCsrf = await mutate()
        .set('Cookie', sessionA.Cookie)
        .set('Origin', origin)
        .expect(403);
      expect(badCsrf.body).toMatchObject({ reason: 'csrf_token_invalid' });
      const limited = await mutate()
        .set(sessionB)
        .set('Origin', origin)
        .expect(403);
      expect(limited.body).toMatchObject({ reason: 'missing_permission' });
      await api()
        .post(path)
        .set(sessionA)
        .set('Origin', origin)
        .send(body)
        .expect(400);
    },
  );

  it('preserves the booking problem on each refused cancellation', async () => {
    const key = randomUUID();
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await api()
        .post(cancel(a))
        .set(sessionA)
        .set('Origin', origin)
        .set('Idempotency-Key', key)
        .send({
          ...cancelBody,
          expectedSourceSlot: {
            resourceId: a.resourceId,
            startAt: at('09:00').toISOString(),
          },
        })
        .expect(409);
      expect(response.body).toMatchObject({ reason: 'state_changed' });
    }
  });

  it('delegates rescheduling while keeping Admin exceptions and replay authorization separate', async () => {
    const grant = await pool.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
       SELECT m.tenant_id, m.role_id, p.id
       FROM tenant_memberships m CROSS JOIN permissions p
       WHERE m.id = $1 AND p.key = 'bookings.reschedule'`,
      [viewerMembership],
    );
    expect(grant.rowCount).toBe(1);
    const headers = {
      ...sessionB,
      Origin: origin,
      'Idempotency-Key': randomUUID(),
    };
    const body = {
      cause: 'CUSTOMER_REQUEST',
      startAt: at('10:00').toISOString(),
    };
    const submit = () =>
      api()
        .post(`${detail(a)}/reschedule`)
        .set(headers);
    try {
      const denied = await submit()
        .send({ ...body, adminException: { reason: 'Excepción solicitada' } })
        .expect(403);
      expect(denied.body).toMatchObject({ reason: 'admin_only' });
      await submit().send(body).expect(200);
    } finally {
      await pool.query(
        `DELETE FROM role_permissions rp USING tenant_memberships m, permissions p
         WHERE m.id = $1 AND p.key = 'bookings.reschedule'
           AND (rp.tenant_id, rp.role_id, rp.permission_id) = (m.tenant_id, m.role_id, p.id)`,
        [viewerMembership],
      );
    }
    const revoked = await submit().send(body).expect(403);
    expect(revoked.body).toMatchObject({ reason: 'missing_permission' });
  });

  it('preserves the late-change notice before accepting a cancellation', async () => {
    // The actual slot starts within the stored notice window.
    const noticeMinutes = 48 * 60;
    await db
      .update(bookings)
      .set({
        noticeSnapshot: noticeMinutes,
        depositRefundPolicySnapshot: 'NO_MONEY_BACK',
      })
      .where(eq(bookings.id, a.bookingId));

    const key = randomUUID();
    const send = () =>
      api()
        .post(cancel(a))
        .set(sessionA)
        .set('Origin', origin)
        .set('Idempotency-Key', key)
        .send({ cause: 'CUSTOMER_REQUEST' });
    for (const response of [
      await send().expect(422),
      await send().expect(422),
    ]) {
      expect(response.body).toMatchObject({
        reason: 'late_change_requires_acceptance',
        lateChange: {
          noticeMinutes,
          startAt: at('10:00').toISOString(),
          depositRefundPolicy: 'NO_MONEY_BACK',
        },
      });
    }
  });

  it('denies cancellation without a role grant and replays the migrated ADMIN cancellation', async () => {
    const headers = {
      ...sessionA,
      Origin: origin,
      'Idempotency-Key': randomUUID(),
    };
    const denied = await api()
      .post(cancel(a))
      .set({ ...headers, ...sessionB })
      .send(cancelBody)
      .expect(403);
    expect(denied.body).toMatchObject({ reason: 'missing_permission' });
    const response = await api()
      .post(cancel(a))
      .set(headers)
      .send(cancelBody)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    const result = bookingDetailSchema.parse(response.body);
    expect(result).toMatchObject({
      booking: { id: a.bookingId, status: 'CANCELLED' },
      cancelReason: 'Mantenimiento',
    });
    const replay = await api()
      .post(cancel(a))
      .set(headers)
      .send(cancelBody)
      .expect(200);
    expect(replay.body).toEqual(result);
    const wrongTarget = await api()
      .post(`${base(a.tenantId)}/bookings/${b.bookingId}/cancel`)
      .set(headers)
      .send(cancelBody)
      .expect(409);
    expect(wrongTarget.body).toMatchObject({
      reason: 'idempotency_key_reused',
    });
    const events = await db
      .select()
      .from(bookingEvents)
      .where(eq(bookingEvents.bookingId, a.bookingId));
    expect(
      events.filter(({ eventType }) => eventType === 'CANCELLED'),
    ).toHaveLength(1);
    const [claim] = await db
      .select()
      .from(slotClaims)
      .where(eq(slotClaims.bookingId, a.bookingId));
    expect(claim?.status).toBe('CLOSED');
  });

  it('reschedules for ADMIN and replays the original source and destination', async () => {
    const headers = {
      ...sessionB,
      Origin: origin,
      'Idempotency-Key': randomUUID(),
    };
    const path = `${detail(b)}/reschedule`;
    const body = {
      cause: 'CUSTOMER_REQUEST',
      expectedSourceSlot: {
        resourceId: b.resourceId,
        startAt: at('10:00').toISOString(),
      },
      startAt: at('11:00').toISOString(),
    };
    const submit = () => api().post(path).set(headers).send(body);
    const first = await submit()
      .expect(200)
      .expect('Cache-Control', 'no-store');
    const result = rescheduleResultSchema.parse(first.body);
    expect(result.previousSlot.startAt).toBe(at('10:00').toISOString());
    expect(result.booking.booking.startAt).toBe(body.startAt);
    expect((await submit().expect(200)).body).toEqual(result);
    const events = await db
      .select()
      .from(bookingEvents)
      .where(eq(bookingEvents.bookingId, b.bookingId));
    expect(
      events.filter(({ eventType }) => eventType === 'RESCHEDULED'),
    ).toHaveLength(1);
  });

  it('records and corrects an outcome for ADMIN, replaying each original result', async () => {
    const match = { ...b, bookingId: randomUUID() };
    const start = new Date(Date.now() - 2 * 60 * 60_000);
    await seedBooking(match, start, new Date(start.getTime() + 30 * 60_000));
    // The two endpoints have different permissions and operation identities.
    const headers = {
      ...sessionB,
      Origin: origin,
      'Idempotency-Key': randomUUID(),
    };
    const record = () =>
      api()
        .post(`${detail(match)}/outcome`)
        .set(headers)
        .send({ outcome: 'COMPLETED' });
    const correct = () =>
      api()
        .post(`${detail(match)}/outcome-correction`)
        .set(headers)
        .send({ outcome: 'NO_SHOW', reason: 'Asistencia verificada' });
    const recorded = bookingDetailSchema.parse(
      (await record().expect(200)).body,
    );
    expect(recorded.booking.status).toBe('COMPLETED');
    const corrected = bookingDetailSchema.parse(
      (await correct().expect(200)).body,
    );
    expect(corrected.booking.status).toBe('NO_SHOW');
    expect((await record().expect(200)).body).toEqual(recorded);
    expect((await correct().expect(200)).body).toEqual(corrected);
    const events = await db
      .select()
      .from(bookingEvents)
      .where(eq(bookingEvents.bookingId, match.bookingId));
    expect(events).toHaveLength(3);
    expect(events).toContainEqual(
      expect.objectContaining({
        fromStatus: 'COMPLETED',
        toStatus: 'NO_SHOW',
        reason: 'Asistencia verificada',
        actorMembershipId: b.membershipId,
      }),
    );
  });

  it('creates and replays a single walk-in from the private remainder', async () => {
    const source = { ...b, bookingId: randomUUID() };
    const minute = 60_000;
    const now = Date.now();
    const startAt = new Date(now - 10 * minute);
    const endAt = new Date(now + 90 * minute);
    const walkInStart = new Date(now + 10 * minute);
    await seedBooking(source, startAt, endAt);
    const [calendar] = await db
      .select({ id: availabilityCalendars.id })
      .from(availabilityCalendars)
      .where(eq(availabilityCalendars.tenantId, b.tenantId));
    await db.insert(availabilityExceptions).values({
      tenantId: b.tenantId,
      calendarId: calendar!.id,
      kind: 'OPENING',
      startAt,
      endAt,
      createdByMembershipId: b.membershipId,
    });

    const headers = {
      ...sessionB,
      Origin: origin,
      'Idempotency-Key': randomUUID(),
    };
    await api()
      .post(`${detail(source)}/outcome`)
      .set(headers)
      .send({ outcome: 'COMPLETED' })
      .expect(200);
    const body = {
      customer: { newCustomer: { fullName: 'Cliente del remanente' } },
      serviceId: b.serviceId,
      startAt: walkInStart.toISOString(),
    };
    const path = `${detail(source)}/remainder-walk-ins`;
    await api()
      .post(path)
      .set({ ...headers, ...sessionA })
      .send(body)
      .expect(404);
    const submit = () => api().post(path).set(headers).send(body);
    const created = await submit()
      .expect(201)
      .expect('Cache-Control', 'no-store');
    const result = confirmedCrmBookingWithoutDepositSchema.parse(created.body);
    expect(result.booking).toMatchObject({
      customer: { fullName: body.customer.newCustomer.fullName },
      resource: { id: b.resourceId },
      startAt: body.startAt,
    });
    expect(result.booking.id).not.toBe(source.bookingId);
    expect((await submit().expect(201)).body).toEqual(result);

    const sourceEvents = await db
      .select()
      .from(bookingEvents)
      .where(eq(bookingEvents.bookingId, source.bookingId));
    expect(
      sourceEvents.filter(({ eventType }) => eventType === 'REMAINDER_REUSED'),
    ).toHaveLength(1);
    const claims = await db
      .select()
      .from(slotClaims)
      .where(eq(slotClaims.bookingId, source.bookingId));
    expect(
      claims.filter(
        ({ status, kind }) =>
          status === 'ACTIVE' && kind === 'PRIVATE_REMAINDER',
      ),
    ).toHaveLength(2);
  });

  describe('booking policy administration', () => {
    const tenant = base(policyBusiness.tenantId);
    const policies = tenant + '/booking-policies';
    const assignment = tenant + '/settings/resource-assignment';
    const tenantPolicy = policies + '/tenant';
    const servicePolicy = policies + '/services/' + policyBusiness.serviceId;
    const resourcePolicy = policies + '/resources/' + policyBusiness.resourceId;
    const pair = {
      serviceId: policyBusiness.serviceId,
      resourceId: policyBusiness.resourceId,
    };
    const override = {
      noticeMinutes: null,
      reminderLeadMinutes: null,
      deposit: null,
      depositRefundPolicy: null,
      rescheduleLimit: null,
    };
    const defaults = {
      ...override,
      bookingLeadMinutes: null,
      futureBookingLimit: null,
    };
    const get = (path: string) =>
      api().get(path).set('Cookie', policySession.Cookie);
    const put = (path: string, body: object, key = randomUUID()) =>
      api()
        .put(path)
        .set(policySession)
        .set('Origin', origin)
        .set('Idempotency-Key', key)
        .send(body);
    const remove = (path: string) =>
      api()
        .delete(path)
        .set(policySession)
        .set('Origin', origin)
        .set('Idempotency-Key', randomUUID());

    it('uses session and write guards and separates read and delegated write access', async () => {
      const viewerPolicies = base(a.tenantId) + '/booking-policies';
      await api().get(policies).expect(401);
      await api().get(policies).set('Cookie', sessionA.Cookie).expect(404);
      await api()
        .get(viewerPolicies)
        .set('Cookie', sessionB.Cookie)
        .expect(403);
      const grant = (permission: string) =>
        pool.query(
          'INSERT INTO role_permissions (tenant_id, role_id, permission_id) ' +
            'SELECT m.tenant_id, m.role_id, p.id FROM tenant_memberships m CROSS JOIN permissions p ' +
            'WHERE m.id = $1 AND p.key = $2',
          [viewerMembership, permission],
        );
      await grant('schedule.view');
      const viewerPut = () =>
        api()
          .put(viewerPolicies + '/tenant')
          .set(sessionB)
          .set('Origin', origin)
          .set('Idempotency-Key', randomUUID())
          .send(defaults);
      try {
        await api()
          .get(viewerPolicies)
          .set('Cookie', sessionB.Cookie)
          .expect(200, { items: [] })
          .expect('Cache-Control', 'no-store');
        await viewerPut()
          .expect(403)
          .expect(({ body }) => {
            expect(body).toMatchObject({ reason: 'missing_permission' });
          });
        expect((await grant('policies.manage')).rowCount).toBe(1);
        await viewerPut().expect(200);
      } finally {
        await pool.query(
          'DELETE FROM role_permissions WHERE role_id = (SELECT role_id FROM tenant_memberships WHERE id = $1)',
          [viewerMembership],
        );
      }
      await put(tenantPolicy, defaults)
        .set('Origin', 'http://other.example.test')
        .expect(403)
        .expect(({ body }) =>
          expect(body).toMatchObject({ reason: 'origin_not_allowed' }),
        );
      await put(tenantPolicy, defaults)
        .set('X-CSRF-Token', 'invalid')
        .expect(403)
        .expect(({ body }) =>
          expect(body).toMatchObject({ reason: 'csrf_token_invalid' }),
        );
      await api()
        .put(tenantPolicy)
        .set(policySession)
        .set('Origin', origin)
        .send(defaults)
        .expect(400)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            errors: [{ path: '/Idempotency-Key' }],
          }),
        );
    });

    it('lists, replaces, previews and removes scoped policies with stable IDs and replay', async () => {
      await get(policies)
        .expect(200, { items: [] })
        .expect('Cache-Control', 'no-store');
      await get(policies + '/effective')
        .query({ serviceId: pair.serviceId })
        .expect(400);
      await get(policies + '/effective')
        .query({ ...pair, resourceId: b.resourceId })
        .expect(404);
      await get(policies + '/effective')
        .query(pair)
        .expect(200)
        .expect(({ body }) =>
          expect(
            effectiveBookingPolicySchema.parse(body).sources.noticeMinutes,
          ).toBe('DEFAULT'),
        );
      await put(tenantPolicy, { ...defaults, tenantId: b.tenantId }).expect(
        400,
      );
      await put(servicePolicy, defaults).expect(400);
      await put(policies + '/services/' + b.serviceId, override).expect(404);
      await remove(policies + '/resources/' + b.resourceId).expect(404);
      const update = { ...defaults, noticeMinutes: 60 };
      const key = randomUUID();
      const first = await put(tenantPolicy, update, key)
        .expect(200)
        .expect('Cache-Control', 'no-store');
      const replacement = await put(tenantPolicy, defaults).expect(200);
      expect(bookingPolicySchema.parse(replacement.body).id).toBe(
        bookingPolicySchema.parse(first.body).id,
      );
      await put(tenantPolicy, update, key).expect(200, first.body);
      await put(tenantPolicy, defaults, key).expect(409);
      const overrideKey = randomUUID();
      await put(
        servicePolicy,
        { ...override, noticeMinutes: 45 },
        overrideKey,
      ).expect(200);
      await put(resourcePolicy, { ...override, noticeMinutes: 10 }).expect(200);
      const anotherService = randomUUID();
      await db.insert(services).values({
        id: anotherService,
        tenantId: policyBusiness.tenantId,
        name: 'Another service',
        duration: 30,
        price: '0.00',
      });
      await put(
        policies + '/services/' + anotherService,
        { ...override, noticeMinutes: 45 },
        overrideKey,
      ).expect(409);
      const incompatible = await get(policies + '/effective')
        .query({ ...pair, serviceId: anotherService })
        .expect(404);
      expect(incompatible.body).toMatchObject({ code: 'not_found' });
      const list = await get(policies).expect(200);
      expect(
        bookingPolicyListSchema
          .parse(list.body)
          .items.map(({ scope }) => scope),
      ).toEqual(['TENANT', 'SERVICE', 'RESOURCE']);
      async function expectNotice(value: number, source: string) {
        const response = await get(policies + '/effective')
          .query(pair)
          .expect(200);
        expect(effectiveBookingPolicySchema.parse(response.body)).toMatchObject(
          {
            noticeMinutes: value,
            sources: { noticeMinutes: source },
          },
        );
      }
      await expectNotice(10, 'RESOURCE');
      const deleteKey = randomUUID();
      const removeResource = () =>
        api()
          .delete(resourcePolicy)
          .set(policySession)
          .set('Origin', origin)
          .set('Idempotency-Key', deleteKey);
      await removeResource().expect(204).expect('Cache-Control', 'no-store');
      await expectNotice(45, 'SERVICE');
      await put(resourcePolicy, { ...override, noticeMinutes: 10 }).expect(200);
      await removeResource().expect(204, '');
      await expectNotice(10, 'RESOURCE');
      await remove(resourcePolicy).expect(204);
      await remove(resourcePolicy).expect(204);
      await remove(servicePolicy).expect(204);
      await expectNotice(600, 'DEFAULT');
    });

    it('preserves the private rotation cursor when changing the mode', async () => {
      await db
        .update(tenants)
        .set({ resourceRotationCursor: pair.resourceId })
        .where(eq(tenants.id, policyBusiness.tenantId));
      await get(assignment).expect(200, { mode: 'PREFERENCE_ORDER' });
      await put(assignment, { mode: 'ROTATION', cursor: null }).expect(400);
      await put(assignment, { mode: 'ROTATION' }).expect(200, {
        mode: 'ROTATION',
      });
      await get(assignment).expect(200, { mode: 'ROTATION' });
      await put(assignment, { mode: 'PREFERENCE_ORDER' }).expect(200, {
        mode: 'PREFERENCE_ORDER',
      });
      const [stored] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, policyBusiness.tenantId));
      expect(stored?.resourceRotationCursor).toBe(pair.resourceId);
    });

    it('applies saved lead time to free slots and saved deposit rules to booking creation', async () => {
      const slots = () =>
        get(tenant + '/free-slots')
          .query({
            ...pair,
            from: tomorrow,
            to: tomorrow,
          })
          .expect(200);
      const book = () =>
        api()
          .post(tenant + '/bookings')
          .set(policySession)
          .set('Origin', origin)
          .set('Idempotency-Key', randomUUID())
          .send({
            ...pair,
            startAt: at('09:00').toISOString(),
            customer: { customerId: policyBusiness.customerId },
          });
      expect(
        freeSlotListSchema.parse((await slots()).body).items.length,
      ).toBeGreaterThan(0);
      await put(tenantPolicy, {
        ...defaults,
        bookingLeadMinutes: 2_880,
      }).expect(200);
      expect(freeSlotListSchema.parse((await slots()).body).items).toEqual([]);
      await book()
        .expect(422)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            code: 'rule_violation',
            reason: 'booking_lead_not_met',
          }),
        );
      await put(tenantPolicy, {
        ...defaults,
        noticeMinutes: 25,
        deposit: { mode: 'FIXED', value: '10.00' },
      }).expect(200);
      await book()
        .expect(422)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            code: 'rule_violation',
            reason: 'deposit_required',
          }),
        );
      const persisted = () =>
        db
          .select()
          .from(bookings)
          .where(eq(bookings.tenantId, policyBusiness.tenantId));
      expect(await persisted()).toHaveLength(1);
      await put(resourcePolicy, {
        ...override,
        deposit: { mode: 'DISABLED', value: null },
      }).expect(200);
      await book().expect(201);
      expect(await persisted()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ noticeSnapshot: 25 }),
        ]),
      );
    });
  });

  it('serializes competing applies, preserves audit metadata and rolls back a replacement', async () => {
    const customerId = randomUUID();
    await db.insert(customers).values({ id: customerId, tenantId: a.tenantId });
    const data = { ...a, customerId };
    const otherActor = {
      ...data,
      userId: b.userId,
      membershipId: viewerMembership,
    };
    const commands = restrictionCommands(data);
    const competing = restrictionCommands(otherActor);
    const transactions = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    const restrictions = app.get<CustomerRestrictions>(CUSTOMER_RESTRICTIONS);
    const context = verifiedTenantContext({
      tenantId: a.tenantId,
      actor: { kind: 'member', userId: a.userId, membershipId: a.membershipId },
    });
    const rows = () =>
      db
        .select()
        .from(customerRestrictions)
        .where(eq(customerRestrictions.customerId, customerId));

    await expect(commands.read()).resolves.toBe('NONE');
    await expect(commands.remove('No restriction')).rejects.toMatchObject({
      reason: 'no_active_restriction',
    });
    await expect(
      restrictionCommands({ ...b, customerId }).apply(
        'BLOCKED',
        'Foreign customer',
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      restrictionCommands({ ...b, customerId }).read(),
    ).resolves.toBe('NONE');

    let signalEntered!: () => void;
    const entered = new Promise<void>((resolve) => (signalEntered = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = transactions.runInTenant(a.tenantId, async (scope) => {
      const applied = await restrictions.applyInScope(
        scope,
        context,
        customerId,
        {
          kind: 'BLOCKED',
          reason: 'First restriction',
        },
      );
      signalEntered();
      await held;
      return applied;
    });
    await Promise.race([entered, first]);
    const second = competing.apply('FULL_PREPAYMENT', 'Replacement reason');
    try {
      await vi.waitFor(async () => {
        const waiting = await pool.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
           AND wait_event_type = 'Lock' AND query ILIKE '%for no key update%'`,
        );
        expect(waiting.rowCount).toBe(1);
      });
      expect(await rows()).toEqual([]);
    } finally {
      release();
      await Promise.allSettled([first, second]);
    }
    const [initial, replacement] = await Promise.all([first, second]);
    expect(replacement).toMatchObject({
      kind: 'FULL_PREPAYMENT',
      reason: 'Replacement reason',
      appliedByMembershipId: viewerMembership,
      effectiveTo: null,
    });
    const history = await rows();
    expect(history).toHaveLength(2);
    expect(history.find(({ id }) => id === initial.id)).toMatchObject({
      kind: 'BLOCKED',
      reason: 'First restriction',
      appliedByMembershipId: a.membershipId,
      effectiveTo: new Date(replacement.effectiveFrom),
      removedByMembershipId: viewerMembership,
      removalReason: 'Replacement reason',
    });

    const laterFailure = new Error('Caller rejected the transaction');
    await expect(
      transactions.runInTenant(a.tenantId, async (scope) => {
        await restrictions.applyInScope(scope, context, customerId, {
          kind: 'BLOCKED',
          reason: 'Rolled-back replacement',
        });
        expect(
          await restrictions.readActiveKind(scope, a.tenantId, customerId),
        ).toBe('BLOCKED');
        throw laterFailure;
      }),
    ).rejects.toBe(laterFailure);
    const afterRollback = await rows();
    expect(afterRollback).toEqual(expect.arrayContaining(history));
    expect(afterRollback).toHaveLength(history.length);
    await expect(commands.read()).resolves.toBe('FULL_PREPAYMENT');

    const removed = await commands.remove('Restriction cleared');
    expect(removed).toMatchObject({
      id: replacement.id,
      effectiveTo: expect.any(String),
      removedByMembershipId: a.membershipId,
      removalReason: 'Restriction cleared',
    });
    await expect(commands.read()).resolves.toBe('NONE');
  });

  it.each(['manual booking', 'remainder walk-in'])(
    'enforces customer restrictions with a real session on %s',
    async (flow) => {
      const walkIn = flow === 'remainder walk-in';
      const data = fixture(walkIn ? 'restricted-walk-in' : 'restricted-manual');
      await seed(data, await hash(password, 12));
      const session = await login(data.email);
      const headers = { ...session, Origin: origin };
      let path = `${base(data.tenantId)}/bookings`;
      let startAt = at('11:00');

      if (walkIn) {
        const source = { ...data, bookingId: randomUUID() };
        const now = Date.now();
        const sourceStart = new Date(now - 10 * 60_000);
        const sourceEnd = new Date(now + 90 * 60_000);
        startAt = new Date(now + 10 * 60_000);
        await seedBooking(source, sourceStart, sourceEnd);
        const [calendar] = await db
          .select({ id: availabilityCalendars.id })
          .from(availabilityCalendars)
          .where(eq(availabilityCalendars.tenantId, data.tenantId));
        await db.insert(availabilityExceptions).values({
          tenantId: data.tenantId,
          calendarId: calendar!.id,
          kind: 'OPENING',
          startAt: sourceStart,
          endAt: sourceEnd,
          createdByMembershipId: data.membershipId,
        });
        await api()
          .post(`${detail(source)}/outcome`)
          .set(headers)
          .set('Idempotency-Key', randomUUID())
          .send({ outcome: 'COMPLETED' })
          .expect(200);
        path = `${detail(source)}/remainder-walk-ins`;
      }

      const submit = (acknowledgeBlockedCustomer?: boolean) =>
        api()
          .post(path)
          .set(headers)
          .set('Idempotency-Key', randomUUID())
          .send({
            customer: { customerId: data.customerId },
            serviceId: data.serviceId,
            ...(!walkIn && { resourceId: data.resourceId }),
            startAt: startAt.toISOString(),
            acknowledgeBlockedCustomer,
          });
      const bookingCount = async () =>
        (
          await db
            .select({ id: bookings.id })
            .from(bookings)
            .where(eq(bookings.tenantId, data.tenantId))
        ).length;
      const countBefore = await bookingCount();
      const restrictions = restrictionCommands(data);
      await restrictions.apply('FULL_PREPAYMENT', 'Requires full prepayment');

      expect((await submit(true).expect(422)).body).toMatchObject({
        code: 'rule_violation',
        reason: 'deposit_required',
      });
      expect(await bookingCount()).toBe(countBefore);
      await restrictions.apply('BLOCKED', 'Customer blocked');

      expect((await submit().expect(422)).body).toMatchObject({
        code: 'rule_violation',
        reason: 'customer_blocked_requires_acknowledgement',
      });
      expect(await bookingCount()).toBe(countBefore);
      const created = confirmedCrmBookingWithoutDepositSchema.parse(
        (await submit(true).expect(201)).body,
      );
      expect(created).toMatchObject({
        booking: {
          customer: { id: data.customerId },
          startAt: startAt.toISOString(),
        },
        blockedException: true,
        createdByMembershipId: data.membershipId,
      });
      expect(await bookingCount()).toBe(countBefore + 1);
      const [event] = await db
        .select()
        .from(bookingEvents)
        .where(
          and(
            eq(bookingEvents.bookingId, created.booking.id),
            eq(bookingEvents.eventType, 'CREATED'),
          ),
        );
      expect(event).toMatchObject({
        actorKind: 'MEMBER',
        actorMembershipId: data.membershipId,
      });
    },
  );

  describe('manual CRM booking', () => {
    const path = `${base(a.tenantId)}/bookings`;
    const slot = { serviceId: a.serviceId, resourceId: a.resourceId };
    const existingCustomer = { customerId: a.customerId };

    it('requires session, Origin, CSRF, bookings.create and a request key', async () => {
      const body = {
        ...slot,
        customer: existingCustomer,
        startAt: at('09:00').toISOString(),
      };
      const submit = () =>
        api().post(path).set('Idempotency-Key', randomUUID()).send(body);
      const badOrigin = await submit()
        .set(sessionA)
        .set('Origin', 'http://other.example.test')
        .expect(403);
      expect(badOrigin.body).toMatchObject({ reason: 'origin_not_allowed' });
      const anonymous = await submit().set('Origin', origin).expect(401);
      expect(anonymous.body).toMatchObject({ reason: 'session_required' });
      const badCsrf = await submit()
        .set('Cookie', sessionA.Cookie)
        .set('Origin', origin)
        .expect(403);
      expect(badCsrf.body).toMatchObject({ reason: 'csrf_token_invalid' });
      const denied = await submit()
        .set(sessionB)
        .set('Origin', origin)
        .expect(403);
      expect(denied.body).toMatchObject({ reason: 'missing_permission' });
      const key = await api()
        .post(path)
        .set(sessionA)
        .set('Origin', origin)
        .send(body)
        .expect(400);
      expect(key.body).toMatchObject({
        errors: [{ path: '/Idempotency-Key' }],
      });
    });

    it('books an existing customer in the selected tenant and preserves attendee contact', async () => {
      const body = {
        ...slot,
        customer: existingCustomer,
        attendeeName: 'Acompañante',
        attendeePhone: '+12025550112',
        startAt: at('09:00').toISOString(),
      };
      const submit = (customer: typeof existingCustomer) =>
        api()
          .post(path)
          .set(sessionA)
          .set('Origin', origin)
          .set('Idempotency-Key', randomUUID())
          .send({ ...body, customer });
      await submit({ customerId: b.customerId }).expect(404);
      const response = await submit(existingCustomer)
        .expect(201)
        .expect('Cache-Control', 'no-store');
      expect(bookingDetailSchema.parse(response.body)).toMatchObject({
        booking: {
          customer: { id: a.customerId },
          resource: { id: a.resourceId },
          status: 'CONFIRMED',
          origin: 'CRM',
          attendeeName: body.attendeeName,
          endAt: at('09:30').toISOString(),
        },
        attendeePhone: body.attendeePhone,
        createdByMembershipId: a.membershipId,
      });
    });

    it('uses only bookings.create for a new customer and replays without duplicating it or the booking', async () => {
      const grant = await pool.query<{
        role_id: string;
        permission_id: string;
      }>(
        `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
         SELECT m.tenant_id, m.role_id, p.id FROM tenant_memberships m CROSS JOIN permissions p
         WHERE m.id = $1 AND p.key = 'bookings.create' RETURNING role_id, permission_id`,
        [viewerMembership],
      );
      expect(grant.rowCount).toBe(1);
      const body = {
        ...slot,
        resourceId: null,
        customer: {
          newCustomer: { fullName: 'Cliente OPE 02', phone: '+12025550113' },
        },
        startAt: at('11:30').toISOString(),
      };
      const bookingKey = randomUUID();
      const submit = () =>
        api()
          .post(path)
          .set(sessionB)
          .set('Origin', origin)
          .set('Idempotency-Key', bookingKey)
          .send(body);
      try {
        const first = bookingDetailSchema.parse(
          (await submit().expect(201)).body,
        );
        expect(first).toMatchObject({
          booking: {
            customer: { fullName: body.customer.newCustomer.fullName },
            resource: { id: a.resourceId },
            status: 'CONFIRMED',
            agreedPrice: '2500.00',
          },
          createdByMembershipId: viewerMembership,
        });
        expect((await submit().expect(201)).body).toEqual(first);
        const matches = await db
          .select({ id: customers.id })
          .from(customers)
          .where(
            and(
              eq(customers.tenantId, a.tenantId),
              eq(customers.phone, body.customer.newCustomer.phone),
            ),
          );
        expect(matches).toEqual([{ id: first.booking.customer.id }]);
        const created = await db
          .select({ id: bookings.id })
          .from(bookings)
          .where(
            and(
              eq(bookings.tenantId, a.tenantId),
              eq(bookings.customerId, first.booking.customer.id),
            ),
          );
        expect(created).toEqual([{ id: first.booking.id }]);
      } finally {
        const { role_id, permission_id } = grant.rows[0]!;
        await pool.query(
          'DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2 AND permission_id = $3',
          [a.tenantId, role_id, permission_id],
        );
      }
    });

    it('returns phone_already_registered for an existing phone in the tenant', async () => {
      const phone = '+12025550114';
      await db
        .update(customers)
        .set({ phone })
        .where(eq(customers.id, b.customerId));
      const response = await api()
        .post(`${base(b.tenantId)}/bookings`)
        .set(sessionB)
        .set('Origin', origin)
        .set('Idempotency-Key', randomUUID())
        .send({
          customer: { newCustomer: { fullName: 'Teléfono repetido', phone } },
          serviceId: b.serviceId,
          resourceId: b.resourceId,
          startAt: at('09:00').toISOString(),
        })
        .expect(409);
      expect(response.body).toMatchObject({
        code: 'conflict',
        reason: 'phone_already_registered',
      });
    });

    it('rolls back the new customer when the slot is taken and preserves the reason on retry', async () => {
      await seedBooking(
        { ...a, bookingId: randomUUID() },
        at('10:30'),
        at('11:00'),
      );
      const fullName = 'Cliente revertido';
      const body = {
        ...slot,
        customer: { newCustomer: { fullName } },
        startAt: at('10:30').toISOString(),
      };
      const key = randomUUID();
      const submit = () =>
        api()
          .post(path)
          .set(sessionA)
          .set('Origin', origin)
          .set('Idempotency-Key', key)
          .send(body);
      for (const attempt of [
        await submit().expect(409),
        await submit().expect(409),
      ]) {
        expect(attempt.body).toMatchObject({
          code: 'conflict',
          reason: 'slot_unavailable',
        });
      }
      const customer = await db
        .select({ id: customers.id })
        .from(customers)
        .where(
          and(
            eq(customers.tenantId, a.tenantId),
            eq(customers.fullName, fullName),
          ),
        );
      expect(customer).toEqual([]);
    });
  });

  it('rejects a revoked membership with an otherwise valid session', async () => {
    await db
      .update(tenantMemberships)
      .set({ status: 'DEACTIVATED', deactivatedAt: new Date() })
      .where(eq(tenantMemberships.id, viewerMembership));
    await api().get(detail(a)).set('Cookie', sessionB.Cookie).expect(404);
    await api()
      .post(cancel(a))
      .set(sessionB)
      .set('Origin', origin)
      .set('Idempotency-Key', randomUUID())
      .send(cancelBody)
      .expect(404);
    await api().get(detail(b)).set('Cookie', sessionB.Cookie).expect(200);
  });
});
