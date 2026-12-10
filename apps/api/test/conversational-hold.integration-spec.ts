import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  availabilityCalendars,
  availabilityRules,
  bookingEvents,
  bookingOperationResults,
  bookingPolicies,
  bookings,
  createDatabase,
  customers,
  resources,
  serviceResources,
  services,
  slotClaims,
  tenants,
} from '@agendoxa/database';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DrizzleBookingCreationRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-creation-repository.js';
import { DrizzleBookingOperationStore } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-operation-store.js';
import {
  BOOKING_CLAIM_PREPARER,
  type BookingClaimPreparer,
} from '../src/modules/bookings/contracts/booking-claim-preparer.js';
import {
  TENANT_RESOURCE_ASSIGNMENT,
  type TenantResourceAssignment,
} from '../src/modules/tenants/contracts/tenant-resource-assignment.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import {
  buildExclusiveQueueOptions,
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
} from '../src/platform/jobs/pg-boss-config.js';
import { PgBossSchedulerAdapter } from '../src/platform/jobs/pg-boss-scheduler.adapter.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import {
  CreateConversationalHold,
  type HoldAcquisitionSupport,
} from '../src/workflows/application/use-cases/create-conversational-hold.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_api_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);
const queue = 'booking.hold-expiry.v1';
const startAt = '2031-06-10T18:00:00.000Z';
const fingerprint = (text: string) =>
  createHash('sha256').update(text).digest('hex');

describe('conversational HOLD acquisition on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const { db } = observer;
  let created = false;
  let moduleRef: TestingModule | undefined;
  let boss: PgBoss | undefined;
  let scheduler: PgBossSchedulerAdapter;
  let runner: TransactionRunner;
  let preparer: BookingClaimPreparer;
  let bookingRepository: DrizzleBookingCreationRepository;
  let assignment: TenantResourceAssignment;
  const operations = new DrizzleBookingOperationStore();

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migration = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/migrate.ts'],
      {
        cwd: databasePackage,
        env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    expect(migration.status, migration.stderr).toBe(0);

    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    runner = moduleRef.get(TRANSACTION_RUNNER);
    preparer = moduleRef.get(BOOKING_CLAIM_PREPARER);
    bookingRepository = moduleRef.get(DrizzleBookingCreationRepository);
    assignment = moduleRef.get(TENANT_RESOURCE_ASSIGNMENT);

    await migrateJobsSchema(isolatedUrl.toString(), 'pgboss');
    const config = readPgBossRuntimeConfig({ PGBOSS_SCHEMA: 'pgboss' });
    boss = createRuntimePgBoss(isolatedUrl.toString(), config);
    await boss.start();
    await boss.createQueue(queue, buildExclusiveQueueOptions(queue, config));
    await boss.getQueue(queue);
    scheduler = new PgBossSchedulerAdapter(boss);
  }, 60_000);

  afterAll(async () => {
    try {
      await boss?.stop({ graceful: true, timeout: 5000 });
      await Promise.all([moduleRef?.close(), observer.close()]);
    } finally {
      vi.unstubAllEnvs();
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

  async function fixture() {
    const tenantId = randomUUID();
    const requesterId = randomUUID();
    const serviceId = randomUUID();
    const resourceId = randomUUID();
    const calendarId = randomUUID();
    await db.insert(tenants).values({
      id: tenantId,
      slug: tenantId,
      name: 'Test business',
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      resourceAssignmentMode: 'ROTATION',
    });
    await db
      .insert(customers)
      .values({ id: requesterId, tenantId, fullName: 'Customer' });
    await db.insert(services).values({
      id: serviceId,
      tenantId,
      name: 'Haircut',
      duration: 30,
      price: '7500.00',
    });
    await db.insert(resources).values({
      id: resourceId,
      tenantId,
      name: 'Chair',
      kind: 'PROFESSIONAL',
    });
    await db
      .insert(serviceResources)
      .values({ tenantId, serviceId, resourceId });
    await db
      .insert(availabilityCalendars)
      .values({ id: calendarId, tenantId, scope: 'TENANT' });
    await db.insert(availabilityRules).values({
      tenantId,
      calendarId,
      weekday: 2,
      startTime: '12:00',
      endTime: '17:00',
    });
    const confirmationId = randomUUID();
    const context = {
      customer: {
        tenantId,
        requesterId,
        connectionId: randomUUID(),
        conversationId: randomUUID(),
        sourceMessageIds: [randomUUID()],
        controlRevision: 'rev-1',
      },
      requestId: randomUUID(),
      scope: { kind: 'GENERAL' },
    } as const;
    const input = {
      slot: { serviceId, resource: { mode: 'ANY' }, startAt },
      attendeeName: 'Guest',
    } as const;
    const identity = {
      operationId: randomUUID(),
      inputFingerprint: fingerprint('original'),
    };
    const support: HoldAcquisitionSupport = {
      verifyAdmission: () =>
        Promise.resolve({
          kind: 'verified',
          scope: context.scope,
          confirmationId,
          restriction: 'NONE',
        }),
      readTerms: () =>
        Promise.resolve({
          serviceName: 'Haircut',
          resourceName: 'Chair',
          currency: 'ARS',
          collectionMode: 'ALL_PROFESSIONAL',
          cancellationPolicy: 'Configured cancellation policy',
          reschedulePolicy: 'Configured reschedule policy',
        }),
      bindConfirmation: () => Promise.resolve(),
    };
    const now = { value: new Date('2031-06-10T17:00:00Z') };
    const command = new CreateConversationalHold(
      runner,
      preparer,
      bookingRepository,
      operations,
      scheduler,
      support,
      { now: () => now.value },
    );
    return {
      command,
      context,
      input,
      identity,
      confirmationId,
      tenantId,
      requesterId,
      resourceId,
      now,
    };
  }

  async function effects(tenantId: string) {
    const [bookingRows, claims, events, results, [tenant], jobs] =
      await Promise.all([
        db.select().from(bookings).where(eq(bookings.tenantId, tenantId)),
        db.select().from(slotClaims).where(eq(slotClaims.tenantId, tenantId)),
        db
          .select()
          .from(bookingEvents)
          .where(eq(bookingEvents.tenantId, tenantId)),
        db
          .select()
          .from(bookingOperationResults)
          .where(eq(bookingOperationResults.tenantId, tenantId)),
        db
          .select({ cursor: tenants.resourceRotationCursor })
          .from(tenants)
          .where(eq(tenants.id, tenantId)),
        observer.pool.query<{
          data: { dueAt: string; targetId: string };
          start_after: Date;
        }>(
          "SELECT data, start_after FROM pgboss.job WHERE name = $1 AND data->>'tenantId' = $2",
          [queue, tenantId],
        ),
      ]);
    return {
      bookingRows,
      claims,
      events,
      results,
      cursor: tenant.cursor,
      jobs: jobs.rows,
    };
  }

  it('settles two concurrent calls with one persisted booking, rotation, result and job', async () => {
    const f = await fixture();
    const [first, second] = await Promise.all([
      f.command.createHold(f.context, f.input, f.identity),
      f.command.createHold(f.context, f.input, f.identity),
    ]);
    expect(first).toEqual(second);
    expect(first.kind).toBe('ok');
    if (first.kind !== 'ok') throw new Error('Expected a HOLD');
    const { booking, holdExpiresAt, confirmationId } = first.value;
    expect(holdExpiresAt).toBe('2031-06-10T17:10:00.000Z');
    expect(confirmationId).toBe(f.confirmationId);
    const persisted = await effects(f.tenantId);
    expect(persisted.bookingRows).toMatchObject([
      {
        id: booking.id,
        status: 'HOLD',
        origin: 'WHATSAPP',
        customerId: f.requesterId,
        agreedPrice: '7500.00',
        holdExpiresAt: new Date(holdExpiresAt),
        holdReleaseDueAt: new Date('2031-06-10T17:10:15.000Z'),
      },
    ]);
    expect(persisted.claims).toMatchObject([
      { bookingId: booking.id, status: 'ACTIVE', resourceId: f.resourceId },
    ]);
    expect(persisted.events).toMatchObject([
      {
        bookingId: booking.id,
        eventType: 'CREATED',
        toStatus: 'HOLD',
        actorKind: 'CUSTOMER',
      },
    ]);
    expect(persisted.results).toMatchObject([
      { operationId: f.identity.operationId, state: 'RECORDED', result: first },
    ]);
    expect(persisted.cursor).toBe(f.resourceId);
    expect(persisted.jobs).toMatchObject([
      {
        data: { targetId: booking.id, dueAt: '2031-06-10T17:10:15.000Z' },
        start_after: new Date('2031-06-10T17:10:15.000Z'),
      },
    ]);
  });

  it('refuses a competing fingerprint for the same operation identity', async () => {
    const f = await fixture();
    expect(
      (await f.command.createHold(f.context, f.input, f.identity)).kind,
    ).toBe('ok');
    await expect(
      f.command.createHold(f.context, f.input, {
        ...f.identity,
        inputFingerprint: fingerprint('different'),
      }),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: { code: 'conflict', reason: 'operation_id_conflict' },
    });
    expect((await effects(f.tenantId)).bookingRows).toHaveLength(1);
  });

  it('removes expired payloads and retains only the scoped replay marker', async () => {
    const f = await fixture();
    expect(
      (await f.command.createHold(f.context, f.input, f.identity)).kind,
    ).toBe('ok');
    f.now.value = new Date('2031-07-10T17:00:00Z');
    await expect(
      f.command.createHold(f.context, f.input, f.identity),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: { code: 'conflict', reason: 'reconciliation_required' },
    });
    const persisted = await effects(f.tenantId);
    expect(persisted.results).toMatchObject([
      {
        operationId: f.identity.operationId,
        state: 'EXPIRED',
        result: null,
        inputFingerprint: null,
        expiresAt: null,
      },
    ]);
    expect(persisted.bookingRows).toHaveLength(1);
    expect(persisted.jobs).toHaveLength(1);
  });

  it('compacts only due results for the guarded tenant in bounded batches', async () => {
    const first = await fixture();
    const second = await fixture();
    await first.command.createHold(first.context, first.input, first.identity);
    await second.command.createHold(
      second.context,
      second.input,
      second.identity,
    );
    const due = new Date('2031-07-10T17:00:00Z');

    await expect(
      runner.runInTenant(first.tenantId, (scope) =>
        operations.expireResults(
          scope,
          first.tenantId,
          new Date(due.getTime() - 1),
          1,
        ),
      ),
    ).resolves.toBe(0);
    await expect(
      runner.runInTenant(first.tenantId, (scope) =>
        operations.expireResults(scope, first.tenantId, due, 1),
      ),
    ).resolves.toBe(1);
    expect((await effects(first.tenantId)).results).toMatchObject([
      { state: 'EXPIRED', result: null, inputFingerprint: null },
    ]);
    expect((await effects(second.tenantId)).results).toMatchObject([
      { state: 'RECORDED', result: { kind: 'ok' } },
    ]);
  });

  it('allows only one of two distinct operations competing for a slot', async () => {
    const f = await fixture();
    const outcomes = await Promise.all([
      f.command.createHold(f.context, f.input, f.identity),
      f.command.createHold(f.context, f.input, {
        ...f.identity,
        operationId: randomUUID(),
      }),
    ]);
    expect(outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'ok' }),
        expect.objectContaining({
          kind: 'refused',
          error: expect.objectContaining({ reason: 'slot_unavailable' }),
        }),
      ]),
    );
    const persisted = await effects(f.tenantId);
    expect(persisted.claims).toHaveLength(1);
    expect(persisted.jobs).toHaveLength(1);
  });

  it('records the typed deposit refusal without acquiring or scheduling a HOLD', async () => {
    const f = await fixture();
    await db.insert(bookingPolicies).values({
      tenantId: f.tenantId,
      scope: 'TENANT',
      depositMode: 'FIXED',
      depositValue: '500.00',
    });
    await expect(
      f.command.createHold(f.context, f.input, f.identity),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: { code: 'rule_violation', reason: 'deposit_required' },
    });
    const persisted = await effects(f.tenantId);
    expect(persisted.results).toMatchObject([
      { state: 'RECORDED', result: { kind: 'refused' } },
    ]);
    expect(persisted.claims).toEqual([]);
    expect(persisted.jobs).toEqual([]);
  });

  it.each(['claim', 'cursor', 'enqueue', 'result'] as const)(
    'rolls back all effects after the %s write and allows retry',
    async (step) => {
      const f = await fixture();
      const fail = new Error(`Forced failure after ${step}`);
      const claim =
        bookingRepository.insertBookingClaim.bind(bookingRepository);
      const cursor = assignment.advanceRotation.bind(assignment);
      const enqueue = scheduler.enqueue.bind(scheduler);
      const record = operations.record.bind(operations);
      const spy = {
        claim: () =>
          vi
            .spyOn(bookingRepository, 'insertBookingClaim')
            .mockImplementationOnce(async (...args) => {
              await claim(...args);
              throw fail;
            }),
        cursor: () =>
          vi
            .spyOn(assignment, 'advanceRotation')
            .mockImplementationOnce(async (...args) => {
              await cursor(...args);
              throw fail;
            }),
        enqueue: () =>
          vi
            .spyOn(scheduler, 'enqueue')
            .mockImplementationOnce(async (...args) => {
              await enqueue(...args);
              throw fail;
            }),
        result: () =>
          vi
            .spyOn(operations, 'record')
            .mockImplementationOnce(async (...args) => {
              await record(...args);
              throw fail;
            }),
      }[step]();
      try {
        await expect(
          f.command.createHold(f.context, f.input, f.identity),
        ).rejects.toBe(fail);
      } finally {
        spy.mockRestore();
      }
      expect(await effects(f.tenantId)).toEqual({
        bookingRows: [],
        claims: [],
        events: [],
        results: [],
        cursor: null,
        jobs: [],
      });
      expect(
        (await f.command.createHold(f.context, f.input, f.identity)).kind,
      ).toBe('ok');
    },
  );
});
