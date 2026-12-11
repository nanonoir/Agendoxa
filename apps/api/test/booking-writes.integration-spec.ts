import type { RemainderWalkInRequest } from '@agendoxa/shared';
import type { TransactionScope } from '../src/platform/transactions/transaction-runner.js';
import { DrizzlePrivateRemainder } from '../src/modules/bookings/adapters/out/persistence/drizzle-private-remainder.js';
import { DrizzleCrmBookingCustomers } from '../src/modules/customers/adapters/out/persistence/drizzle-crm-booking-customers.js';
import type { BookingCustomerRestriction } from '../src/modules/customers/contracts/crm-booking-customers.js';
import { CreateRemainderWalkIn } from '../src/workflows/application/use-cases/create-remainder-walk-in.js';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  availabilityCalendars,
  availabilityExceptions,
  availabilityRules,
  bookingEvents,
  bookingPolicies,
  bookings,
  createDatabase,
  customers,
  resources,
  roles,
  serviceResources,
  services,
  slotClaims,
  tenantMemberships,
  tenants,
  users,
  type DatabaseConnection,
} from '@agendoxa/database';
import { bookingListQuerySchema, type BookingStatus } from '@agendoxa/shared';
import { Test, type TestingModule } from '@nestjs/testing';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DrizzleBookingRescheduleRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-reschedule-repository.js';
import type {
  BookingReschedule,
  RescheduleBookingDetail,
} from '../src/modules/bookings/contracts/booking-reschedule.js';
import {
  RescheduleBooking,
  type ConversationalReschedule,
} from '../src/workflows/application/use-cases/reschedule-booking.js';
import type { BookingChangeOperationStore } from '../src/workflows/application/use-cases/recorded-booking-change.js';
import type { BookingChangeOperationContext } from '../src/workflows/contracts/conversational-booking-changes.js';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  BOOKING_CLAIM_PREPARER,
  type BookingClaimPreparer,
} from '../src/modules/bookings/contracts/booking-claim-preparer.js';
import type { ListOwnBookingsOutput } from '../src/modules/agent/tools/contracts.js';
import { projectOwnBookings } from '../src/modules/agent/tools/projections.js';
import { DrizzleBookingCancellationRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-cancellation-repository.js';
import { BookingOutcomes } from '../src/modules/bookings/application/use-cases/booking-outcomes.js';
import { DrizzleBookingOutcomeRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-outcome-repository.js';
import { DrizzleBookingCreationRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-creation-repository.js';
import {
  CRM_BOOKING_OCCUPANCY,
  type CrmBookingOccupancy,
} from '../src/modules/bookings/contracts/crm-booking-occupancy.js';
import { DrizzleTenantAuditTrail } from '../src/platform/audit/drizzle-audit-trail.js';
import {
  BOOKING_NO_SHOW_COUNTS,
  BOOKING_READS,
  type BookingNoShowCounts,
  InvalidBookingCursorError,
  type BookingReads,
} from '../src/modules/bookings/contracts/booking-reads.js';
import {
  OWN_BOOKINGS_READER,
  type OwnBookingsReader,
} from '../src/modules/bookings/contracts/own-bookings.js';
import {
  CUSTOMER_BOOKING_PROFILE_READER,
  type CustomerBookingProfileReader,
} from '../src/modules/bookings/contracts/customer-booking-profile.js';
import {
  CUSTOMER_PROFILE_READER,
  type CustomerProfileReader,
} from '../src/modules/customers/contracts/customer-profile-reader.js';
import { DrizzleCatalogAdminRepository } from '../src/modules/catalog/adapters/out/persistence/drizzle-catalog-admin-repository.js';
import {
  CatalogAdminService,
  CatalogItemNotFoundError,
} from '../src/modules/catalog/application/use-cases/catalog-admin.service.js';
import {
  BOOKED_PAIR_POLICY_READER,
  type BookedPairPolicyReader,
  EFFECTIVE_BOOKING_POLICY_READER,
  type EffectiveBookingPolicyReader,
} from '../src/modules/catalog/contracts/effective-booking-policy-reader.js';
import { tenantTransactionOf } from '../src/platform/transactions/drizzle-transaction-runner.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import {
  CancelBooking,
  type ConversationalCancellation,
} from '../src/workflows/application/use-cases/cancel-booking.js';
import {
  CreatePreparedCrmBooking,
  type CrmBookingPreparation,
} from '../src/workflows/application/use-cases/create-prepared-crm-booking.js';
import {
  FakePermissionChecker,
  memberContext,
} from './doubles/tenant-context.double.js';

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

describe('prepared CRM booking writes on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const { db } = observer;
  let created = false;
  let moduleRef: TestingModule | undefined;
  let runner: TransactionRunner;
  let occupancy: CrmBookingOccupancy;
  let claims: BookingClaimPreparer;
  let policyReader: EffectiveBookingPolicyReader;
  let bookedPairPolicy: BookedPairPolicyReader;
  let catalogRepository: DrizzleCatalogAdminRepository;
  let bookingRepository: DrizzleBookingCreationRepository;
  const permissions = new FakePermissionChecker([
    'bookings.create',
    'catalog.manage',
    'schedule.view',
  ]);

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
    runner = moduleRef.get<TransactionRunner>(TRANSACTION_RUNNER);
    occupancy = moduleRef.get<CrmBookingOccupancy>(CRM_BOOKING_OCCUPANCY);
    claims = moduleRef.get<BookingClaimPreparer>(BOOKING_CLAIM_PREPARER);
    policyReader = moduleRef.get<EffectiveBookingPolicyReader>(
      EFFECTIVE_BOOKING_POLICY_READER,
    );
    bookedPairPolicy = moduleRef.get<BookedPairPolicyReader>(
      BOOKED_PAIR_POLICY_READER,
    );
    catalogRepository = new DrizzleCatalogAdminRepository(
      moduleRef.get<DatabaseConnection>(DATABASE_CONNECTION),
    );
    bookingRepository = moduleRef.get(DrizzleBookingCreationRepository);
  }, 60_000);

  afterAll(async () => {
    try {
      await Promise.all([moduleRef?.close(), observer.close()]);
    } finally {
      vi.unstubAllEnvs();
      try {
        if (created) {
          // Let the closed pools finish disconnecting before dropping the database.
          for (let attempt = 0; attempt < 100; attempt++) {
            const { rows } = await admin.pool.query<{ connected: boolean }>(
              'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = $1) AS connected',
              [databaseName],
            );
            if (!rows[0]?.connected) break;
            await delay(20);
          }
          await admin.pool.query(
            `DROP DATABASE "${databaseName}" WITH (FORCE)`,
          );
        }
      } finally {
        await admin.close();
      }
    }
  });

  async function fixture({ linked = true, closingTime = '17:00' } = {}) {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const membershipId = randomUUID();
    const roleId = randomUUID();
    const customerId = randomUUID();
    const serviceId = randomUUID();
    const resourceId = randomUUID();
    const calendarId = randomUUID();
    await db.insert(tenants).values({
      id: tenantId,
      slug: tenantId,
      name: 'Test business',
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
    });
    await db.insert(roles).values({ id: roleId, tenantId, name: 'Operator' });
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      fullName: 'Operator',
    });
    await db.insert(tenantMemberships).values({
      id: membershipId,
      tenantId,
      userId,
      roleId,
    });
    await db
      .insert(customers)
      .values({ id: customerId, tenantId, fullName: 'Customer' });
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
    await db.insert(availabilityCalendars).values({
      id: calendarId,
      tenantId,
      scope: 'TENANT',
    });
    await db.insert(availabilityRules).values({
      tenantId,
      calendarId,
      weekday: 2, // Tuesday in Buenos Aires.
      startTime: '12:00',
      endTime: closingTime,
    });
    const link = { tenantId, serviceId, resourceId };
    if (linked) await db.insert(serviceResources).values(link);
    const context = memberContext({ tenantId, userId, membershipId });
    const booking: CrmBookingPreparation['booking'] & {
      resourceId: string;
      endAt: Date;
    } = {
      customerId,
      serviceId,
      resourceId,
      startAt: new Date('2031-06-10T18:00:00Z'),
      endAt: new Date('2031-06-10T18:30:00Z'),
      agreedPrice: '7500.00',
      collectionModeSnapshot: 'ALL_PROFESSIONAL',
    };
    return { context, booking, link, calendarId };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  function startingAt(data: Fixture, startAt: string): Fixture {
    const start = new Date(startAt);
    return {
      ...data,
      booking: {
        ...data.booking,
        startAt: start,
        endAt: new Date(start.getTime() + 30 * 60_000),
      },
    };
  }

  const addException = (
    { context, calendarId }: Fixture,
    kind: 'BLOCK' | 'OPENING',
    startAt: Date,
    endAt: Date,
  ) =>
    db.insert(availabilityExceptions).values({
      tenantId: context.tenantId,
      calendarId,
      kind,
      startAt,
      endAt,
      createdByMembershipId: context.actor.membershipId,
    });

  const create = (
    { context, booking }: Fixture,
    transactions = runner,
    resourceId: string | null = booking.resourceId,
  ) => {
    const { endAt: _endAt, ...request } = booking;
    return new CreatePreparedCrmBooking(
      permissions,
      transactions,
      occupancy,
      claims,
    ).execute(context, async () => ({
      booking: { ...request, resourceId },
      customerRestriction: 'NONE',
    }));
  };

  const catalogAdmin = (transactions = runner) =>
    new CatalogAdminService(
      catalogRepository,
      permissions,
      transactions,
      new DrizzleTenantAuditTrail(),
    );

  async function bookingState({ context: { tenantId } }: Fixture) {
    const [records, claims, events] = await Promise.all([
      db.select().from(bookings).where(eq(bookings.tenantId, tenantId)),
      db.select().from(slotClaims).where(eq(slotClaims.tenantId, tenantId)),
      db
        .select()
        .from(bookingEvents)
        .where(eq(bookingEvents.tenantId, tenantId)),
    ]);
    return { records, claims, events };
  }

  const links = ({ context: { tenantId } }: Fixture) =>
    db
      .select()
      .from(serviceResources)
      .where(eq(serviceResources.tenantId, tenantId));

  async function waitForBlockedWriter() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await observer.pool.query<{ waiting: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock') AS waiting",
      );
      if (rows[0]?.waiting) return;
      await delay(20);
    }
    throw new Error('The competing writer did not wait for the tenant guard');
  }

  async function compete<First, Second>(
    firstWrite: (transaction: TransactionRunner) => Promise<First>,
    secondWrite: () => Promise<Second>,
  ) {
    let signalReady!: () => void;
    let allowCommit!: () => void;
    const wrote = new Promise<void>((resolve) => (signalReady = resolve));
    const hold = new Promise<void>((resolve) => (allowCommit = resolve));
    const gatedRunner: TransactionRunner = {
      runInTenant(tenantId, work) {
        return runner.runInTenant(tenantId, async (scope) => {
          const result = await work(scope);
          signalReady();
          await hold;
          return result;
        });
      },
    };
    const first = firstWrite(gatedRunner);
    const second = Promise.race([wrote, first]).then(secondWrite);
    const settled = Promise.allSettled([first, second] as const);
    try {
      await Promise.race([
        waitForBlockedWriter(),
        settled.then(() => {
          throw new Error('A writer finished before the expected lock wait');
        }),
      ]);
    } finally {
      allowCommit();
      await settled;
    }
    return settled;
  }

  it('assigns a compatible resource when CRM sends a null resourceId', async () => {
    const data = await fixture();
    const id = await create(data, runner, null);
    expect((await bookingState(data)).claims).toEqual([
      expect.objectContaining({
        bookingId: id,
        resourceId: data.link.resourceId,
      }),
    ]);
  });

  async function withResources(
    mode: 'PREFERENCE_ORDER' | 'ROTATION',
    preferences: readonly (number | null)[],
  ) {
    const data = await fixture();
    const { tenantId, serviceId, resourceId } = data.link;
    const ids = [
      resourceId,
      ...preferences.slice(1).map(() => randomUUID()),
    ].sort();
    for (const [index, id] of ids.entries()) {
      const preferenceOrder = preferences[index];
      if (id === resourceId) {
        await db
          .update(resources)
          .set({ preferenceOrder })
          .where(eq(resources.id, id));
      } else {
        await db.insert(resources).values({
          id,
          tenantId,
          name: `Chair ${index}`,
          kind: 'PROFESSIONAL',
          preferenceOrder,
        });
        await db
          .insert(serviceResources)
          .values({ tenantId, serviceId, resourceId: id });
      }
    }
    await db
      .update(tenants)
      .set({ resourceAssignmentMode: mode })
      .where(eq(tenants.id, tenantId));
    return { data, ids };
  }

  async function cursor({ context: { tenantId } }: Fixture) {
    const [tenant] = await db
      .select({ cursor: tenants.resourceRotationCursor })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    return tenant.cursor;
  }

  async function claimedResource(data: Fixture, bookingId: string) {
    return (await bookingState(data)).claims.find(
      (claim) => claim.bookingId === bookingId,
    )?.resourceId;
  }

  describe('guarded resource assignment', () => {
    it('keeps an explicit resource and leaves the rotation cursor in place', async () => {
      const {
        data,
        ids: [first, second],
      } = await withResources('ROTATION', [0, 1]);
      await db
        .update(tenants)
        .set({ resourceRotationCursor: second })
        .where(eq(tenants.id, data.context.tenantId));
      const id = await create(
        startingAt(data, '2031-06-10T18:07:00Z'),
        runner,
        first,
      );
      expect(await claimedResource(data, id)).toBe(first);
      expect(await cursor(data)).toBe(second);
    });

    it('orders by preference and UUID, with null last, skipping busy resources', async () => {
      const {
        data,
        ids: [unranked, tiedFirst, tiedSecond, ranked],
      } = await withResources('PREFERENCE_ORDER', [null, 1, 1, 2]);
      await db
        .update(tenants)
        .set({ resourceRotationCursor: ranked })
        .where(eq(tenants.id, data.context.tenantId));
      for (const expected of [tiedFirst, tiedSecond, ranked, unranked]) {
        const id = await create(data, runner, null);
        expect(await claimedResource(data, id)).toBe(expected);
      }
      expect(await cursor(data)).toBe(ranked);
    });

    it('starts without a cursor, traverses a UUID ring and wraps independently of preference', async () => {
      const {
        data,
        ids: [first, second, third],
      } = await withResources('ROTATION', [null, 5, 0]);
      expect(await cursor(data)).toBeNull();
      for (const [index, resource] of [first, second, third, first].entries()) {
        const startAt = new Date(
          data.booking.startAt.getTime() + index * 30 * 60_000,
        ).toISOString();
        const id = await create(startingAt(data, startAt), runner, null);
        expect(await claimedResource(data, id)).toBe(resource);
        expect(await cursor(data)).toBe(resource);
      }
    });

    it('starts at the first active UUID when the stored cursor is inactive', async () => {
      const {
        data,
        ids: [first, inactive, last],
      } = await withResources('ROTATION', [2, null, 0]);
      await db
        .update(tenants)
        .set({ resourceRotationCursor: inactive })
        .where(eq(tenants.id, data.context.tenantId));
      await db
        .update(resources)
        .set({ isActive: false })
        .where(eq(resources.id, inactive));
      const id = await create(data, runner, null);
      expect(await claimedResource(data, id)).toBe(first);
      expect(await cursor(data)).toBe(first);
      expect(first).not.toBe(last);
    });

    it('scopes the ring and lets a WhatsApp workflow acquire its own HOLD claim', async () => {
      const {
        data,
        ids: [outsideScope, first, last],
      } = await withResources('ROTATION', [0, null, 0]);
      const { tenantId, serviceId, customerId, startAt } = {
        ...data.booking,
        tenantId: data.context.tenantId,
      };
      await db
        .update(tenants)
        .set({ resourceRotationCursor: outsideScope })
        .where(eq(tenants.id, tenantId));
      const authority = {
        kind: 'whatsapp',
        tenantId,
        connectionId: randomUUID(),
        requesterId: customerId,
        scope: { kind: 'RESTRICTED', resourceIds: [last, first] },
      } as const;
      const request = {
        serviceId,
        startAt,
        resource: { mode: 'ANY' },
      } as const;
      await expect(
        runner.runInTenant(tenantId, (scope) =>
          claims.prepare(scope, authority, customerId, {
            ...request,
            resource: { mode: 'SPECIFIC', resourceId: outsideScope },
          }),
        ),
      ).resolves.toEqual({ kind: 'refused', reason: 'not_found' });
      expect(await cursor(data)).toBe(outsideScope);

      const bookingId = await runner.runInTenant(tenantId, async (scope) => {
        const claim = await claims.prepare(
          scope,
          authority,
          customerId,
          request,
          { requireNoDeposit: true },
        );
        expect(claim).toMatchObject({
          kind: 'prepared',
          resourceId: first,
          terms: { basePrice: '7500.00' },
        });
        if (claim.kind !== 'prepared')
          throw new Error('Expected an available resource');
        expect(await cursor(data)).toBe(outsideScope);
        const id = randomUUID();
        await tenantTransactionOf(scope, tenantId)
          .insert(bookings)
          .values({
            id,
            tenantId,
            serviceId,
            customerId,
            origin: 'WHATSAPP',
            status: 'HOLD',
            agreedPrice: claim.terms.basePrice,
            noticeSnapshot: claim.terms.noticeSnapshot,
            holdExpiresAt: new Date(startAt.getTime() - 60_000),
            collectionModeSnapshot: 'ALL_PROFESSIONAL',
          });
        await claim.acquire(scope, id);
        return id;
      });
      expect(await claimedResource(data, bookingId)).toBe(first);
      expect(await cursor(data)).toBe(first);
    });

    it.each(['service', 'requester'] as const)(
      'refuses to use a claim prepared for another %s',
      async (mismatch) => {
        const { data } = await withResources('ROTATION', [0]);
        const { tenantId, serviceId } = data.link;
        const otherCustomer = randomUUID();
        const otherService = randomUUID();
        await db
          .insert(customers)
          .values({ id: otherCustomer, tenantId, fullName: 'Other requester' });
        await db.insert(services).values({
          id: otherService,
          tenantId,
          name: 'Other service',
          duration: 30,
          price: '0.00',
        });
        await expect(
          runner.runInTenant(tenantId, async (scope) => {
            const claim = await claims.prepare(
              scope,
              { kind: 'crm', context: data.context },
              data.booking.customerId,
              {
                serviceId,
                startAt: data.booking.startAt,
                resource: { mode: 'ANY' },
              },
            );
            if (claim.kind !== 'prepared')
              throw new Error(`Unexpected refusal: ${claim.reason}`);
            const bookingId = randomUUID();
            await tenantTransactionOf(scope, tenantId)
              .insert(bookings)
              .values({
                id: bookingId,
                tenantId,
                serviceId: mismatch === 'service' ? otherService : serviceId,
                customerId:
                  mismatch === 'requester'
                    ? otherCustomer
                    : data.booking.customerId,
                origin: 'CRM',
                status: 'CONFIRMED',
                createdByMembershipId: data.context.actor.membershipId,
                agreedPrice: claim.terms.basePrice,
                noticeSnapshot: claim.terms.noticeSnapshot,
                collectionModeSnapshot: 'ALL_PROFESSIONAL',
              });
            await claim.acquire(scope, bookingId);
          }),
        ).rejects.toMatchObject({ reason: 'not_found' });
        expect(await bookingState(data)).toEqual({
          records: [],
          claims: [],
          events: [],
        });
        expect(await cursor(data)).toBeNull();
      },
    );

    it.each([1, 2])(
      'serializes two automatic attempts for the same slot with %i candidate(s)',
      async (count) => {
        const { data, ids } = await withResources(
          'ROTATION',
          Array<number>(count).fill(0),
        );
        const [first, second] = await compete(
          (transactions) => create(data, transactions, null),
          () => create(data, runner, null),
        );
        expect(first.status).toBe('fulfilled');
        if (count === 1)
          expect(second).toMatchObject({
            status: 'rejected',
            reason: { reason: 'slot_unavailable' },
          });
        else expect(second.status).toBe('fulfilled');
        const state = await bookingState(data);
        expect(
          state.claims.map(({ resourceId }) => resourceId).toSorted(),
        ).toEqual(ids);
        expect(state.records).toHaveLength(count);
        expect(state.events).toHaveLength(count);
        expect(await cursor(data)).toBe(ids.at(-1));
      },
    );

    it('rolls back a cursor write together with the booking, claim and event', async () => {
      const {
        data,
        ids: [first, previous],
      } = await withResources('ROTATION', [0, 1]);
      const { tenantId } = data.context;
      await db
        .update(tenants)
        .set({ resourceRotationCursor: previous })
        .where(eq(tenants.id, tenantId));
      const failure = new Error('forced failure after cursor update');
      const writeEvent =
        bookingRepository.appendBookingCreated.bind(bookingRepository);
      const append = vi.spyOn(bookingRepository, 'appendBookingCreated');
      append.mockImplementationOnce(async (scope, event) => {
        await writeEvent(scope, event);
        const [row] = await tenantTransactionOf(scope, tenantId)
          .select({ cursor: tenants.resourceRotationCursor })
          .from(tenants)
          .where(eq(tenants.id, tenantId));
        expect(row.cursor).toBe(first);
        throw failure;
      });
      try {
        await expect(create(data, runner, null)).rejects.toBe(failure);
      } finally {
        append.mockRestore();
      }
      expect(await cursor(data)).toBe(previous);
      expect(await bookingState(data)).toEqual({
        records: [],
        claims: [],
        events: [],
      });
    });

    it.each(['schedule', 'policy', 'mode'] as const)(
      'uses the concurrent %s change when it holds the guard first',
      async (change) => {
        const {
          data,
          ids: [, preferred],
        } = await withResources('ROTATION', [5, 0]);
        const { tenantId } = data.context;
        if (change === 'mode') {
          await db
            .update(tenants)
            .set({ resourceRotationCursor: preferred })
            .where(eq(tenants.id, tenantId));
        }
        const [edit, booked] = await compete(
          (transactions) =>
            transactions.runInTenant(tenantId, async (scope) => {
              const tx = tenantTransactionOf(scope, tenantId);
              if (change === 'schedule') {
                await tx
                  .update(availabilityRules)
                  .set({ endTime: '14:30' })
                  .where(eq(availabilityRules.calendarId, data.calendarId));
              } else if (change === 'policy') {
                await tx.insert(bookingPolicies).values({
                  tenantId,
                  scope: 'TENANT',
                  depositMode: 'FIXED',
                  depositValue: '10.00',
                });
              } else {
                await tx
                  .update(tenants)
                  .set({ resourceAssignmentMode: 'PREFERENCE_ORDER' })
                  .where(eq(tenants.id, tenantId));
              }
            }),
          () => create(data, runner, null),
        );
        expect(edit.status).toBe('fulfilled');
        if (change === 'mode') {
          expect(booked.status).toBe('fulfilled');
          if (booked.status === 'fulfilled')
            expect(await claimedResource(data, booked.value)).toBe(preferred);
        } else {
          expect(booked).toMatchObject({
            status: 'rejected',
            reason: {
              reason:
                change === 'policy' ? 'deposit_required' : 'slot_unavailable',
            },
          });
          expect(await bookingState(data)).toEqual({
            records: [],
            claims: [],
            events: [],
          });
        }
        expect(await cursor(data)).toBe(change === 'mode' ? preferred : null);
      },
    );
  });

  it('books inherited hours and persists the booking, claim and event together', async () => {
    const data = await fixture();
    const id = await create(data);
    expect(await bookingState(data)).toEqual({
      records: [
        expect.objectContaining({
          id,
          tenantId: data.context.tenantId,
          customerId: data.booking.customerId,
          serviceId: data.booking.serviceId,
          agreedPrice: '7500.00',
          noticeSnapshot: 600,
          depositRefundPolicySnapshot: null,
          collectionModeSnapshot: 'ALL_PROFESSIONAL',
          requiredDeposit: null,
          status: 'CONFIRMED',
          origin: 'CRM',
          createdByMembershipId: data.context.actor.membershipId,
        }),
      ],
      claims: [
        expect.objectContaining({
          bookingId: id,
          kind: 'BOOKING',
          status: 'ACTIVE',
          resourceId: data.booking.resourceId,
          startAt: data.booking.startAt,
          endAt: data.booking.endAt,
        }),
      ],
      events: [
        expect.objectContaining({
          bookingId: id,
          eventType: 'CREATED',
          fromStatus: null,
          toStatus: 'CONFIRMED',
          actorKind: 'MEMBER',
          actorMembershipId: data.context.actor.membershipId,
        }),
      ],
    });
  });

  it('rejects a slot starting at the end of inherited hours', async () => {
    const data = startingAt(await fixture(), '2031-06-10T20:00:00Z');
    await expect(create(data)).rejects.toMatchObject({
      reason: 'outside_open_hours',
    });
    expect(await bookingState(data)).toEqual({
      records: [],
      claims: [],
      events: [],
    });
  });

  it('books hours supplied by an extraordinary tenant opening', async () => {
    const data = startingAt(await fixture(), '2031-06-10T21:00:00Z');
    await addException(
      data,
      'OPENING',
      data.booking.startAt,
      data.booking.endAt,
    );

    const id = await create(data);
    expect((await bookingState(data)).claims).toEqual([
      expect.objectContaining({
        bookingId: id,
        startAt: data.booking.startAt,
        endAt: data.booking.endAt,
      }),
    ]);
  });

  it('rejects a booking that crosses a tenant block inside regular hours', async () => {
    const data = await fixture();
    await addException(
      data,
      'BLOCK',
      new Date('2031-06-10T18:10:00Z'),
      new Date('2031-06-10T18:20:00Z'),
    );
    await expect(create(data)).rejects.toMatchObject({
      reason: 'outside_open_hours',
    });
    expect(await bookingState(data)).toEqual({
      records: [],
      claims: [],
      events: [],
    });
  });

  it('rejects a booking on a resource with an empty custom calendar', async () => {
    const data = await fixture();
    await db.insert(availabilityCalendars).values({
      tenantId: data.context.tenantId,
      resourceId: data.booking.resourceId,
      scope: 'RESOURCE',
    });
    await expect(create(data)).rejects.toMatchObject({
      reason: 'outside_open_hours',
    });
    expect(await bookingState(data)).toEqual({
      records: [],
      claims: [],
      events: [],
    });
  });

  describe('booking creation vs a schedule change', () => {
    const moveClosingEarlier = (
      data: Fixture,
      transactions: TransactionRunner,
    ) =>
      transactions.runInTenant(data.context.tenantId, async (scope) => {
        await tenantTransactionOf(scope, data.context.tenantId)
          .update(availabilityRules)
          .set({ endTime: '14:00' })
          .where(
            and(
              eq(availabilityRules.tenantId, data.context.tenantId),
              eq(availabilityRules.calendarId, data.calendarId),
            ),
          );
      });
    const changedClosingTime = async ({ calendarId }: Fixture) => {
      const [rule] = await db
        .select({ endTime: availabilityRules.endTime })
        .from(availabilityRules)
        .where(eq(availabilityRules.calendarId, calendarId));
      return rule?.endTime;
    };

    it('reads the changed schedule when the schedule transaction holds the guard first', async () => {
      const data = await fixture();
      const [updated, reserved] = await compete(
        (tx) => moveClosingEarlier(data, tx),
        () => create(data),
      );
      expect(updated.status).toBe('fulfilled');
      expect(reserved).toMatchObject({
        status: 'rejected',
        reason: { reason: 'outside_open_hours' },
      });
      expect(await changedClosingTime(data)).toBe('14:00:00');
      expect(await bookingState(data)).toEqual({
        records: [],
        claims: [],
        events: [],
      });
    });

    it('preserves the confirmed booking when it holds the guard first', async () => {
      const data = await fixture();
      const [reserved, updated] = await compete(
        (tx) => create(data, tx),
        () => moveClosingEarlier(data, runner),
      );
      expect(updated.status).toBe('fulfilled');
      if (reserved.status === 'rejected') throw reserved.reason;
      const bookingId = reserved.value;
      expect(await changedClosingTime(data)).toBe('14:00:00');
      expect(await bookingState(data)).toEqual({
        records: [
          expect.objectContaining({ id: bookingId, status: 'CONFIRMED' }),
        ],
        claims: [expect.objectContaining({ bookingId, status: 'ACTIVE' })],
        events: [expect.objectContaining({ bookingId, eventType: 'CREATED' })],
      });
    });
  });

  it('leaves no rows when an active service and resource are unlinked', async () => {
    const data = await fixture({ linked: false });
    await expect(create(data)).rejects.toMatchObject({
      reason: 'incompatible_resource',
    });
    expect(await bookingState(data)).toEqual({
      records: [],
      claims: [],
      events: [],
    });
  });

  it('leaves the other tenant association intact when given its IDs', async () => {
    const data = await fixture();
    const foreign = await fixture();
    const foreignSelection = {
      ...data,
      booking: {
        ...data.booking,
        serviceId: foreign.booking.serviceId,
        resourceId: foreign.booking.resourceId,
      },
    };
    await expect(create(foreignSelection)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(
      catalogAdmin().unlinkServiceResource(
        data.context,
        foreign.link.serviceId,
        foreign.link.resourceId,
      ),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);
    expect(await bookingState(data)).toEqual({
      records: [],
      claims: [],
      events: [],
    });
    expect(await links(foreign)).toEqual([
      expect.objectContaining(foreign.link),
    ]);
  });

  it.each([
    ['FIXED', '1500.00'],
    ['PERCENTAGE', '15.00'],
  ] as const)(
    'keeps the slot free when a stored %s deposit is required',
    async (depositMode, depositValue) => {
      const data = await fixture();
      await db.insert(bookingPolicies).values({
        tenantId: data.context.tenantId,
        scope: 'SERVICE',
        serviceId: data.booking.serviceId,
        depositMode,
        depositValue,
      });
      await expect(create(data)).rejects.toMatchObject({
        reason: 'deposit_required',
      });
      expect(await bookingState(data)).toEqual({
        records: [],
        claims: [],
        events: [],
      });
    },
  );

  it('snapshots the resource notice and service refund when the resource disables an inherited deposit', async () => {
    const data = await fixture();
    const { tenantId, serviceId, resourceId } = data.link;
    await db.insert(bookingPolicies).values([
      {
        tenantId,
        scope: 'TENANT',
        notice: 120,
        depositMode: 'FIXED',
        depositValue: '1500.00',
      },
      {
        tenantId,
        scope: 'SERVICE',
        serviceId,
        notice: 90,
        depositRefundPolicy: 'REFUND_POSSIBLE',
      },
      {
        tenantId,
        scope: 'RESOURCE',
        resourceId,
        notice: 0,
        depositMode: 'DISABLED',
      },
    ]);

    const id = await create(data);
    expect((await bookingState(data)).records).toEqual([
      expect.objectContaining({
        id,
        noticeSnapshot: 0,
        depositRefundPolicySnapshot: 'REFUND_POSSIBLE',
        requiredDeposit: null,
      }),
    ]);
  });

  it('accepts the exact stored lead time and rejects a start one millisecond earlier', async () => {
    const data = await fixture();
    await db.insert(bookingPolicies).values({
      tenantId: data.context.tenantId,
      scope: 'TENANT',
      bookingLead: 30,
    });
    vi.setSystemTime(new Date('2031-06-10T17:30:00Z'));
    try {
      const tooEarly = startingAt(data, '2031-06-10T17:59:59.999Z');
      await expect(create(tooEarly)).rejects.toMatchObject({
        reason: 'booking_lead_not_met',
      });
      expect(await bookingState(data)).toEqual({
        records: [],
        claims: [],
        events: [],
      });
      const id = await create(data);
      expect((await bookingState(data)).claims).toEqual([
        expect.objectContaining({
          bookingId: id,
          startAt: data.booking.startAt,
        }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects both a foreign tenant guard and a scope that has already committed', async () => {
    const data = await fixture();
    const other = await fixture();
    await expect(
      runner.runInTenant(other.context.tenantId, (scope) =>
        policyReader.read(scope, data.link),
      ),
    ).rejects.toThrow(
      'The transaction scope does not protect the operation tenant',
    );

    const closed = await runner.runInTenant(
      data.context.tenantId,
      async (scope) => scope,
    );
    await expect(policyReader.read(closed, data.link)).rejects.toThrow(
      'The transaction scope is not open',
    );
  });

  describe('booking creation vs a policy edit', () => {
    const storeInitialPolicy = ({ context: { tenantId } }: Fixture) =>
      db.insert(bookingPolicies).values({
        tenantId,
        scope: 'TENANT',
        notice: 45,
        depositMode: 'DISABLED',
        depositRefundPolicy: 'NO_MONEY_BACK',
      });

    const requireDeposit = (
      { context: { tenantId } }: Fixture,
      transactions = runner,
    ) =>
      transactions.runInTenant(tenantId, async (scope) => {
        await tenantTransactionOf(scope, tenantId)
          .update(bookingPolicies)
          .set({
            depositMode: 'FIXED',
            depositValue: '1500.00',
            notice: 240,
            depositRefundPolicy: 'REFUND_POSSIBLE',
          })
          .where(
            and(
              eq(bookingPolicies.tenantId, tenantId),
              eq(bookingPolicies.scope, 'TENANT'),
            ),
          );
      });

    it('refuses the waiting booking when the policy edit commits first', async () => {
      const data = await fixture();
      await storeInitialPolicy(data);

      const [edit, booking] = await compete(
        (tx) => requireDeposit(data, tx),
        () => create(data),
      );

      expect(edit.status).toBe('fulfilled');
      expect(booking).toMatchObject({
        status: 'rejected',
        reason: { reason: 'deposit_required' },
      });
      expect(await bookingState(data)).toEqual({
        records: [],
        claims: [],
        events: [],
      });
    });

    it('keeps the original snapshots, claim and event when the booking commits first', async () => {
      const data = await fixture();
      await storeInitialPolicy(data);

      const [booking, edit] = await compete(
        (tx) => create(data, tx),
        () => requireDeposit(data),
      );

      expect(edit.status).toBe('fulfilled');
      if (booking.status === 'rejected') throw booking.reason;
      const bookingId = booking.value;
      await expect(
        create(startingAt(data, '2031-06-10T18:30:00Z')),
      ).rejects.toMatchObject({
        reason: 'deposit_required',
      });
      expect(await bookingState(data)).toEqual({
        records: [
          expect.objectContaining({
            id: bookingId,
            status: 'CONFIRMED',
            noticeSnapshot: 45,
            depositRefundPolicySnapshot: 'NO_MONEY_BACK',
          }),
        ],
        claims: [expect.objectContaining({ bookingId, status: 'ACTIVE' })],
        events: [expect.objectContaining({ bookingId, eventType: 'CREATED' })],
      });
    });
  });

  it('rolls back the booking and claim when the event write fails in PostgreSQL', async () => {
    const data = await fixture();
    const append =
      bookingRepository.appendBookingCreated.bind(bookingRepository);
    const failure = vi.spyOn(bookingRepository, 'appendBookingCreated');
    failure.mockImplementationOnce((scope, event) =>
      append(scope, { ...event, actorMembershipId: randomUUID() }),
    );
    try {
      await expect(create(data)).rejects.toMatchObject({
        cause: {
          code: '23503',
          constraint: 'booking_events_actor_same_tenant_fk',
        },
      });
      expect(await bookingState(data)).toEqual({
        records: [],
        claims: [],
        events: [],
      });
    } finally {
      failure.mockRestore();
    }
    await expect(create(data)).resolves.toEqual(expect.any(String));
  });

  describe.each([
    {
      operation: 'unlink',
      refusal: 'incompatible_resource',
      mutate: (admin: CatalogAdminService, { context, link }: Fixture) =>
        admin.unlinkServiceResource(context, link.serviceId, link.resourceId),
      linked: false,
      serviceActive: true,
      resourceActive: true,
    },
    {
      operation: 'service deactivation',
      refusal: 'inactive_service',
      mutate: (admin: CatalogAdminService, { context, link }: Fixture) =>
        admin.updateService(context, link.serviceId, { isActive: false }),
      linked: true,
      serviceActive: false,
      resourceActive: true,
    },
    {
      operation: 'resource deactivation',
      refusal: 'inactive_resource',
      mutate: (admin: CatalogAdminService, { context, link }: Fixture) =>
        admin.updateResource(context, link.resourceId, { isActive: false }),
      linked: true,
      serviceActive: true,
      resourceActive: false,
    },
  ])(
    'booking creation vs $operation',
    ({ refusal, mutate, linked, serviceActive, resourceActive }) => {
      async function expectCatalogState(data: Fixture) {
        const { context, link } = data;
        const admin = catalogAdmin();
        const [service, resource, storedLinks] = await Promise.all([
          admin.getService(context, link.serviceId),
          admin.getResource(context, link.resourceId),
          links(data),
        ]);
        expect(service.isActive).toBe(serviceActive);
        expect(resource.isActive).toBe(resourceActive);
        expect(storedLinks).toEqual(
          linked ? [expect.objectContaining(link)] : [],
        );
      }

      const mutateCatalog = async (data: Fixture, transactions = runner) =>
        mutate(catalogAdmin(transactions), data);

      it('keeps the confirmed booking when creation holds the guard first', async () => {
        const data = await fixture();
        const [reserved, updated] = await compete(
          (tx) => create(data, tx),
          () => mutateCatalog(data),
        );
        expect(updated).toMatchObject({ status: 'fulfilled' });
        if (reserved.status === 'rejected') throw reserved.reason;
        const bookingId = reserved.value;
        expect(await bookingState(data)).toEqual({
          records: [
            expect.objectContaining({
              id: bookingId,
              status: 'CONFIRMED',
              serviceId: data.booking.serviceId,
            }),
          ],
          claims: [
            expect.objectContaining({
              bookingId,
              status: 'ACTIVE',
              resourceId: data.booking.resourceId,
              startAt: data.booking.startAt,
              endAt: data.booking.endAt,
            }),
          ],
          events: [
            expect.objectContaining({ bookingId, eventType: 'CREATED' }),
          ],
        });
        await expectCatalogState(data);
      });

      it('rejects creation when the catalog write holds the guard first', async () => {
        const data = await fixture();
        const [updated, reserved] = await compete(
          (tx) => mutateCatalog(data, tx),
          () => create(data),
        );
        expect(updated).toMatchObject({ status: 'fulfilled' });
        expect(reserved).toMatchObject({
          status: 'rejected',
          reason: { reason: refusal },
        });
        expect(await bookingState(data)).toEqual({
          records: [],
          claims: [],
          events: [],
        });
        await expectCatalogState(data);
      });
    },
  );

  it('accepts a booking ending at closing time and rejects an end one millisecond later', async () => {
    const data = await fixture({ closingTime: '15:30' });
    const late = {
      ...data,
      booking: {
        ...data.booking,
        startAt: new Date(data.booking.startAt.getTime() + 1),
      },
    };

    await expect(create(late)).rejects.toMatchObject({
      reason: 'outside_open_hours',
    });
    expect(await bookingState(data)).toEqual({
      records: [],
      claims: [],
      events: [],
    });

    const id = await create(data);
    expect((await bookingState(data)).claims).toEqual([
      expect.objectContaining({ bookingId: id, endAt: data.booking.endAt }),
    ]);
  });

  it('persists only the winning booking during a race for the same slot', async () => {
    const data = await fixture();
    const [winner, overlap] = await compete(
      (tx) => create(data, tx),
      () => create(data),
    );
    expect(winner).toEqual({ status: 'fulfilled', value: expect.any(String) });
    expect(overlap).toMatchObject({
      status: 'rejected',
      reason: { reason: 'slot_unavailable' },
    });
    const { records, claims, events } = await bookingState(data);
    expect(records).toHaveLength(1);
    expect(claims).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it('serializes the stored requester cap across concurrent bookings for adjacent slots', async () => {
    const data = await fixture();
    await db.insert(bookingPolicies).values({
      tenantId: data.context.tenantId,
      scope: 'TENANT',
      futureBookingLimit: 1,
    });
    const next = {
      ...data,
      booking: {
        ...data.booking,
        startAt: data.booking.endAt,
        endAt: new Date('2031-06-10T19:00:00Z'),
      },
    };
    const [first, second] = await compete(
      (tx) => create(data, tx),
      () => create(next),
    );
    expect(first).toMatchObject({ status: 'fulfilled' });
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { reason: 'future_booking_limit_reached' },
    });
    const { records, claims, events } = await bookingState(data);
    expect(records).toHaveLength(1);
    expect(claims).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it('counts only future occupying bookings of the requester, including those for a guest', async () => {
    const data = await fixture();
    const otherTenant = await fixture();
    const otherCustomerId = randomUUID();
    await db.insert(customers).values({
      id: otherCustomerId,
      tenantId: data.context.tenantId,
      fullName: 'Other requester',
    });
    await create(otherTenant);
    await create({
      ...data,
      booking: {
        ...data.booking,
        customerId: otherCustomerId,
        startAt: new Date('2031-06-10T17:00:00Z'),
        endAt: new Date('2031-06-10T17:30:00Z'),
      },
    });
    const past = await create({
      ...data,
      booking: {
        ...data.booking,
        startAt: new Date('2031-06-10T15:00:00Z'),
        endAt: new Date('2031-06-10T15:30:00Z'),
      },
    });
    const completed = await create({
      ...data,
      booking: {
        ...data.booking,
        startAt: new Date('2031-06-10T17:30:00Z'),
        endAt: new Date('2031-06-10T18:00:00Z'),
      },
    });
    await db
      .update(bookings)
      .set({ status: 'COMPLETED' })
      .where(eq(bookings.id, completed));
    const guestBooking = await create({
      ...data,
      booking: { ...data.booking, attendeeName: 'Guest' },
    });
    const count = await runner.runInTenant(data.context.tenantId, (scope) =>
      bookingRepository.countFutureBookings(scope, {
        tenantId: data.context.tenantId,
        customerId: data.booking.customerId,
        now: new Date('2031-06-10T16:30:00Z'),
      }),
    );
    expect(count).toBe(1);
    expect(await bookingState(data)).toMatchObject({
      records: expect.arrayContaining([
        expect.objectContaining({ id: past, status: 'CONFIRMED' }),
        expect.objectContaining({ id: guestBooking, attendeeName: 'Guest' }),
      ]),
    });
  });

  beforeAll(async () => {
    await observer.pool.query(`
      CREATE TABLE test_booking_change_results (
        tenant_id uuid NOT NULL,
        requester_id uuid NOT NULL,
        operation_id uuid NOT NULL,
        fingerprint text NOT NULL,
        command text NOT NULL,
        outcome jsonb,
        PRIMARY KEY (tenant_id, requester_id, command, operation_id)
      )
    `);
  });

  function operationStore<Outcome>(command: 'cancel' | 'reschedule') {
    type Store = BookingChangeOperationStore<
      BookingChangeOperationContext,
      Outcome
    >;
    const lookup = vi.fn<Store['lookup']>(
      async (scope, { customer: { tenantId, requesterId } }, operationId) => {
        const {
          rows: [row],
        } = await tenantTransactionOf(scope, tenantId).execute<{
          fingerprint: string;
          outcome: Outcome | null;
        }>(sql`
          SELECT fingerprint, outcome FROM test_booking_change_results
          WHERE tenant_id = ${tenantId} AND requester_id = ${requesterId}
            AND command = ${command} AND operation_id = ${operationId}
        `);
        return row?.outcome
          ? {
              kind: 'recorded',
              inputFingerprint: row.fingerprint,
              outcome: row.outcome,
            }
          : { kind: 'none' };
      },
    );
    return {
      lookup,
      reserve: vi.fn<Store['reserve']>(
        async (scope, context, { operationId, inputFingerprint }) => {
          const { tenantId, requesterId } = context.customer;
          const inserted = await tenantTransactionOf(scope, tenantId)
            .execute(sql`
            INSERT INTO test_booking_change_results
              (tenant_id, requester_id, command, operation_id, fingerprint)
            VALUES (${tenantId}, ${requesterId}, ${command}, ${operationId}, ${inputFingerprint})
            ON CONFLICT (tenant_id, requester_id, command, operation_id) DO NOTHING
            RETURNING operation_id
          `);
          if (inserted.rows.length === 1) return { kind: 'reserved' };
          const previous = await lookup(scope, context, operationId);
          return previous.kind === 'none' ? { kind: 'uncertain' } : previous;
        },
      ),
      record: vi.fn<Store['record']>(
        async (
          scope,
          { customer: { tenantId, requesterId } },
          identity,
          outcome,
        ) => {
          const result = await tenantTransactionOf(scope, tenantId).execute(sql`
            UPDATE test_booking_change_results SET outcome = ${JSON.stringify(outcome)}::jsonb
            WHERE tenant_id = ${tenantId} AND requester_id = ${requesterId}
              AND command = ${command} AND operation_id = ${identity.operationId}
              AND fingerprint = ${identity.inputFingerprint} AND outcome IS NULL
            RETURNING operation_id
          `);
          if (result.rows.length !== 1)
            throw new Error('Missing pending booking change reservation');
        },
      ),
    } satisfies Store;
  }

  describe('RES-04a cancellation', () => {
    const repository = new DrizzleBookingCancellationRepository(observer);
    const early = '2031-06-10T08:00:00Z';
    const late = '2031-06-10T17:00:00Z';
    const holdDeadline = new Date('2031-06-10T17:10:00Z');
    const consumer = (
      at = early,
      transactions = runner,
      adminAllowed = false,
    ) =>
      new CancelBooking(
        new FakePermissionChecker(['bookings.cancel']),
        transactions,
        repository,
        async () => adminAllowed,
        () => new Date(at),
      );

    async function seedOccupying(
      data: Fixture,
      status: 'HOLD' | 'PENDING_PAYMENT_REVIEW',
    ) {
      const { tenantId } = data.context;
      const { resourceId, startAt, endAt, ...terms } = data.booking;
      const id = randomUUID();
      await db.insert(bookings).values({
        ...terms,
        id,
        tenantId,
        status,
        origin: 'WHATSAPP',
        requiredDeposit: status === 'HOLD' ? null : '1000.00',
        holdExpiresAt: status === 'HOLD' ? holdDeadline : null,
        noticeSnapshot: 600,
        depositRefundPolicySnapshot: 'NO_MONEY_BACK',
      });
      await db
        .insert(slotClaims)
        .values({ tenantId, bookingId: id, resourceId, startAt, endAt });
      await db.insert(bookingEvents).values({
        tenantId,
        bookingId: id,
        eventType: 'CREATED',
        toStatus: status,
        actorKind: 'CUSTOMER',
      });
      return id;
    }

    function ownInput(data: Fixture, bookingId: string) {
      const context = {
        customer: {
          tenantId: data.context.tenantId,
          requesterId: data.booking.customerId,
          connectionId: randomUUID(),
          conversationId: randomUUID(),
          sourceMessageIds: [randomUUID()],
          controlRevision: '1',
        },
        scope: {
          kind: 'RESTRICTED',
          resourceIds: [data.booking.resourceId],
        } as const,
        requestId: randomUUID(),
      };
      const identity = {
        operationId: randomUUID(),
        inputFingerprint: 'admitted-arguments',
      };
      return {
        context,
        identity,
        input: { bookingId, confirmationId: randomUUID() },
      };
    }

    function conversation(expectedStatus: BookingStatus, lateAccepted = false) {
      return {
        ...operationStore<Parameters<ConversationalCancellation['record']>[3]>(
          'cancel',
        ),
        verifyConfirmation: vi.fn<
          ConversationalCancellation['verifyConfirmation']
        >(async (_scope, _context, _input, _identity, source) =>
          source.status === expectedStatus
            ? { kind: 'verified', lateAccepted }
            : { kind: 'stale' },
        ),
      } satisfies ConversationalCancellation;
    }

    it('cancels the booking at exactly the notice boundary and frees the slot for a new booking', async () => {
      const data = await fixture();
      const bookingId = await create(data);
      await consumer().executeCrm(data.context, bookingId, {
        cause: 'CUSTOMER_REQUEST',
      });
      const { records, claims, events } = await bookingState(data);
      expect(records[0]?.status).toBe('CANCELLED');
      expect(claims[0]?.status).toBe('CLOSED');
      expect(events).toContainEqual(
        expect.objectContaining({
          eventType: 'CANCELLED',
          fromStatus: 'CONFIRMED',
          toStatus: 'CANCELLED',
          actorMembershipId: data.context.actor.membershipId,
          lateChangeKind: null,
        }),
      );
      await expect(create(data)).resolves.not.toBe(bookingId);
    });

    it('rejects a blank business reason in the workflow and retains occupancy', async () => {
      const data = await fixture();
      const id = await create(data);
      await expect(
        consumer().executeCrm(data.context, id, {
          cause: 'BUSINESS_OPERATIONAL',
          reason: '    ',
        }),
      ).rejects.toMatchObject({ code: 'validation' });
      expect((await bookingState(data)).claims[0]?.status).toBe('ACTIVE');
    });

    it('releases an occupying review booking while preserving deposit facts', async () => {
      const data = await fixture();
      const id = await seedOccupying(data, 'PENDING_PAYMENT_REVIEW');
      await expect(
        consumer().executeCrm(data.context, id, {
          cause: 'BUSINESS_OPERATIONAL',
          reason: ' Broken chair ',
        }),
      ).resolves.toMatchObject({
        result: { financialHandling: 'PERSONNEL_REQUIRED' },
        notice: null,
      });
      const { records, claims, events } = await bookingState(data);
      expect(records[0]).toMatchObject({
        status: 'CANCELLED',
        requiredDeposit: '1000.00',
        cancelReason: 'Broken chair',
      });
      expect(claims[0]).toMatchObject({
        status: 'CLOSED',
        closeReason: 'BUSINESS_OPERATIONAL',
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          fromStatus: 'PENDING_PAYMENT_REVIEW',
          lateChangeKind: null,
        }),
      );
      expect(
        await repository.listLateChanges(
          data.context.tenantId,
          data.booking.customerId,
        ),
      ).toEqual([]);
    });

    it('requires acceptance and writes one late fact for the tenant requester on success', async () => {
      const data = await fixture();
      const foreign = await fixture();
      const id = await create(data);
      const command = consumer(late);
      await expect(
        command.executeCrm(data.context, id, { cause: 'CUSTOMER_REQUEST' }),
      ).rejects.toMatchObject({
        code: 'rule_violation',
        reason: 'late_change_requires_acceptance',
        lateChange: {
          noticeMinutes: 600,
          startAt: data.booking.startAt.toISOString(),
        },
      });
      expect((await bookingState(data)).claims[0]?.status).toBe('ACTIVE');
      await command.executeCrm(data.context, id, {
        cause: 'CUSTOMER_REQUEST',
        acceptLateConsequence: true,
      });
      await expect(
        command.executeCrm(data.context, id, {
          cause: 'CUSTOMER_REQUEST',
          acceptLateConsequence: true,
        }),
      ).rejects.toMatchObject({ reason: 'state_changed' });
      expect(
        await repository.listLateChanges(
          data.context.tenantId,
          data.booking.customerId,
        ),
      ).toEqual([
        expect.objectContaining({ bookingId: id, kind: 'LATE_CANCELLATION' }),
      ]);
      expect(
        await repository.listLateChanges(
          foreign.context.tenantId,
          data.booking.customerId,
        ),
      ).toEqual([]);
      expect(
        await repository.listLateChanges(
          data.context.tenantId,
          foreign.booking.customerId,
        ),
      ).toEqual([]);
      expect((await bookingState(data)).records[0]?.status).toBe('CANCELLED');
    });

    it('requires verified Admin authority and audits the exception separately from the late fact', async () => {
      const data = await fixture();
      const id = await create(data);
      const input = {
        cause: 'CUSTOMER_REQUEST',
        adminException: { reason: 'Policy waived' },
      } as const;
      await expect(
        consumer(late).executeCrm(data.context, id, input),
      ).rejects.toMatchObject({ code: 'forbidden', reason: 'admin_only' });
      expect((await bookingState(data)).claims[0]?.status).toBe('ACTIVE');
      await consumer(late, runner, true).executeCrm(data.context, id, input);
      const { events } = await bookingState(data);
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            eventType: 'CANCELLED',
            lateChangeKind: 'LATE_CANCELLATION',
          }),
          expect.objectContaining({
            eventType: 'LATE_CHANGE_ADMIN_EXCEPTION',
            reason: 'Policy waived',
            actorMembershipId: data.context.actor.membershipId,
            lateChangeKind: null,
          }),
        ]),
      );
      expect(
        await repository.listLateChanges(
          data.context.tenantId,
          data.booking.customerId,
        ),
      ).toHaveLength(1);
    });

    it.each(['resource', 'start', 'started'] as const)(
      'keeps occupancy when the source is %s',
      async (change) => {
        const data = await fixture();
        const id = await create(data);
        const when =
          change === 'started' ? data.booking.startAt.toISOString() : early;
        await expect(
          consumer(when).executeCrm(data.context, id, {
            cause: 'CUSTOMER_REQUEST',
            expectedSourceSlot: {
              resourceId:
                change === 'resource' ? randomUUID() : data.booking.resourceId,
              startAt:
                change === 'start' ? late : data.booking.startAt.toISOString(),
            },
            acceptLateConsequence: true,
          }),
        ).rejects.toMatchObject({ reason: 'state_changed' });
        const { claims, events } = await bookingState(data);
        expect(claims[0]?.status).toBe('ACTIVE');
        expect(events).toHaveLength(1);
      },
    );

    it('rolls back occupancy, status and history if the operation result write fails', async () => {
      const data = await fixture();
      const id = await create(data);
      const { context, input, identity } = ownInput(data, id);
      const support = conversation('CONFIRMED', true);
      support.record.mockRejectedValueOnce(new Error('result write failed'));
      await expect(
        consumer(late).executeOwn(
          context,
          { ...input, lateAcceptanceId: randomUUID() },
          identity,
          support,
        ),
      ).rejects.toThrow('result write failed');
      const { records, claims, events } = await bookingState(data);
      expect(records[0]?.status).toBe('CONFIRMED');
      expect(claims[0]?.status).toBe('ACTIVE');
      expect(events).toHaveLength(1);
      expect(
        await repository.listLateChanges(
          data.context.tenantId,
          data.booking.customerId,
        ),
      ).toEqual([]);
    });

    it('uses recorded acceptance and returns the original notice on a technical replay', async () => {
      const data = await fixture();
      const id = await create(data);
      const { context, input, identity } = ownInput(data, id);
      const refused = await consumer(late).executeOwn(
        context,
        input,
        {
          operationId: randomUUID(),
          inputFingerprint: 'no-late-proof',
        },
        conversation('CONFIRMED'),
      );
      expect(refused).toMatchObject({
        result: {
          kind: 'refused',
          error: { reason: 'late_change_requires_acceptance' },
        },
        notice: null,
      });
      const proof = { ...input, lateAcceptanceId: randomUUID() };
      const support = conversation('CONFIRMED', true);
      const accepted = await consumer(late).executeOwn(
        context,
        proof,
        identity,
        support,
      );
      expect(accepted.notice).toMatchObject({
        version: '1.0',
        operation: 'CANCEL',
        operationId: identity.operationId,
      });
      await expect(
        consumer(late).executeOwn(context, proof, identity, support),
      ).resolves.toEqual(accepted);
      expect(support.record).toHaveBeenCalledTimes(1);
      expect(
        await repository.listLateChanges(
          data.context.tenantId,
          data.booking.customerId,
        ),
      ).toHaveLength(1);
    });

    it('executes concurrent requests with the same operation identity only once', async () => {
      const data = await fixture();
      const id = await create(data);
      const { context, input, identity } = ownInput(data, id);
      const support = conversation('CONFIRMED');
      const cancel = (transactions = runner) =>
        consumer(early, transactions).executeOwn(
          context,
          input,
          identity,
          support,
        );
      const [first, second] = await compete(cancel, cancel);
      expect(first).toMatchObject({
        status: 'fulfilled',
        value: {
          result: { kind: 'ok' },
          notice: { operationId: identity.operationId },
        },
      });
      expect(second).toEqual(first);
      await expect(cancel()).resolves.toEqual(
        first.status === 'fulfilled' ? first.value : null,
      );
      expect(support.verifyConfirmation).toHaveBeenCalledTimes(1);
      expect(support.record).toHaveBeenCalledTimes(1);
      expect((await bookingState(data)).events).toHaveLength(2);
    });

    it('refuses a queued operation with the same ID and a different fingerprint', async () => {
      const data = await fixture();
      const id = await create(data);
      const { context, input, identity } = ownInput(data, id);
      const support = conversation('CONFIRMED');
      const [first, conflicting] = await compete(
        (transactions) =>
          consumer(early, transactions).executeOwn(
            context,
            input,
            identity,
            support,
          ),
        () =>
          consumer().executeOwn(
            context,
            input,
            { ...identity, inputFingerprint: 'different' },
            support,
          ),
      );
      expect(first).toMatchObject({
        status: 'fulfilled',
        value: { result: { kind: 'ok' } },
      });
      expect(conflicting).toMatchObject({
        status: 'fulfilled',
        value: {
          result: {
            kind: 'refused',
            error: { reason: 'operation_id_conflict' },
          },
          notice: null,
        },
      });
      expect(support.verifyConfirmation).toHaveBeenCalledTimes(1);
      expect(support.record).toHaveBeenCalledTimes(1);
      expect((await bookingState(data)).events).toHaveLength(2);
    });

    it('releases a staged reservation and result on rollback so the same identity can retry', async () => {
      const data = await fixture();
      const id = await create(data);
      const { context, input, identity } = ownInput(data, id);
      const support = conversation('CONFIRMED');
      const rollback: TransactionRunner = {
        runInTenant: (tenant, work) =>
          runner.runInTenant(tenant, async (scope) => {
            await work(scope);
            throw new Error('rollback after storing result');
          }),
      };
      await expect(
        consumer(early, rollback).executeOwn(context, input, identity, support),
      ).rejects.toThrow('rollback after storing result');
      expect((await bookingState(data)).claims[0]?.status).toBe('ACTIVE');
      await expect(
        consumer().executeOwn(context, input, identity, support),
      ).resolves.toMatchObject({
        result: { kind: 'ok' },
        notice: { operationId: identity.operationId },
      });
      expect(support.verifyConfirmation).toHaveBeenCalledTimes(2);
      expect((await bookingState(data)).events).toHaveLength(2);
    });

    it('re-reads an existing success on state_changed and keeps the recorded notice', async () => {
      const data = await fixture();
      const id = await create(data);
      const { context, input, identity } = ownInput(data, id);
      const support = conversation('CONFIRMED');
      const original = await consumer().executeOwn(
        context,
        input,
        identity,
        support,
      );
      expect(original.notice).toMatchObject({
        operationId: identity.operationId,
      });
      // Exercise the defensive re-read after a misleading admission response.
      support.reserve.mockResolvedValueOnce({ kind: 'reserved' });
      await expect(
        consumer().executeOwn(context, input, identity, support),
      ).resolves.toEqual(original);
      expect(support.lookup).toHaveBeenCalledTimes(1);
      expect(support.record).toHaveBeenCalledTimes(1);
      expect((await bookingState(data)).events).toHaveLength(2);
    });

    it('refuses a HOLD at its deadline while expiry still owns its active claim', async () => {
      const data = await fixture();
      const id = await seedOccupying(data, 'HOLD');
      await expect(
        consumer(holdDeadline.toISOString()).executeCrm(data.context, id, {
          cause: 'CUSTOMER_REQUEST',
        }),
      ).rejects.toMatchObject({ reason: 'state_changed' });
      const { records, claims, events } = await bookingState(data);
      expect(records[0]?.status).toBe('HOLD');
      expect(claims[0]?.status).toBe('ACTIVE');
      expect(events).toHaveLength(1);
    });

    it('hides a booking outside the connection scope before checking confirmation', async () => {
      const data = await fixture();
      const id = await create(data);
      const { context, input, identity } = ownInput(data, id);
      const support = conversation('CONFIRMED');
      await expect(
        consumer().executeOwn(
          {
            ...context,
            scope: { kind: 'RESTRICTED', resourceIds: [randomUUID()] },
          },
          input,
          identity,
          support,
        ),
      ).resolves.toMatchObject({
        result: { kind: 'refused', error: { code: 'not_found' } },
        notice: null,
      });
      expect(support.verifyConfirmation).not.toHaveBeenCalled();
      expect((await bookingState(data)).claims[0]?.status).toBe('ACTIVE');
    });

    it('reports a CRM HOLD withdrawal as abandoned, with no late change', async () => {
      const data = await fixture();
      const id = await seedOccupying(data, 'HOLD');
      await expect(
        consumer(late).executeCrm(data.context, id, {
          cause: 'CUSTOMER_REQUEST',
        }),
      ).resolves.toMatchObject({
        notice: { kind: 'hold_abandoned', bookingId: id },
      });
      const { claims, events } = await bookingState(data);
      expect(claims[0]?.status).toBe('CLOSED');
      expect(events).toContainEqual(
        expect.objectContaining({
          eventType: 'CANCELLED',
          fromStatus: 'HOLD',
          lateChangeKind: null,
        }),
      );
      expect(
        await repository.listLateChanges(
          data.context.tenantId,
          data.booking.customerId,
        ),
      ).toEqual([]);
    });

    it.each([
      ['CONFIRMED', true],
      ['CONFIRMED', false],
      ['EXPIRED', true],
      ['EXPIRED', false],
    ] as const)(
      'serializes HOLD cancellation vs %s (cancel first: %s)',
      async (next, cancelFirst) => {
        const data = await fixture();
        const id = await seedOccupying(data, 'HOLD');
        const { context, input, identity } = ownInput(data, id);
        const support = conversation('HOLD');
        const cancel = (transactions = runner) =>
          consumer(
            next === 'EXPIRED' && !cancelFirst ? '2031-06-10T17:10:15Z' : late,
            transactions,
          ).executeOwn(context, input, identity, support);
        // Simulate the RES-05 participant using the same locks and PostgreSQL writes.
        const transition = (transactions = runner) =>
          transactions.runInTenant(data.context.tenantId, async (scope) => {
            const { tenantId } = data.context;
            const target = await repository.lock(scope, tenantId, id);
            if (target?.status !== 'HOLD' || target.claim?.status !== 'ACTIVE')
              return false;
            const tx = tenantTransactionOf(scope, tenantId);
            const at =
              next === 'EXPIRED'
                ? new Date('2031-06-10T17:10:15Z')
                : new Date(late);
            if (next === 'EXPIRED') {
              await tx
                .update(slotClaims)
                .set({
                  status: 'CLOSED',
                  closedAt: at,
                  closeReason: 'HOLD_EXPIRED',
                })
                .where(
                  and(
                    eq(slotClaims.tenantId, tenantId),
                    eq(slotClaims.id, target.claim.id),
                  ),
                );
            }
            await tx
              .update(bookings)
              .set({ status: next, updatedAt: at })
              .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, id)));
            await tx.insert(bookingEvents).values({
              tenantId,
              bookingId: id,
              eventType: next,
              fromStatus: 'HOLD',
              toStatus: next,
              actorKind: next === 'EXPIRED' ? 'SYSTEM' : 'CUSTOMER',
              occurredAt: at,
            });
            return true;
          });

        if (cancelFirst) {
          const [first, second] = await compete(cancel, transition);
          expect(first).toMatchObject({
            status: 'fulfilled',
            value: {
              result: { kind: 'ok' },
              notice: {
                kind: 'hold_abandoned',
                operationId: identity.operationId,
              },
            },
          });
          expect(second).toEqual({ status: 'fulfilled', value: false });
        } else {
          const [first, second] = await compete(transition, cancel);
          expect(first).toEqual({ status: 'fulfilled', value: true });
          expect(second).toMatchObject({
            status: 'fulfilled',
            value: {
              result: { kind: 'refused', error: { reason: 'state_changed' } },
              notice: null,
            },
          });
        }
        const { records, claims, events } = await bookingState(data);
        expect(records[0]?.status).toBe(cancelFirst ? 'CANCELLED' : next);
        expect(claims[0]?.status).toBe(
          !cancelFirst && next === 'CONFIRMED' ? 'ACTIVE' : 'CLOSED',
        );
        expect(events).toHaveLength(2);
        expect(
          await repository.listLateChanges(
            data.context.tenantId,
            data.booking.customerId,
          ),
        ).toEqual([]);
      },
    );
  });

  const rescheduleDetail: RescheduleBookingDetail = {
    async read(scope, tenantId, bookingId) {
      const tx = tenantTransactionOf(scope, tenantId);
      const [row] = await tx
        .select({
          booking: bookings,
          claim: slotClaims,
          service: services.name,
          resource: resources.name,
          customer: customers.fullName,
          currency: tenants.currency,
        })
        .from(bookings)
        .innerJoin(
          slotClaims,
          and(
            eq(slotClaims.bookingId, bookings.id),
            eq(slotClaims.tenantId, tenantId),
            eq(slotClaims.status, 'ACTIVE'),
            eq(slotClaims.kind, 'BOOKING'),
          ),
        )
        .innerJoin(
          services,
          and(
            eq(services.id, bookings.serviceId),
            eq(services.tenantId, tenantId),
          ),
        )
        .innerJoin(
          resources,
          and(
            eq(resources.id, slotClaims.resourceId),
            eq(resources.tenantId, tenantId),
          ),
        )
        .innerJoin(
          customers,
          and(
            eq(customers.id, bookings.customerId),
            eq(customers.tenantId, tenantId),
          ),
        )
        .innerJoin(tenants, eq(tenants.id, tenantId))
        .where(
          and(eq(bookings.id, bookingId), eq(bookings.tenantId, tenantId)),
        );
      return {
        currency: row.currency,
        booking: {
          booking: {
            id: bookingId,
            status: row.booking.status,
            origin: row.booking.origin,
            customer: { id: row.booking.customerId, fullName: row.customer },
            attendeeName: row.booking.attendeeName,
            service: { id: row.booking.serviceId, name: row.service },
            resource: { id: row.claim.resourceId, name: row.resource },
            startAt: row.claim.startAt.toISOString(),
            endAt: row.claim.endAt.toISOString(),
            agreedPrice: row.booking.agreedPrice,
            requiredDeposit: row.booking.requiredDeposit,
            depositState: 'NOT_REQUIRED',
            supplementalDepositState: null,
            pendingOperationalClose: false,
            holdExpiresAt: row.booking.holdExpiresAt?.toISOString() ?? null,
          },
          attendeePhone: row.booking.attendeePhone,
          noticeMinutes: row.booking.noticeSnapshot,
          depositRefundPolicy: row.booking.depositRefundPolicySnapshot,
          blockedException: row.booking.blockedException,
          depositException: row.booking.depositException,
          createdByMembershipId: row.booking.createdByMembershipId,
          cancelReason: row.booking.cancelReason,
          createdAt: row.booking.createdAt.toISOString(),
          updatedAt: row.booking.updatedAt.toISOString(),
        },
      };
    },
  };

  describe('RES-04a rescheduling', () => {
    const repository = new DrizzleBookingRescheduleRepository(
      new DrizzleBookingCancellationRepository(observer),
    );
    const origin = '2031-06-10T18:00:00Z';
    const early = '2031-06-10T08:00:00Z';
    const late = '2031-06-10T17:00:00Z';
    const next = '2031-06-10T19:00:00Z';
    const nextAgain = '2031-06-10T19:30:00Z';
    const canChange = new FakePermissionChecker([
      'bookings.reschedule',
      'bookings.cancel',
    ]);

    function workflow(
      options: {
        transactions?: TransactionRunner;
        now?: string;
        admin?: boolean;
        preparer?: BookingClaimPreparer;
        writes?: BookingReschedule;
      } = {},
    ) {
      return new RescheduleBooking(
        canChange,
        options.transactions ?? runner,
        options.writes ?? repository,
        options.preparer ?? claims,
        bookedPairPolicy,
        rescheduleDetail,
        async () => options.admin ?? false,
        () => new Date(options.now ?? early),
      );
    }

    const request = (data: Fixture, startAt = next) => ({
      cause: 'CUSTOMER_REQUEST' as const,
      startAt,
      expectedSourceSlot: {
        resourceId: data.booking.resourceId,
        startAt: origin,
      },
    });

    async function current(data: Fixture, id: string) {
      const { records, claims, events } = await bookingState(data);
      return {
        booking: records.find((row) => row.id === id),
        claims: claims.filter((row) => row.bookingId === id),
        events: events.filter((row) => row.bookingId === id),
      };
    }

    it('moves within its own interval and excludes the same booking from a future cap', async () => {
      const data = await fixture();
      await db.insert(bookingPolicies).values({
        tenantId: data.context.tenantId,
        scope: 'TENANT',
        futureBookingLimit: 1,
      });
      const id = await create(data);
      const overlapping = '2031-06-10T18:15:00Z';
      const result = await workflow().executeCrm(
        data.context,
        id,
        request(data, overlapping),
      );
      expect(result).toMatchObject({
        booking: {
          booking: {
            id,
            status: 'CONFIRMED',
            startAt: new Date(overlapping).toISOString(),
          },
        },
        previousSlot: {
          resourceId: data.booking.resourceId,
          startAt: new Date(origin).toISOString(),
        },
        lateChange: false,
        supplementalDeposit: null,
      });
      const stored = await current(data, id);
      expect(stored.claims).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: 'CLOSED',
            startAt: new Date(origin),
          }),
          expect.objectContaining({
            status: 'ACTIVE',
            startAt: new Date(overlapping),
          }),
        ]),
      );
      expect(
        stored.events.filter((event) => event.eventType === 'RESCHEDULED'),
      ).toHaveLength(1);
    });

    it('rejects an occupied destination without altering either booking', async () => {
      const data = await fixture();
      const id = await create(data);
      await create(startingAt(data, next));
      const before = await bookingState(data);
      await expect(
        workflow().executeCrm(data.context, id, request(data)),
      ).rejects.toMatchObject({ code: 'conflict', reason: 'slot_unavailable' });
      expect(await bookingState(data)).toEqual(before);
    });

    it('rolls back the source closure and booking update on the PostgreSQL exclusion constraint', async () => {
      const data = await fixture();
      const id = await create(data);
      const { booking } = await current(data, id);
      if (!booking) throw new Error('Missing fixture booking');
      const competitor = randomUUID();
      await db.insert(bookings).values({ ...booking, id: competitor });
      const preparer: BookingClaimPreparer = {
        async prepare(scope, authority, requester, selection, options) {
          const prepared = await claims.prepare(
            scope,
            authority,
            requester,
            selection,
            options,
          );
          if (prepared.kind !== 'prepared') throw new Error(prepared.reason);
          return {
            ...prepared,
            async acquire(writeScope, bookingId) {
              // Simulate a writer bypassing the tenant guard after the availability check.
              await db.insert(slotClaims).values({
                tenantId: data.context.tenantId,
                bookingId: competitor,
                resourceId: prepared.resourceId,
                startAt: prepared.startAt,
                endAt: prepared.endAt,
              });
              await prepared.acquire(writeScope, bookingId);
            },
          };
        },
      };
      const before = await current(data, id);
      await expect(
        workflow({ preparer }).executeCrm(data.context, id, request(data)),
      ).rejects.toMatchObject({ code: 'conflict', reason: 'slot_unavailable' });
      expect(await current(data, id)).toEqual(before);
      expect((await current(data, competitor)).claims).toHaveLength(1);
    });

    it('serializes two moves with the same expected source', async () => {
      const data = await fixture();
      const id = await create(data);
      const [first, second] = await compete(
        (transactions) =>
          workflow({ transactions }).executeCrm(
            data.context,
            id,
            request(data),
          ),
        () => workflow().executeCrm(data.context, id, request(data, nextAgain)),
      );
      expect(first.status).toBe('fulfilled');
      expect(second).toMatchObject({
        status: 'rejected',
        reason: { reason: 'state_changed' },
      });
      expect(
        (await current(data, id)).claims.filter(
          (row) => row.status === 'ACTIVE',
        ),
      ).toMatchObject([{ startAt: new Date(next) }]);
    });

    it.each([true, false])(
      'serializes a move and a cancellation (move first: %s)',
      async (moveFirst) => {
        const data = await fixture();
        const id = await create(data);
        const move = (transactions = runner) =>
          workflow({ transactions }).executeCrm(
            data.context,
            id,
            request(data),
          );
        const cancel = (transactions = runner) =>
          new CancelBooking(
            canChange,
            transactions,
            new DrizzleBookingCancellationRepository(observer),
            async () => false,
            () => new Date(early),
          ).executeCrm(data.context, id, {
            cause: 'CUSTOMER_REQUEST',
            expectedSourceSlot: request(data).expectedSourceSlot,
          });
        const [winner, loser] = moveFirst
          ? await compete(move, cancel)
          : await compete(cancel, move);
        expect(winner.status).toBe('fulfilled');
        expect(loser).toMatchObject({
          status: 'rejected',
          reason: { reason: 'state_changed' },
        });
        const state = await current(data, id);
        expect(state.booking?.status).toBe(
          moveFirst ? 'CONFIRMED' : 'CANCELLED',
        );
        expect(state.events).toHaveLength(2);
        expect(
          state.claims.filter((row) => row.status === 'ACTIVE'),
        ).toHaveLength(moveFirst ? 1 : 0);
      },
    );

    it('rejects an outdated source or a customer request at appointment start', async () => {
      const data = await fixture();
      const id = await create(data);
      await expect(
        workflow().executeCrm(data.context, id, {
          ...request(data),
          expectedSourceSlot: {
            ...request(data).expectedSourceSlot,
            startAt: late,
          },
        }),
      ).rejects.toMatchObject({ reason: 'state_changed' });
      await expect(
        workflow({ now: origin }).executeCrm(data.context, id, request(data)),
      ).rejects.toMatchObject({ reason: 'state_changed' });
      expect((await current(data, id)).events).toHaveLength(1);
    });

    it.each([
      'HOLD',
      'PENDING_PAYMENT_REVIEW',
      'COMPLETED',
      'NO_SHOW',
      'CANCELLED',
      'EXPIRED',
    ] as const)('returns state_changed for %s', async (status) => {
      const data = await fixture();
      const id = await create(data);
      if (status === 'CANCELLED' || status === 'EXPIRED') {
        await db
          .update(slotClaims)
          .set({ status: 'CLOSED', closedAt: new Date(origin) })
          .where(
            and(
              eq(slotClaims.tenantId, data.context.tenantId),
              eq(slotClaims.bookingId, id),
            ),
          );
      }
      await db
        .update(bookings)
        .set({
          status,
          origin: 'WHATSAPP',
          createdByMembershipId: null,
          holdExpiresAt: status === 'HOLD' ? data.booking.startAt : null,
        })
        .where(eq(bookings.id, id));
      await expect(
        workflow().executeCrm(data.context, id, request(data)),
      ).rejects.toMatchObject({ code: 'conflict', reason: 'state_changed' });
    });

    it('returns the current booking for the same service and slot even at the limit', async () => {
      const data = await fixture();
      const id = await create(data);
      await db.insert(bookingPolicies).values({
        tenantId: data.context.tenantId,
        scope: 'TENANT',
        rescheduleLimit: 0,
      });
      const before = await current(data, id);
      const result = await workflow({ now: late }).executeCrm(
        data.context,
        id,
        request(data, origin),
      );
      expect(result.booking.booking.startAt).toBe(result.previousSlot.startAt);
      expect(result.lateChange).toBe(false);
      expect(await current(data, id)).toEqual(before);
    });

    it('enforces the limit on the inactive origin and counts successful Admin overrides', async () => {
      const { data, ids } = await withResources('PREFERENCE_ORDER', [0, 1]);
      const other = ids.find((id) => id !== data.booking.resourceId)!;
      const id = await create(data);
      const { tenantId } = data.context;
      await db.insert(bookingPolicies).values({
        tenantId,
        scope: 'RESOURCE',
        resourceId: data.booking.resourceId,
        rescheduleLimit: 0,
      });
      await db
        .update(resources)
        .set({ isActive: false })
        .where(eq(resources.id, data.booking.resourceId));
      const input = { ...request(data), resourceId: other };
      await expect(
        workflow().executeCrm(data.context, id, input),
      ).rejects.toMatchObject({ reason: 'reschedule_limit_reached' });
      const override = {
        ...input,
        adminException: { reason: 'Approved override' },
      };
      await expect(
        workflow().executeCrm(data.context, id, override),
      ).rejects.toMatchObject({ reason: 'admin_only' });
      await workflow({ admin: true }).executeCrm(data.context, id, override);
      await db.insert(bookingPolicies).values({
        tenantId,
        scope: 'RESOURCE',
        resourceId: other,
        rescheduleLimit: 1,
      });
      await expect(
        workflow().executeCrm(data.context, id, {
          ...input,
          startAt: nextAgain,
          expectedSourceSlot: { resourceId: other, startAt: next },
        }),
      ).rejects.toMatchObject({ reason: 'reschedule_limit_reached' });
      expect(
        (await current(data, id)).events.map((event) => event.eventType),
      ).toEqual(
        expect.arrayContaining([
          'RESCHEDULED',
          'RESCHEDULE_LIMIT_ADMIN_EXCEPTION',
        ]),
      );
    });

    it.each(['accepted', 'admin'] as const)(
      'uses the original notice and records one late move (%s)',
      async (mode) => {
        const data = await fixture();
        const id = await create(data);
        const { tenantId } = data.context;
        await db
          .update(bookings)
          .set({ depositRefundPolicySnapshot: 'NO_MONEY_BACK' })
          .where(eq(bookings.id, id));
        await db
          .insert(bookingPolicies)
          .values({ tenantId, scope: 'TENANT', notice: 0 });
        await expect(
          workflow({ now: late }).executeCrm(data.context, id, request(data)),
        ).rejects.toMatchObject({
          reason: 'late_change_requires_acceptance',
          lateChange: {
            noticeMinutes: 600,
            depositRefundPolicy: 'NO_MONEY_BACK',
          },
        });
        const accepted =
          mode === 'accepted'
            ? { acceptLateConsequence: true }
            : { adminException: { reason: 'Waived' } };
        const result = await workflow({ now: late, admin: true }).executeCrm(
          data.context,
          id,
          { ...request(data), ...accepted },
        );
        expect(result.lateChange).toBe(true);
        expect(result.booking.noticeMinutes).toBe(0);
        const lateFacts = await new DrizzleBookingCancellationRepository(
          observer,
        ).listLateChanges(tenantId, data.booking.customerId);
        expect(lateFacts).toMatchObject([
          { kind: 'LATE_RESCHEDULE', bookingId: id },
        ]);
        const events = (await current(data, id)).events;
        expect(
          events.filter(
            (row) => row.eventType === 'LATE_CHANGE_ADMIN_EXCEPTION',
          ),
        ).toHaveLength(mode === 'admin' ? 1 : 0);
      },
    );

    it('moves ANY in rotation and returns the original notice on concurrent replay', async () => {
      const {
        data,
        ids: [first, second],
      } = await withResources('ROTATION', [0, 1]);
      const id = await create(data, runner, first);
      await db
        .update(tenants)
        .set({ resourceRotationCursor: first })
        .where(eq(tenants.id, data.context.tenantId));
      const context = {
        customer: {
          tenantId: data.context.tenantId,
          requesterId: data.booking.customerId,
          connectionId: randomUUID(),
          conversationId: randomUUID(),
          sourceMessageIds: [randomUUID()],
          controlRevision: '1',
        },
        scope: { kind: 'RESTRICTED', resourceIds: [first, second] } as const,
        requestId: randomUUID(),
      };
      const input = {
        bookingId: id,
        confirmationId: randomUUID(),
        slot: {
          startAt: next,
          serviceId: data.booking.serviceId,
          resource: { mode: 'ANY' as const },
        },
      };
      const operation = {
        operationId: randomUUID(),
        inputFingerprint: 'move-any',
      };
      const support = {
        ...operationStore<Parameters<ConversationalReschedule['record']>[3]>(
          'reschedule',
        ),
        verifyConfirmation: vi.fn<
          ConversationalReschedule['verifyConfirmation']
        >(async () => ({ kind: 'verified', lateAccepted: false })),
      } satisfies ConversationalReschedule;
      const move = (transactions = runner) =>
        workflow({ transactions }).executeOwn(
          context,
          input,
          operation,
          support,
        );
      const [winner, replay] = await compete(move, move);
      expect(winner).toMatchObject({
        status: 'fulfilled',
        value: {
          result: {
            kind: 'ok',
            value: { booking: { id, startAt: new Date(next).toISOString() } },
          },
          notice: {
            operation: 'RESCHEDULE',
            operationId: operation.operationId,
          },
        },
      });
      expect(replay).toEqual(winner);
      if (winner.status !== 'fulfilled') throw winner.reason;
      await expect(
        workflow()
          .forAgent(support)
          .rescheduleOwnBooking(context, input, operation),
      ).resolves.toEqual(winner.value.result);
      expect(support.verifyConfirmation).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        context,
        input,
        operation,
        expect.objectContaining({
          destination: expect.objectContaining({ resourceId: second }),
        }),
      );
      expect(support.record).toHaveBeenCalledTimes(1);
      expect(await cursor(data)).toBe(second);
      expect(
        (await current(data, id)).claims.find(
          (claim) => claim.status === 'ACTIVE',
        )?.resourceId,
      ).toBe(second);
    });

    it('rolls source, destination and rotation back after a history write failure', async () => {
      const {
        data,
        ids: [first, second],
      } = await withResources('ROTATION', [0, 1]);
      const id = await create(data, runner, first);
      await db
        .update(tenants)
        .set({ resourceRotationCursor: first })
        .where(eq(tenants.id, data.context.tenantId));
      const snapshot = await current(data, id);
      const context = {
        customer: {
          tenantId: data.context.tenantId,
          requesterId: data.booking.customerId,
          connectionId: randomUUID(),
          conversationId: randomUUID(),
          sourceMessageIds: [],
          controlRevision: '1',
        },
        scope: { kind: 'GENERAL' } as const,
        requestId: randomUUID(),
      };
      const input = {
        bookingId: id,
        confirmationId: randomUUID(),
        slot: {
          startAt: next,
          serviceId: data.booking.serviceId,
          resource: { mode: 'ANY' as const },
        },
      };
      const operation = {
        operationId: randomUUID(),
        inputFingerprint: 'move-retry',
      };
      const support = {
        ...operationStore<Parameters<ConversationalReschedule['record']>[3]>(
          'reschedule',
        ),
        verifyConfirmation: async () => ({
          kind: 'verified' as const,
          lateAccepted: false,
        }),
      };
      const writes: BookingReschedule = {
        lock: repository.lock.bind(repository),
        countMoves: repository.countMoves.bind(repository),
        stageMove: repository.stageMove.bind(repository),
        async appendMove(scope, event) {
          await repository.appendMove(scope, event);
          throw new Error('history write failed');
        },
      };
      await expect(
        workflow({ writes }).executeOwn(context, input, operation, support),
      ).rejects.toThrow('history write failed');
      expect(await current(data, id)).toEqual(snapshot);
      expect(await cursor(data)).toBe(first);
      await expect(
        workflow().executeOwn(context, input, operation, support),
      ).resolves.toMatchObject({
        result: { kind: 'ok' },
      });
      expect(await cursor(data)).toBe(second);
    });

    it('refuses a destination that requires a deposit', async () => {
      const data = await fixture();
      const id = await create(data);
      await db.insert(bookingPolicies).values({
        tenantId: data.context.tenantId,
        scope: 'TENANT',
        depositMode: 'FIXED',
        depositValue: '1500.00',
      });
      const before = await current(data, id);
      await expect(
        workflow().executeCrm(data.context, id, request(data)),
      ).rejects.toMatchObject({ reason: 'deposit_required' });
      expect(await current(data, id)).toEqual(before);
    });
  });

  describe('booking owner reads', () => {
    const bookingId = (last: string) =>
      `00000000-0000-4000-8000-0000000000${last}`;
    const query = (input: Record<string, unknown> = {}) =>
      bookingListQuerySchema.parse(input);
    const at = '2031-06-10T18:00:00.000Z';
    const early = '2031-06-10T17:00:00.000Z';
    const late = '2031-06-10T19:00:00.000Z';
    const reads = () => moduleRef!.get<BookingReads>(BOOKING_READS);

    async function insertBooking(
      { context, booking }: Fixture,
      id: string,
      status: BookingStatus,
      details?: Pick<
        Partial<typeof bookings.$inferInsert>,
        'attendeeName' | 'attendeePhone' | 'blockedException'
      >,
    ) {
      await db.insert(bookings).values({
        id,
        tenantId: context.tenantId,
        customerId: booking.customerId,
        serviceId: booking.serviceId,
        origin: status === 'HOLD' ? 'WHATSAPP' : 'CRM',
        status,
        createdByMembershipId:
          status === 'HOLD' ? null : context.actor.membershipId,
        holdExpiresAt:
          status === 'HOLD' ? new Date('2031-06-10T16:15:00.000Z') : null,
        ...details,
        agreedPrice: '7500.00',
        noticeSnapshot: 600,
        collectionModeSnapshot: 'ALL_PROFESSIONAL',
      });
    }

    async function insertClaim(
      { context, booking }: Fixture,
      id: string,
      start: string,
      closedAt?: string,
      kind: 'BOOKING' | 'PRIVATE_REMAINDER' = 'BOOKING',
    ) {
      await db.insert(slotClaims).values({
        tenantId: context.tenantId,
        bookingId: id,
        resourceId: booking.resourceId,
        kind,
        startAt: sql`${start}::timestamptz`,
        endAt: new Date(Date.parse(start) + 30 * 60_000),
        status: closedAt ? 'CLOSED' : 'ACTIVE',
        closedAt: closedAt ? new Date(closedAt) : null,
      });
    }

    describe('customer profile reads', () => {
      const profile = () =>
        moduleRef!.get<CustomerBookingProfileReader>(
          CUSTOMER_BOOKING_PROFILE_READER,
        );
      const customer = () =>
        moduleRef!.get<CustomerProfileReader>(CUSTOMER_PROFILE_READER);
      const input = ({ context, booking }: Fixture) => ({
        tenantId: context.tenantId,
        customerId: booking.customerId,
      });
      const visited = '2020-06-10T18:00:00.000Z';
      const newer = '2020-06-10T19:00:00.000Z';
      const closed = '2020-06-10T20:00:00.000Z';

      async function visit(
        data: Fixture,
        suffix: string,
        start: string,
        attendeeName?: string,
      ) {
        const id = bookingId(suffix);
        await insertBooking(data, id, 'COMPLETED', {
          attendeeName,
          blockedException: true,
        });
        await insertClaim(data, id, start, closed);
      }

      async function secondPair(data: Fixture, active = true) {
        const serviceId = randomUUID();
        const resourceId = randomUUID();
        await db.insert(services).values({
          id: serviceId,
          tenantId: data.context.tenantId,
          name: 'Court session',
          duration: 30,
          price: '7500.00',
          isActive: active,
        });
        await db.insert(resources).values({
          id: resourceId,
          tenantId: data.context.tenantId,
          name: 'Court',
          kind: 'PHYSICAL',
          isActive: active,
        });
        return { ...data, booking: { ...data.booking, serviceId, resourceId } };
      }

      it('reads only the tenant customer name and registration time', async () => {
        const own = await fixture();
        const other = await fixture();
        const createdAt = new Date('2019-04-02T14:12:10.123Z');
        await db
          .update(customers)
          .set({ phone: '+5491100000921', createdAt })
          .where(eq(customers.id, own.booking.customerId));
        await db
          .update(customers)
          .set({ phone: '+5491100000921' })
          .where(eq(customers.id, other.booking.customerId));

        expect(await customer().readCustomerProfile(input(own))).toEqual({
          fullName: 'Customer',
          createdAt: createdAt.toISOString(),
        });
        expect(
          await customer().readCustomerProfile({
            ...input(other),
            customerId: own.booking.customerId,
          }),
        ).toBeNull();
      });

      it('counts only completed visits of the verified customer and keeps guest bookings upcoming', async () => {
        const own = await fixture();
        const other = await fixture();
        const local = await fixture();
        const localCustomerId = randomUUID();
        await db.insert(customers).values({
          id: localCustomerId,
          tenantId: own.context.tenantId,
          fullName: 'Other local customer',
        });
        await visit(own, '80', visited);
        await visit(own, '81', newer, 'Past guest');
        await visit(other, '82', newer);
        await visit(
          { ...own, booking: { ...own.booking, customerId: localCustomerId } },
          '83',
          newer,
        );
        const noShow = bookingId('84');
        await insertBooking(own, noShow, 'NO_SHOW');
        await insertClaim(own, noShow, newer, closed);
        const guest = bookingId('85');
        await insertBooking(own, guest, 'CONFIRMED', {
          attendeeName: 'Future guest',
          attendeePhone: '+5491100000922',
          blockedException: true,
        });
        await insertClaim(own, guest, at);
        const foreignUpcoming = bookingId('86');
        await insertBooking(other, foreignUpcoming, 'CONFIRMED');
        await insertClaim(other, foreignUpcoming, at);

        expect(await profile().readCustomerBookingProfile(input(own))).toEqual({
          completedCount: 1,
          lastVisitAt: visited,
          mostFrequentService: { id: own.booking.serviceId, name: 'Haircut' },
          mostFrequentResource: {
            id: own.booking.resourceId,
            name: 'Chair',
            kind: 'PROFESSIONAL',
          },
          upcomingBookings: [
            {
              id: guest,
              serviceName: 'Haircut',
              resourceName: 'Chair',
              startAt: at,
              endAt: '2031-06-10T18:30:00.000Z',
              attendeeName: 'Future guest',
              status: 'CONFIRMED',
            },
          ],
        });

        const empty = {
          completedCount: 0,
          lastVisitAt: null,
          mostFrequentService: null,
          mostFrequentResource: null,
          upcomingBookings: [],
        };
        expect(
          await profile().readCustomerBookingProfile(input(local)),
        ).toEqual(empty);
        expect(
          await profile().readCustomerBookingProfile({
            ...input(other),
            customerId: own.booking.customerId,
          }),
        ).toEqual(empty);
      });

      it('applies active general scope and explicitly restricted scope to both reads', async () => {
        const own = await fixture();
        const inactive = await secondPair(own, false);
        await visit(own, '87', visited);
        await visit(inactive, '88', newer);
        const outside = bookingId('89');
        await insertBooking(inactive, outside, 'CONFIRMED');
        await insertClaim(inactive, outside, at);

        const general = await profile().readCustomerBookingProfile(input(own));
        expect(general).toMatchObject({
          completedCount: 1,
          lastVisitAt: visited,
          upcomingBookings: [],
        });
        const restricted = await profile().readCustomerBookingProfile({
          ...input(own),
          resourceIds: [inactive.booking.resourceId],
        });
        expect(restricted).toMatchObject({
          completedCount: 1,
          lastVisitAt: newer,
          mostFrequentResource: {
            id: inactive.booking.resourceId,
            name: 'Court',
            kind: 'PHYSICAL',
          },
          upcomingBookings: [{ id: outside }],
        });
        expect(
          await profile().readCustomerBookingProfile({
            ...input(own),
            resourceIds: [],
          }),
        ).toEqual({
          completedCount: 0,
          lastVisitAt: null,
          mostFrequentService: null,
          mostFrequentResource: null,
          upcomingBookings: [],
        });
      });

      it('breaks equal frequencies by latest visit time and then by UUID', async () => {
        const own = await fixture();
        const court = await secondPair(own);
        await visit(own, '93', visited);
        await visit(court, '94', newer);

        const latest = await profile().readCustomerBookingProfile(input(own));
        expect(latest).toMatchObject({
          completedCount: 2,
          lastVisitAt: newer,
          mostFrequentService: { id: court.booking.serviceId },
          mostFrequentResource: {
            id: court.booking.resourceId,
            kind: 'PHYSICAL',
          },
        });

        await visit(own, '95', newer);
        await visit(court, '96', visited);
        const tied = await profile().readCustomerBookingProfile(input(own));
        expect(tied).toMatchObject({
          completedCount: 4,
          lastVisitAt: newer,
          mostFrequentService: {
            id: [own.booking.serviceId, court.booking.serviceId].sort()[0],
          },
          mostFrequentResource: {
            id: [own.booking.resourceId, court.booking.resourceId].sort()[0],
          },
        });

        await visit(own, '97', visited);
        const frequent = await profile().readCustomerBookingProfile(input(own));
        expect(frequent).toMatchObject({
          completedCount: 5,
          mostFrequentService: { id: own.booking.serviceId },
          mostFrequentResource: { id: own.booking.resourceId },
        });
      });
    });

    describe('requester-owned bookings', () => {
      const ownReads = () =>
        moduleRef!.get<OwnBookingsReader>(OWN_BOOKINGS_READER);
      const requester = ({ context, booking }: Fixture) => ({
        tenantId: context.tenantId,
        customerId: booking.customerId,
      });
      const now = '2031-06-10T16:00:00.000Z';

      it('isolates tenants and customers even when customer phones match across tenants', async () => {
        const own = await fixture();
        const foreign = await fixture();
        const unrelatedCustomer = randomUUID();
        const phone = '+5491100000092';

        await db
          .update(customers)
          .set({ phone })
          .where(eq(customers.id, own.booking.customerId));
        await db
          .update(customers)
          .set({ phone })
          .where(eq(customers.id, foreign.booking.customerId));
        await db.insert(customers).values({
          id: unrelatedCustomer,
          tenantId: own.context.tenantId,
          fullName: 'Other local customer',
        });

        const ownId = bookingId('61');
        const localId = bookingId('62');
        const foreignId = bookingId('63');
        await insertBooking(own, ownId, 'CONFIRMED');
        await insertClaim(own, ownId, at);
        await insertBooking(
          {
            ...own,
            booking: { ...own.booking, customerId: unrelatedCustomer },
          },
          localId,
          'CONFIRMED',
        );
        await insertClaim(own, localId, late);
        await insertBooking(foreign, foreignId, 'CONFIRMED');
        await insertClaim(foreign, foreignId, at);

        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
        try {
          const result = await ownReads().listOwnBookings(requester(own));
          expect(result.items.map(({ id }) => id)).toEqual([ownId]);
          const otherResult = await ownReads().listOwnBookings(
            requester(foreign),
          );
          expect(otherResult.items.map(({ id }) => id)).toEqual([foreignId]);
          expect(
            await ownReads().listOwnBookings({
              ...requester(own),
              customerId: foreign.booking.customerId,
            }),
          ).toEqual({ items: [] });
        } finally {
          clock.mockRestore();
        }
      });

      it('uses the current booking claim and includes only future manageable states in scope', async () => {
        const own = await fixture();
        const otherResourceId = randomUUID();
        await db.insert(resources).values({
          id: otherResourceId,
          tenantId: own.context.tenantId,
          name: 'Other chair',
          kind: 'PROFESSIONAL',
        });
        const otherResource = {
          ...own,
          booking: { ...own.booking, resourceId: otherResourceId },
        };

        const held = bookingId('64');
        const pending = bookingId('65');
        const confirmed = bookingId('66');
        const outOfScope = bookingId('67');
        await insertBooking(own, held, 'HOLD');
        await insertClaim(own, held, early);
        await insertBooking(own, pending, 'PENDING_PAYMENT_REVIEW');
        await insertClaim(own, pending, at);
        await insertBooking(own, confirmed, 'CONFIRMED');
        await insertClaim(own, confirmed, late);
        await insertBooking(own, outOfScope, 'CONFIRMED');
        await insertClaim(own, outOfScope, early, now);
        await insertClaim(otherResource, outOfScope, at);

        for (const [id, start] of [
          [bookingId('68'), '2031-06-10T15:00:00.000Z'],
          [bookingId('69'), now],
        ] as const) {
          await insertBooking(own, id, 'CONFIRMED');
          await insertClaim(own, id, start);
        }
        for (const [suffix, status] of [
          ['70', 'COMPLETED'],
          ['71', 'NO_SHOW'],
          ['72', 'CANCELLED'],
          ['73', 'EXPIRED'],
        ] as const) {
          const id = bookingId(suffix);
          await insertBooking(own, id, status);
          await insertClaim(own, id, late, now);
        }

        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
        try {
          const input = requester(own);
          const general = await ownReads().listOwnBookings(input);
          expect(general.items.map(({ id, status }) => [id, status])).toEqual([
            [held, 'HOLD'],
            [pending, 'PENDING_PAYMENT_REVIEW'],
            [outOfScope, 'CONFIRMED'],
            [confirmed, 'CONFIRMED'],
          ]);
          const restricted = await ownReads().listOwnBookings({
            ...input,
            resourceIds: [own.booking.resourceId],
          });
          expect(restricted.items.map(({ id }) => id)).toEqual([
            held,
            pending,
            confirmed,
          ]);
          expect(
            await ownReads().listOwnBookings({ ...input, resourceIds: [] }),
          ).toEqual({ items: [] });
        } finally {
          clock.mockRestore();
        }
      });

      it('projects only I8 customer fields and resolves names for existing bookings on inactive catalog entries', async () => {
        const own = await fixture();
        const id = bookingId('74');
        await insertBooking(own, id, 'CONFIRMED', {
          attendeeName: 'Guest',
          attendeePhone: '+5491100000093',
          blockedException: true,
        });
        await insertClaim(own, id, at);
        const blankAttendeeId = bookingId('75');
        await insertBooking(own, blankAttendeeId, 'CONFIRMED', {
          attendeeName: '   ',
        });
        await insertClaim(own, blankAttendeeId, late);
        await db
          .update(services)
          .set({ isActive: false })
          .where(eq(services.id, own.booking.serviceId));
        await db
          .update(resources)
          .set({ isActive: false })
          .where(eq(resources.id, own.booking.resourceId));

        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
        try {
          const output: ListOwnBookingsOutput =
            await ownReads().listOwnBookings(requester(own));
          expect(projectOwnBookings(output)).toEqual(output);
          expect(output).toEqual({
            items: [
              {
                id,
                status: 'CONFIRMED',
                serviceName: 'Haircut',
                resourceName: 'Chair',
                attendeeName: 'Guest',
                startAt: at,
                endAt: '2031-06-10T18:30:00.000Z',
              },
              {
                id: blankAttendeeId,
                status: 'CONFIRMED',
                serviceName: 'Haircut',
                resourceName: 'Chair',
                startAt: late,
                endAt: '2031-06-10T19:30:00.000Z',
              },
            ],
          });
        } finally {
          clock.mockRestore();
        }
      });
    });

    it('selects the current claim, or the latest closed booking claim for history', async () => {
      const data = await fixture();
      const foreign = await fixture();
      const current = bookingId('01');
      const history = bookingId('02');
      await insertBooking(data, current, 'CONFIRMED');
      await insertClaim(data, current, early, at);
      await insertClaim(data, current, at);
      await insertBooking(data, history, 'COMPLETED');
      await insertClaim(data, history, early, at);
      await insertClaim(data, history, late, '2031-06-10T20:00:00.000Z');
      await insertClaim(
        data,
        history,
        '2031-06-10T19:30:00.000Z',
        undefined,
        'PRIVATE_REMAINDER',
      );

      expect(await reads().get(data.context, current)).toMatchObject({
        id: current,
        customerId: data.booking.customerId,
        startAt: new Date(at),
      });
      expect(await reads().get(data.context, history)).toMatchObject({
        id: history,
        resourceId: data.booking.resourceId,
        startAt: new Date(late),
      });
      expect(await reads().get(foreign.context, current)).toBeNull();
      expect(
        (await reads().list(data.context, query({ to: at }))).items,
      ).toEqual([]);
    });

    it('seeks by timestamp and UUID both ways, scopes filters and rejects mismatched cursors', async () => {
      const data = await fixture();
      const foreign = await fixture();
      const ids = ['11', '12', '13'].map(bookingId);
      await insertBooking(data, ids[0]!, 'CANCELLED');
      await insertClaim(data, ids[0]!, at, late);
      await insertBooking(data, ids[1]!, 'EXPIRED');
      await insertClaim(data, ids[1]!, at, late);
      await insertBooking(data, ids[2]!, 'CONFIRMED');
      await insertClaim(data, ids[2]!, late);
      const foreignId = bookingId('14');
      await insertBooking(foreign, foreignId, 'CONFIRMED');
      await insertClaim(foreign, foreignId, at);

      for (const sort of ['startAt', '-startAt']) {
        const filters = { sort, limit: '1' };
        const seen: string[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 3; page++) {
          const result = await reads().list(
            data.context,
            query({ ...filters, cursor }),
          );
          expect(result.items).toHaveLength(1);
          seen.push(result.items[0]!.id);
          if (page === 0) {
            expect(result.nextCursor).toBeTruthy();
            await expect(
              reads().list(
                foreign.context,
                query({ ...filters, cursor: result.nextCursor }),
              ),
            ).rejects.toBeInstanceOf(InvalidBookingCursorError);
            await expect(
              reads().list(
                data.context,
                query({
                  ...filters,
                  status: 'CONFIRMED',
                  cursor: result.nextCursor,
                }),
              ),
            ).rejects.toBeInstanceOf(InvalidBookingCursorError);
            await expect(
              reads().list(
                data.context,
                query({
                  sort: sort === 'startAt' ? '-startAt' : 'startAt',
                  cursor: result.nextCursor,
                }),
              ),
            ).rejects.toBeInstanceOf(InvalidBookingCursorError);
          }
          cursor = result.nextCursor ?? undefined;
        }
        expect(cursor).toBeUndefined();
        expect(seen).toEqual(sort === 'startAt' ? ids : [...ids].reverse());
      }

      const filtered = await reads().list(
        data.context,
        query({
          customerId: data.booking.customerId,
          status: ['CANCELLED', 'EXPIRED'],
          from: at,
          to: late,
        }),
      );
      expect(filtered.items.map(({ id }) => id)).toEqual(ids.slice(0, 2));
      expect(filtered.nextCursor).toBeNull();
      expect(
        (
          await reads().list(
            data.context,
            query({ customerId: foreign.booking.customerId }),
          )
        ).items,
      ).toEqual([]);
      await expect(
        reads().list(data.context, query({ cursor: 'invalid!' })),
      ).rejects.toBeInstanceOf(InvalidBookingCursorError);
    });

    it('preserves database timestamp precision when seeking after a row', async () => {
      const data = await fixture();
      const first = bookingId('19');
      const second = bookingId('18');
      await insertBooking(data, first, 'CANCELLED');
      await insertBooking(data, second, 'EXPIRED');
      await insertClaim(data, first, '2031-06-10T18:00:00.000001Z', late);
      await insertClaim(data, second, '2031-06-10T18:00:00.000002Z', late);

      const page = await reads().list(data.context, query({ limit: '1' }));
      expect(page.items.map(({ id }) => id)).toEqual([first]);
      const next = await reads().list(
        data.context,
        query({ limit: '1', cursor: page.nextCursor }),
      );
      expect(next.items.map(({ id }) => id)).toEqual([second]);
      expect(next.nextCursor).toBeNull();
    });

    it('selects current occupying and terminal rows that overlap the agenda range', async () => {
      const data = await fixture();
      const other = await fixture();
      const scheduled = bookingId('21');
      const terminal = bookingId('22');
      const cancelled = bookingId('23');
      await insertBooking(data, scheduled, 'CONFIRMED');
      await insertClaim(data, scheduled, at);
      await insertBooking(data, terminal, 'COMPLETED');
      await insertClaim(data, terminal, early, at);
      await insertBooking(data, cancelled, 'CANCELLED');
      await insertClaim(data, cancelled, early, at);

      const scope = {
        resourceIds: [data.booking.resourceId, other.booking.resourceId],
        from: new Date('2031-06-10T17:15:00Z'),
        to: new Date('2031-06-10T18:15:00Z'),
      };
      expect(
        (await reads().listForAgenda(data.context, scope)).map(({ id }) => id),
      ).toEqual([terminal, scheduled]);
      expect(await reads().listForAgenda(other.context, scope)).toEqual([]);
      expect(
        await reads().listForAgenda(data.context, {
          ...scope,
          resourceIds: [],
        }),
      ).toEqual([]);
      expect(
        await reads().listForAgenda(data.context, {
          ...scope,
          from: new Date('2031-06-10T17:30:00Z'),
          to: new Date(at),
        }),
      ).toEqual([]);
    });

    it('returns history by occurrence with membership and reason, and hides foreign parents', async () => {
      const data = await fixture();
      const other = await fixture();
      const { context } = data;
      const id = bookingId('31');
      await insertBooking(data, id, 'CANCELLED');
      await insertClaim(data, id, at, late);
      const first = bookingId('33');
      const last = bookingId('32');
      await db.insert(bookingEvents).values([
        {
          id: last,
          tenantId: context.tenantId,
          bookingId: id,
          eventType: 'CANCELLED',
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          fromStatus: 'CONFIRMED',
          toStatus: 'CANCELLED',
          occurredAt: new Date(at),
          reason: 'CUSTOMER_REQUEST',
          lateChangeKind: 'LATE_CANCELLATION',
        },
        {
          id: first,
          tenantId: context.tenantId,
          bookingId: id,
          eventType: 'CREATED',
          actorKind: 'SYSTEM',
          toStatus: 'CONFIRMED',
          occurredAt: new Date(early),
        },
      ]);

      const result = await reads().listEvents(context, id);
      expect(result?.map(({ id }) => id)).toEqual([first, last]);
      expect(result?.[1]).toMatchObject({
        actorMembershipId: context.actor.membershipId,
        reason: 'CUSTOMER_REQUEST',
        lateChangeKind: 'LATE_CANCELLATION',
        occurredAt: at,
      });
      expect(await reads().listEvents(other.context, id)).toBeNull();
      expect(
        await reads().listEvents(context, other.context.tenantId),
      ).toBeNull();

      const missingHistory = bookingId('34');
      await insertBooking(data, missingHistory, 'EXPIRED');
      await expect(reads().listEvents(context, missingHistory)).rejects.toThrow(
        'Booking history is empty',
      );
    });
  });

  describe('RES-04b booking outcomes', () => {
    const repository = new DrizzleBookingOutcomeRepository();
    const grants = new FakePermissionChecker([
      'bookings.record_outcome',
      'bookings.correct_outcome',
    ]);
    const start = '2031-06-10T18:00:00Z';
    const grace = '2031-06-10T18:15:00Z';
    const commands = (at: string, transactions = runner) =>
      new BookingOutcomes(grants, transactions, repository, () => new Date(at));
    const cancellation = (transactions = runner) =>
      new CancelBooking(
        new FakePermissionChecker(['bookings.cancel']),
        transactions,
        new DrizzleBookingCancellationRepository(observer),
        async () => false,
        () => new Date(start),
      );
    const operationalCancellation = {
      cause: 'BUSINESS_OPERATIONAL',
      reason: 'Service unavailable',
    } as const;

    it.each([
      ['COMPLETED', '2031-06-10T17:59:59.999Z', start],
      ['NO_SHOW', '2031-06-10T18:14:59.999Z', grace],
    ] as const)(
      'records %s exactly at its boundary and keeps the remainder private',
      async (outcome, before, at) => {
        const data = await fixture();
        const id = await create(data);
        const initial = await bookingState(data);
        await expect(
          commands(before).recordOutcome(data.context, id, { outcome }),
        ).rejects.toMatchObject({ reason: 'too_early_for_outcome' });
        expect(await bookingState(data)).toEqual(initial);

        await commands(at).recordOutcome(data.context, id, { outcome });
        const { records, claims, events } = await bookingState(data);
        expect(records).toMatchObject([
          { id, status: outcome, updatedAt: new Date(at) },
        ]);
        expect(claims).toEqual(
          expect.arrayContaining([
            {
              ...initial.claims[0],
              status: 'CLOSED',
              closedAt: new Date(at),
              closeReason: outcome,
            },
            expect.objectContaining({
              bookingId: id,
              resourceId: data.link.resourceId,
              kind: 'PRIVATE_REMAINDER',
              status: 'ACTIVE',
              startAt: new Date(at),
              endAt: data.booking.endAt,
            }),
          ]),
        );
        expect(claims).toHaveLength(2);
        expect(events).toContainEqual(
          expect.objectContaining({
            eventType: 'OUTCOME_RECORDED',
            fromStatus: 'CONFIRMED',
            toStatus: outcome,
            actorKind: 'MEMBER',
            actorMembershipId: data.context.actor.membershipId,
            occurredAt: new Date(at),
            reason: null,
          }),
        );
        const reads = moduleRef!.get<BookingReads>(BOOKING_READS);
        expect(await reads.get(data.context, id)).toMatchObject({
          startAt: data.booking.startAt,
          endAt: data.booking.endAt,
        });
        expect(await reads.listEvents(data.context, id)).toContainEqual(
          expect.objectContaining({ eventType: 'OUTCOME_RECORDED' }),
        );
        await expect(create(data)).rejects.toMatchObject({
          reason: 'slot_unavailable',
        });
      },
    );

    it.each([
      ['COMPLETED', '2031-06-10T18:30:00Z', 30],
      ['COMPLETED', '2031-06-10T18:30:00.001Z', 30],
      ['NO_SHOW', grace, 10],
    ] as const)(
      'records %s at %s with no remaining occupancy for a %s-minute turn',
      async (outcome, at, duration) => {
        const data = await fixture();
        await db
          .update(services)
          .set({ duration })
          .where(eq(services.id, data.link.serviceId));
        const id = await create(data);
        await commands(at).recordOutcome(data.context, id, { outcome });
        expect((await bookingState(data)).claims).toMatchObject([
          { kind: 'BOOKING', status: 'CLOSED' },
        ]);
      },
    );

    it('samples its clock after waiting for the booking row lock', async () => {
      const data = await fixture();
      const id = await create(data);
      const client = await observer.pool.connect();
      let now = new Date('2031-06-10T17:59:59.999Z');
      const command = new BookingOutcomes(
        grants,
        runner,
        repository,
        () => now,
      );
      await client.query('BEGIN');
      let done: Promise<PromiseSettledResult<void>[]> | undefined;
      try {
        await client.query('SELECT id FROM bookings WHERE id = $1 FOR UPDATE', [
          id,
        ]);
        done = Promise.allSettled([
          command.recordOutcome(data.context, id, { outcome: 'COMPLETED' }),
        ]);
        await waitForBlockedWriter();
        now = new Date(start);
      } finally {
        await client.query('ROLLBACK');
        client.release();
        await done;
      }
      expect(await done).toEqual([{ status: 'fulfilled', value: undefined }]);
    });

    it('admits only one of two simultaneous recordings', async () => {
      const data = await fixture();
      const id = await create(data);
      const [winner, loser] = await compete(
        (tx) =>
          commands(grace, tx).recordOutcome(data.context, id, {
            outcome: 'NO_SHOW',
          }),
        () =>
          commands(grace).recordOutcome(data.context, id, {
            outcome: 'COMPLETED',
          }),
      );
      expect(winner.status).toBe('fulfilled');
      expect(loser).toMatchObject({
        status: 'rejected',
        reason: { reason: 'state_changed' },
      });
      const state = await bookingState(data);
      expect(state.records).toMatchObject([{ status: 'NO_SHOW' }]);
      expect(
        state.events.filter(
          ({ eventType }) => eventType === 'OUTCOME_RECORDED',
        ),
      ).toHaveLength(1);
    });

    it.each(['outcome', 'cancellation'])(
      'serializes with operational cancellation winning order %s',
      async (first) => {
        const data = await fixture();
        const id = await create(data);
        const record = (tx = runner) =>
          commands(start, tx).recordOutcome(data.context, id, {
            outcome: 'COMPLETED',
          });
        const cancel = (tx = runner) =>
          cancellation(tx).executeCrm(
            data.context,
            id,
            operationalCancellation,
          );
        const [winner, loser] =
          first === 'outcome'
            ? await compete(record, cancel)
            : await compete(cancel, record);
        expect(winner.status).toBe('fulfilled');
        expect(loser).toMatchObject({
          status: 'rejected',
          reason: { reason: 'state_changed' },
        });
        const state = await bookingState(data);
        expect(state.records).toMatchObject([
          { status: first === 'outcome' ? 'COMPLETED' : 'CANCELLED' },
        ]);
        expect(state.events).toHaveLength(2);
        expect(
          state.claims.filter(({ status }) => status === 'ACTIVE'),
        ).toHaveLength(first === 'outcome' ? 1 : 0);
      },
    );

    it.each(['reschedule', 'outcome'])(
      'serializes outcome against the real reschedule command (%s first)',
      async (first) => {
        const data = await fixture();
        const id = await create(data);
        const destination = '2031-06-10T19:00:00Z';
        const record = (tx = runner) =>
          commands(start, tx).recordOutcome(data.context, id, {
            outcome: 'COMPLETED',
          });
        const move = (tx = runner) =>
          new RescheduleBooking(
            new FakePermissionChecker(['bookings.reschedule']),
            tx,
            new DrizzleBookingRescheduleRepository(
              new DrizzleBookingCancellationRepository(observer),
            ),
            claims,
            bookedPairPolicy,
            rescheduleDetail,
            async () => false,
            () => new Date('2031-06-10T08:00:00Z'),
          ).executeCrm(data.context, id, {
            cause: 'CUSTOMER_REQUEST',
            startAt: destination,
            acceptLateConsequence: true,
          });
        const [winner, loser] =
          first === 'reschedule'
            ? await compete(move, record)
            : await compete(record, move);
        expect(winner.status).toBe('fulfilled');
        expect(loser).toMatchObject({
          status: 'rejected',
          reason: {
            reason:
              first === 'reschedule'
                ? 'too_early_for_outcome'
                : 'state_changed',
          },
        });
        const state = await bookingState(data);
        expect(state.records).toMatchObject([
          { status: first === 'reschedule' ? 'CONFIRMED' : 'COMPLETED' },
        ]);
        expect(state.events).toHaveLength(2);
        expect(
          state.claims.filter(({ status }) => status === 'ACTIVE'),
        ).toMatchObject(
          first === 'reschedule'
            ? [{ startAt: new Date(destination), kind: 'BOOKING' }]
            : [{ startAt: data.booking.startAt, kind: 'PRIVATE_REMAINDER' }],
        );
      },
    );

    it('counts only current no-shows by requester and preserves an existing walk-in on both corrections', async () => {
      const data = await fixture({ closingTime: '18:00' });
      const foreign = await fixture();
      const { tenantId, actor } = data.context;
      const { customerId, serviceId, resourceId } = data.booking;
      const firstId = await create(data);
      const secondId = await create(
        startingAt(
          {
            ...data,
            booking: { ...data.booking, attendeeName: 'Different attendee' },
          },
          '2031-06-10T19:00:00Z',
        ),
      );
      const cancelled = await create(startingAt(data, '2031-06-10T20:00:00Z'));
      await cancellation().executeCrm(
        data.context,
        cancelled,
        operationalCancellation,
      );
      await db.insert(bookings).values({
        tenantId,
        customerId,
        serviceId,
        status: 'EXPIRED',
        origin: 'WHATSAPP',
        agreedPrice: '7500.00',
        collectionModeSnapshot: 'ALL_PROFESSIONAL',
        noticeSnapshot: 0,
      });
      const read = moduleRef!.get<BookingNoShowCounts>(BOOKING_NO_SHOW_COUNTS);
      const count = () => read.countNoShows(tenantId, customerId);
      expect(await count()).toBe(0);
      await expect(
        commands(grace).recordOutcome(foreign.context, firstId, {
          outcome: 'NO_SHOW',
        }),
      ).rejects.toMatchObject({ reason: 'not_found' });
      await commands(grace).recordOutcome(data.context, firstId, {
        outcome: 'NO_SHOW',
      });
      await commands('2031-06-10T19:15:00Z').recordOutcome(
        data.context,
        secondId,
        { outcome: 'NO_SHOW' },
      );
      expect(await count()).toBe(2);
      expect(
        await read.countNoShows(foreign.context.tenantId, customerId),
      ).toBe(0);

      // Seed the state left by future walk-in reuse: a separate BOOKING and a private tail.
      const split = new Date('2031-06-10T19:25:00Z');
      const walkInStart = new Date('2031-06-10T19:15:00Z');
      await runner.runInTenant(tenantId, async (scope) => {
        const tx = tenantTransactionOf(scope, tenantId);
        await tx
          .update(slotClaims)
          .set({
            status: 'CLOSED',
            closedAt: walkInStart,
            closeReason: 'REUSED',
          })
          .where(
            and(
              eq(slotClaims.tenantId, tenantId),
              eq(slotClaims.bookingId, secondId),
              eq(slotClaims.kind, 'PRIVATE_REMAINDER'),
              eq(slotClaims.status, 'ACTIVE'),
            ),
          );
        const walkInId = await bookingRepository.insertConfirmedCrmBooking(
          scope,
          {
            tenantId,
            customerId,
            serviceId,
            agreedPrice: '7500.00',
            collectionModeSnapshot: 'ALL_PROFESSIONAL',
            createdByMembershipId: actor.membershipId,
            blockedException: false,
            noticeSnapshot: 0,
            depositRefundPolicySnapshot: 'NO_MONEY_BACK',
          },
        );
        await bookingRepository.insertBookingClaim(scope, {
          tenantId,
          bookingId: walkInId,
          customerId,
          serviceId,
          resourceId,
          startAt: walkInStart,
          endAt: split,
        });
        await bookingRepository.appendBookingCreated(scope, {
          tenantId,
          bookingId: walkInId,
          actorMembershipId: actor.membershipId,
        });
        await tx.insert(slotClaims).values({
          tenantId,
          bookingId: secondId,
          resourceId,
          kind: 'PRIVATE_REMAINDER',
          startAt: split,
          endAt: new Date('2031-06-10T19:30:00Z'),
        });
      });
      const before = await bookingState(data);
      const correct = commands('2031-06-10T19:26:00Z');
      await correct.correctOutcome(data.context, secondId, {
        outcome: 'COMPLETED',
        reason: 'Attendee verified',
      });
      expect(await count()).toBe(1);
      await expect(
        correct.correctOutcome(data.context, secondId, {
          outcome: 'COMPLETED',
          reason: 'Old tab',
        }),
      ).rejects.toMatchObject({ reason: 'state_changed' });
      await correct.correctOutcome(data.context, secondId, {
        outcome: 'NO_SHOW',
        reason: 'Confirmed absence',
      });
      expect(await count()).toBe(2);
      const after = await bookingState(data);
      expect(after.claims).toEqual(expect.arrayContaining(before.claims));
      expect(after.claims).toHaveLength(before.claims.length);
      expect(after.records.filter(({ id }) => id !== secondId)).toEqual(
        before.records.filter(({ id }) => id !== secondId),
      );
      expect(
        after.events.filter(
          ({ eventType }) => eventType === 'OUTCOME_CORRECTED',
        ),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            fromStatus: 'NO_SHOW',
            toStatus: 'COMPLETED',
            reason: 'Attendee verified',
            actorMembershipId: actor.membershipId,
          }),
          expect.objectContaining({
            fromStatus: 'COMPLETED',
            toStatus: 'NO_SHOW',
            reason: 'Confirmed absence',
            actorMembershipId: actor.membershipId,
          }),
        ]),
      );
      expect(after.events).toHaveLength(before.events.length + 2);
    });

    it('applies the destination guard to a correction', async () => {
      const data = await fixture();
      const id = await create(data);
      await commands(start).recordOutcome(data.context, id, {
        outcome: 'COMPLETED',
      });
      const recorded = await bookingState(data);
      await expect(
        commands('2031-06-10T18:14:59.999Z').correctOutcome(data.context, id, {
          outcome: 'NO_SHOW',
          reason: 'Confirmed absence',
        }),
      ).rejects.toMatchObject({ reason: 'too_early_for_outcome' });
      expect(await bookingState(data)).toEqual(recorded);
      await commands(grace).correctOutcome(data.context, id, {
        outcome: 'NO_SHOW',
        reason: 'Confirmed absence',
      });
      expect((await bookingState(data)).records).toMatchObject([
        { status: 'NO_SHOW' },
      ]);
    });

    it('records only one of two concurrent corrections to the same destination', async () => {
      const data = await fixture();
      const id = await create(data);
      await commands(grace).recordOutcome(data.context, id, {
        outcome: 'NO_SHOW',
      });
      const before = await bookingState(data);
      const correct = (tx = runner) =>
        commands(grace, tx).correctOutcome(data.context, id, {
          outcome: 'COMPLETED',
          reason: 'Attendance verified',
        });
      const [winner, loser] = await compete(correct, correct);
      expect(winner.status).toBe('fulfilled');
      expect(loser).toMatchObject({
        status: 'rejected',
        reason: { reason: 'state_changed' },
      });
      const after = await bookingState(data);
      expect(after.records).toMatchObject([{ status: 'COMPLETED' }]);
      expect(after.events).toHaveLength(before.events.length + 1);
      expect(after.claims).toEqual(before.claims);
    });

    it('rolls back outcome and remainder creation when writing the event fails', async () => {
      const data = await fixture();
      const id = await create(data);
      const before = await bookingState(data);
      const nonMember = memberContext({
        tenantId: data.context.tenantId,
        membershipId: randomUUID(),
      });
      await expect(
        commands(grace).recordOutcome(nonMember, id, { outcome: 'NO_SHOW' }),
      ).rejects.toMatchObject({ cause: { code: '23503' } });
      expect(await bookingState(data)).toEqual(before);
      await commands(grace).recordOutcome(data.context, id, {
        outcome: 'NO_SHOW',
      });
      const recorded = await bookingState(data);
      await expect(
        commands(grace).correctOutcome(nonMember, id, {
          outcome: 'COMPLETED',
          reason: 'Attendance verified',
        }),
      ).rejects.toMatchObject({ cause: { code: '23503' } });
      expect(await bookingState(data)).toEqual(recorded);
    });

    it('preserves a remainder end stored at sub-millisecond precision', async () => {
      const data = await fixture();
      const { resourceId, startAt, endAt, ...terms } = data.booking;
      const { tenantId } = data.context;
      const id = randomUUID();
      await db.insert(bookings).values({
        ...terms,
        id,
        tenantId,
        status: 'CONFIRMED',
        origin: 'CRM',
        noticeSnapshot: 0,
        createdByMembershipId: data.context.actor.membershipId,
      });
      await db.insert(slotClaims).values({
        tenantId,
        bookingId: id,
        resourceId,
        startAt: sql`${startAt.toISOString()}::timestamptz + interval '1 microsecond'`,
        endAt: sql`${endAt.toISOString()}::timestamptz + interval '1 microsecond'`,
      });

      await expect(
        commands(start).recordOutcome(data.context, id, {
          outcome: 'COMPLETED',
        }),
      ).rejects.toMatchObject({ reason: 'too_early_for_outcome' });
      await commands(endAt.toISOString()).recordOutcome(data.context, id, {
        outcome: 'COMPLETED',
      });
      const { rows } = await observer.pool.query<{ duration: string }>(
        "SELECT (end_at - start_at)::text AS duration FROM slot_claims WHERE booking_id = $1 AND kind = 'PRIVATE_REMAINDER'",
        [id],
      );
      expect(rows).toEqual([{ duration: '00:00:00.000001' }]);
    });

    describe('remainder walk-ins', () => {
      const canBook = new FakePermissionChecker(['bookings.create']);
      const bookingAt = '2031-06-10T18:15:00Z';
      const restrictions = new Map<string, BookingCustomerRestriction>();
      const customerPort = new DrizzleCrmBookingCustomers(
        async (_scope, _tenantId, customerId) =>
          restrictions.get(customerId) ?? 'NONE',
      );

      const reuse = (
        transactions = runner,
        read = async (
          scope: TransactionScope,
          tenantId: string,
          bookingId: string,
        ) => (await rescheduleDetail.read(scope, tenantId, bookingId)).booking,
      ) =>
        new CreateRemainderWalkIn(
          canBook,
          transactions,
          customerPort,
          new DrizzlePrivateRemainder(
            new DrizzleBookingCancellationRepository(observer),
            () => new Date(bookingAt),
          ),
          new CreatePreparedCrmBooking(
            canBook,
            transactions,
            occupancy,
            claims,
          ),
          async (scope, tenantId) => {
            const [tenant] = await tenantTransactionOf(scope, tenantId)
              .select({ mode: tenants.collectionMode })
              .from(tenants)
              .where(eq(tenants.id, tenantId));
            return tenant.mode;
          },
          read,
        );

      async function remainder(
        duration = 15,
        outcome: 'COMPLETED' | 'NO_SHOW' = 'NO_SHOW',
      ) {
        const data = await fixture();
        const setDuration = (minutes: number) =>
          db
            .update(services)
            .set({ duration: minutes })
            .where(eq(services.id, data.link.serviceId));
        await setDuration(60);
        const source = await create(data);
        await commands(bookingAt).recordOutcome(data.context, source, {
          outcome,
        });
        await setDuration(duration);
        const input = (startAt: string): RemainderWalkInRequest => ({
          customer: { customerId: data.booking.customerId },
          serviceId: data.link.serviceId,
          startAt: `2031-06-10T${startAt}:00Z`,
        });
        return { data, source, input };
      }

      async function activeFragments(data: Fixture, source: string) {
        const { claims } = await bookingState(data);
        return claims
          .filter(
            (claim) =>
              claim.status === 'ACTIVE' && claim.kind === 'PRIVATE_REMAINDER',
          )
          .sort((a, b) => a.startAt.getTime() - b.startAt.getTime())
          .map(({ bookingId, resourceId, startAt, endAt }) => {
            expect(bookingId).toBe(source);
            expect(resourceId).toBe(data.link.resourceId);
            return [
              startAt.toISOString().slice(11, 16),
              endAt.toISOString().slice(11, 16),
            ];
          });
      }

      it.each([
        { start: '18:15', duration: 45, fragments: [] },
        { start: '18:15', duration: 15, fragments: [['18:30', '19:00']] },
        { start: '18:45', duration: 15, fragments: [['18:15', '18:45']] },
        {
          start: '18:30',
          duration: 15,
          fragments: [
            ['18:15', '18:30'],
            ['18:45', '19:00'],
          ],
        },
      ])(
        'creates the walk-in at $start for $duration minutes and preserves leftover fragments',
        async ({ start, duration, fragments }) => {
          const { data, source, input } = await remainder(
            duration,
            start === '18:45' ? 'COMPLETED' : 'NO_SHOW',
          );
          const result = await reuse().execute(
            data.context,
            source,
            input(start),
          );
          expect(result.booking).toMatchObject({
            status: 'CONFIRMED',
            origin: 'CRM',
            resource: { id: data.link.resourceId },
            agreedPrice: '7500.00',
          });
          expect(result.booking.id).not.toBe(source);
          expect(await activeFragments(data, source)).toEqual(fragments);
          const state = await bookingState(data);
          expect(
            state.claims.filter(
              (claim) =>
                claim.status === 'CLOSED' && claim.bookingId === source,
            ),
          ).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ kind: 'BOOKING' }),
              expect.objectContaining({
                kind: 'PRIVATE_REMAINDER',
                closeReason: 'REMAINDER_REUSED',
              }),
            ]),
          );
          expect(state.events).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                bookingId: source,
                eventType: 'REMAINDER_REUSED',
                actorMembershipId: data.context.actor.membershipId,
              }),
              expect.objectContaining({
                bookingId: result.booking.id,
                eventType: 'CREATED',
                actorMembershipId: data.context.actor.membershipId,
              }),
            ]),
          );
        },
      );

      it('rejects ranges outside or crossing the fragment and rolls back provisional customer creation', async () => {
        const { data, source, input } = await remainder();
        const before = await bookingState(data);
        for (const start of ['18:10', '18:50', '19:00']) {
          await expect(
            reuse().execute(data.context, source, {
              ...input(start),
              customer: { newCustomer: { fullName: 'Walk-in' } },
            }),
          ).rejects.toMatchObject({ reason: 'not_in_private_remainder' });
        }
        expect(await bookingState(data)).toEqual(before);
        expect(
          await db
            .select()
            .from(customers)
            .where(eq(customers.tenantId, data.context.tenantId)),
        ).toHaveLength(1);
      });

      it.each([
        [
          '18:25',
          'rejected',
          [
            ['18:15', '18:25'],
            ['18:40', '19:00'],
          ],
        ],
        [
          '18:40',
          'fulfilled',
          [
            ['18:15', '18:25'],
            ['18:55', '19:00'],
          ],
        ],
      ] as const)(
        'serializes two requests when the second starts at %s',
        async (secondStart, result, fragments) => {
          const { data, source, input } = await remainder();
          const [first, second] = await compete(
            (tx) => reuse(tx).execute(data.context, source, input('18:25')),
            () => reuse().execute(data.context, source, input(secondStart)),
          );
          expect(first.status).toBe('fulfilled');
          expect(second.status).toBe(result);
          if (result === 'rejected') {
            expect(second).toMatchObject({
              reason: { reason: 'not_in_private_remainder' },
            });
          }
          expect(await activeFragments(data, source)).toEqual(fragments);
          const { claims } = await bookingState(data);
          expect(
            claims.filter(
              (claim) => claim.status === 'ACTIVE' && claim.kind === 'BOOKING',
            ),
          ).toHaveLength(result === 'fulfilled' ? 2 : 1);
        },
      );

      it.each(['correction first', 'walk-in first'])(
        'preserves the walk-in with concurrent outcome correction (%s)',
        async (order) => {
          const { data, source, input } = await remainder();
          const correct = (tx = runner) =>
            commands(bookingAt, tx).correctOutcome(data.context, source, {
              outcome: 'COMPLETED',
              reason: 'Attendance confirmed',
            });
          const walkIn = (tx = runner) =>
            reuse(tx).execute(data.context, source, input('18:30'));
          const settled =
            order === 'correction first'
              ? await compete(correct, walkIn)
              : await compete(walkIn, correct);
          expect(settled.map(({ status }) => status)).toEqual([
            'fulfilled',
            'fulfilled',
          ]);
          const { records, claims } = await bookingState(data);
          expect(records).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: source, status: 'COMPLETED' }),
              expect.objectContaining({ status: 'CONFIRMED', origin: 'CRM' }),
            ]),
          );
          expect(
            claims.filter(
              (claim) => claim.status === 'ACTIVE' && claim.kind === 'BOOKING',
            ),
          ).toHaveLength(1);
          expect(await activeFragments(data, source)).toEqual([
            ['18:15', '18:30'],
            ['18:45', '19:00'],
          ]);
        },
      );

      it('returns not_in_private_remainder for a terminal booking with no occupancy history', async () => {
        const { data, input } = await remainder();
        const id = randomUUID();
        await db.insert(bookings).values({
          id,
          tenantId: data.context.tenantId,
          customerId: data.booking.customerId,
          serviceId: data.booking.serviceId,
          status: 'COMPLETED',
          origin: 'CRM',
          agreedPrice: data.booking.agreedPrice,
          collectionModeSnapshot: data.booking.collectionModeSnapshot,
          noticeSnapshot: 0,
          createdByMembershipId: data.context.actor.membershipId,
        });
        await expect(
          reuse().execute(data.context, id, input('18:25')),
        ).rejects.toMatchObject({ reason: 'not_in_private_remainder' });
      });

      it('rolls back the customer, walk-in, fragment changes and events when composition fails', async () => {
        const { data, source, input } = await remainder();
        const snapshot = await bookingState(data);
        await expect(
          reuse(runner, async () => {
            throw new Error('detail failed');
          }).execute(data.context, source, {
            ...input('18:30'),
            customer: { newCustomer: { fullName: 'New customer' } },
          }),
        ).rejects.toThrow('detail failed');
        expect(await bookingState(data)).toEqual(snapshot);
        expect(
          await db
            .select()
            .from(customers)
            .where(eq(customers.tenantId, data.context.tenantId)),
        ).toHaveLength(1);
      });

      it('creates a named customer without a phone with bookings.create and refuses a duplicate phone', async () => {
        const { data, source, input } = await remainder();
        const phone = '+5493624000000';
        await db
          .update(customers)
          .set({ phone })
          .where(eq(customers.id, data.booking.customerId));
        await expect(
          reuse().execute(data.context, source, {
            ...input('18:25'),
            customer: { newCustomer: { fullName: 'Existing phone', phone } },
          }),
        ).rejects.toMatchObject({ reason: 'phone_already_registered' });
        const result = await reuse().execute(data.context, source, {
          ...input('18:25'),
          customer: { newCustomer: { fullName: 'New customer' } },
        });
        expect(result.booking.customer).toMatchObject({
          fullName: 'New customer',
        });
        const [customer] = await db
          .select()
          .from(customers)
          .where(eq(customers.id, result.booking.customer.id));
        expect(customer).toMatchObject({
          tenantId: data.context.tenantId,
          phone: null,
        });
      });

      it('reuses the restriction checks for existing customers and scopes lookups by tenant', async () => {
        const { data, source, input } = await remainder();
        const foreign = await fixture();
        const request = input('18:25');
        const before = await bookingState(data);
        await expect(
          reuse().execute(data.context, source, {
            ...request,
            customer: { customerId: foreign.booking.customerId },
          }),
        ).rejects.toMatchObject({ reason: 'not_found' });
        await expect(
          reuse().execute(foreign.context, source, request),
        ).rejects.toMatchObject({ reason: 'not_found' });
        restrictions.set(data.booking.customerId, 'FULL_PREPAYMENT');
        await expect(
          reuse().execute(data.context, source, request),
        ).rejects.toMatchObject({ reason: 'deposit_required' });
        restrictions.set(data.booking.customerId, 'BLOCKED');
        await expect(
          reuse().execute(data.context, source, request),
        ).rejects.toMatchObject({
          reason: 'customer_blocked_requires_acknowledgement',
        });
        expect(await bookingState(data)).toEqual(before);
        const booked = await reuse().execute(data.context, source, {
          ...request,
          acknowledgeBlockedCustomer: true,
        });
        expect(booked.blockedException).toBe(true);
        expect(restrictions.get(data.booking.customerId)).toBe('BLOCKED');
      });

      it('honors effective deposit policy and service-resource compatibility', async () => {
        const { data, source, input } = await remainder();
        const before = await bookingState(data);
        await db.insert(bookingPolicies).values({
          tenantId: data.context.tenantId,
          scope: 'TENANT',
          depositMode: 'FIXED',
          depositValue: '500.00',
        });
        await expect(
          reuse().execute(data.context, source, input('18:25')),
        ).rejects.toMatchObject({ reason: 'deposit_required' });
        await db
          .delete(bookingPolicies)
          .where(eq(bookingPolicies.tenantId, data.context.tenantId));
        const serviceId = randomUUID();
        await db.insert(services).values({
          id: serviceId,
          tenantId: data.context.tenantId,
          name: 'Incompatible',
          duration: 15,
          price: '1000.00',
        });
        await expect(
          reuse().execute(data.context, source, {
            ...input('18:25'),
            serviceId,
          }),
        ).rejects.toMatchObject({ reason: 'incompatible_resource' });
        expect(await bookingState(data)).toEqual(before);
      });
    });
  });
});
