import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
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
} from '@agendoxa/database';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DrizzleBookingCreationRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-creation-repository.js';
import {
  CRM_BOOKING_OCCUPANCY,
  type CrmBookingOccupancy,
  type PreparedNoDepositCrmBooking,
} from '../src/modules/bookings/contracts/crm-booking-occupancy.js';
import { DrizzleServiceResourceRepository } from '../src/modules/catalog/adapters/out/persistence/drizzle-service-resource-repository.js';
import { UnlinkServiceResource } from '../src/modules/catalog/application/use-cases/unlink-service-resource.js';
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
  let catalog: DrizzleServiceResourceRepository;
  let bookingRepository: DrizzleBookingCreationRepository;
  const permissions = new FakePermissionChecker([
    'bookings.create',
    'catalog.manage',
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
    catalog = moduleRef.get(DrizzleServiceResourceRepository);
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

  async function fixture({ linked = true } = {}) {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const membershipId = randomUUID();
    const roleId = randomUUID();
    const customerId = randomUUID();
    const serviceId = randomUUID();
    const resourceId = randomUUID();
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
    return { context, booking, link };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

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
        openWindows: [{ startAt: booking.startAt, endAt: booking.endAt }],
      }),
    );

  const unlink = ({ context, link }: Fixture, transactions = runner) =>
    new UnlinkServiceResource(permissions, transactions, catalog).execute(
      context,
      link,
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

  it('persists the confirmed booking, active claim and attributed event together', async () => {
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
      link: foreign.link,
    };
    await expect(create(foreignSelection)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(unlink(foreignSelection)).rejects.toMatchObject({
      reason: 'not_found',
    });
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

  it('keeps the persisted booking when creation wins the race with unlinking', async () => {
    const data = await fixture();
    const [reserved, unlinked] = await compete(
      (tx) => create(data, tx),
      () => unlink(data),
    );
    expect(reserved).toEqual({
      status: 'fulfilled',
      value: expect.any(String),
    });
    expect(unlinked).toEqual({ status: 'fulfilled', value: undefined });
    expect(await links(data)).toEqual([]);
    const bookingId = reserved.status === 'fulfilled' ? reserved.value : null;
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
      events: [expect.objectContaining({ bookingId, eventType: 'CREATED' })],
    });
  });

  it('rejects the new booking when unlinking wins the race', async () => {
    const data = await fixture();
    const [unlinked, reserved] = await compete(
      (tx) => unlink(data, tx),
      () => create(data),
    );
    expect(unlinked).toEqual({ status: 'fulfilled', value: undefined });
    expect(reserved).toMatchObject({
      status: 'rejected',
      reason: { reason: 'incompatible_resource' },
    });
    expect(await links(data)).toEqual([]);
    expect(await bookingState(data)).toEqual({
      records: [],
      claims: [],
      events: [],
    });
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
