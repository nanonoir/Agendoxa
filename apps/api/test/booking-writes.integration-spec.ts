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
import { Test, type TestingModule } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import { DrizzleBookingCreationRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-creation-repository.js';
import {
  CRM_BOOKING_OCCUPANCY,
  type CrmBookingOccupancy,
  type PreparedNoDepositCrmBooking,
} from '../src/modules/bookings/contracts/crm-booking-occupancy.js';
import { DrizzleCatalogAdminRepository } from '../src/modules/catalog/adapters/out/persistence/drizzle-catalog-admin-repository.js';
import {
  CatalogAdminService,
  CatalogItemNotFoundError,
} from '../src/modules/catalog/application/use-cases/catalog-admin.service.js';
import { tenantTransactionOf } from '../src/platform/transactions/drizzle-transaction-runner.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import { CreatePreparedCrmBooking } from '../src/workflows/application/use-cases/create-prepared-crm-booking.js';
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
    const booking: PreparedNoDepositCrmBooking = {
      customerId,
      serviceId,
      resourceId,
      startAt: new Date('2031-06-10T18:00:00Z'),
      endAt: new Date('2031-06-10T18:30:00Z'),
      agreedPrice: '7500.00',
      noticeSnapshot: 600,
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
    depositRequired = false,
    futureBookingLimit: number | null = null,
  ) =>
    new CreatePreparedCrmBooking(permissions, transactions, occupancy).execute(
      context,
      async () => ({
        booking,
        serviceDurationMinutes: 30,
        depositRequired,
        bookingLeadMinutes: 0,
        futureBookingLimit,
        customerRestriction: 'NONE',
      }),
    );

  const catalogAdmin = (transactions = runner) =>
    new CatalogAdminService(catalogRepository, permissions, transactions);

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

  it('keeps the slot free when the prepared effective policy requires a deposit', async () => {
    const data = await fixture();
    await expect(create(data, runner, true)).rejects.toMatchObject({
      reason: 'deposit_required',
    });
    expect(await bookingState(data)).toEqual({
      records: [],
      claims: [],
      events: [],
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

  it('serializes the requester cap across concurrent bookings for adjacent slots', async () => {
    const data = await fixture();
    const next = {
      ...data,
      booking: {
        ...data.booking,
        startAt: data.booking.endAt,
        endAt: new Date('2031-06-10T19:00:00Z'),
      },
    };
    const [first, second] = await compete(
      (tx) => create(data, tx, false, 1),
      () => create(next, runner, false, 1),
    );
    expect(first).toMatchObject({ status: 'fulfilled' });
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { reason: 'future_booking_limit_reached' },
    });
    expect((await bookingState(data)).records).toHaveLength(1);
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
});
