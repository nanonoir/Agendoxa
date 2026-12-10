import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  availabilityCalendars,
  availabilityExceptions,
  availabilityRules,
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
} from '@agendoxa/database';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  AVAILABILITY_READER,
  type AvailabilityReader,
} from '../src/modules/bookings/contracts/availability-reader.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  DrizzleTransactionRunner,
  tenantTransactionOf,
} from '../src/platform/transactions/drizzle-transaction-runner.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import { memberContext } from './doubles/tenant-context.double.js';

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}
const databaseName = `agendoxa_availability_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);
const business = randomUUID();
const foreign = randomUUID();
const serviceId = randomUUID();
const inactiveService = randomUUID();
const foreignService = randomUUID();
const calendarId = randomUUID();
const candidates = Array.from({ length: 8 }, () => randomUUID()).sort();
const firstResource = candidates[0]!;
const inactive = randomUUID();
const unlinked = randomUUID();
const foreignResource = randomUUID();
const context = memberContext({ tenantId: business });
const authority = { kind: 'crm', context } as const;
const dates = { from: '2031-06-09', to: '2031-06-09' };
const query = { ...dates, serviceId, resource: { mode: 'ANY' } } as const;
const at = (time: string) => new Date(`2031-06-09T${time}:00Z`);

describe('AvailabilityReader on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const connection = createDatabase(isolatedUrl.toString());
  const { db } = connection;
  let created = false;
  let app: TestingModule | undefined;
  let reader: AvailabilityReader;
  const guardTimes: number[] = [];
  const writes: number[] = [];
  let recordWrites = false;

  beforeAll(async () => {
    for (const pool of [admin.pool, connection.pool]) {
      pool.on('error', (error) =>
        console.error(
          'Availability test idle PostgreSQL connection error',
          error,
        ),
      );
    }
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
    expect(migration.status, migration.stderr || migration.error?.message).toBe(
      0,
    );
    await seed();

    const backend = new DrizzleTransactionRunner(
      connection.pool,
      new DrizzleTenantGuard(),
    );
    const timing: TransactionRunner = {
      async runInTenant(tenantId, work) {
        let guardedAt = 0;
        const result = await backend.runInTenant(tenantId, async (scope) => {
          guardedAt = performance.now();
          const countChanges = async () => {
            const { rows } = await tenantTransactionOf(scope, tenantId)
              .execute<{ changes: number }>(sql`
              select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::int as changes
              from pg_stat_xact_user_tables
            `);
            return rows[0]!.changes;
          };
          const before = recordWrites ? await countChanges() : undefined;
          const value = await work(scope);
          if (before !== undefined)
            writes.push((await countChanges()) - before);
          return value;
        });
        guardTimes.push(performance.now() - guardedAt);
        return result;
      },
    };
    app = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(connection)
      .overrideProvider(TRANSACTION_RUNNER)
      .useValue(timing)
      .compile();
    reader = app.get<AvailabilityReader>(AVAILABILITY_READER);
    vi.setSystemTime(at('11:30'));
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    try {
      await app?.close();
      await connection.close();
    } finally {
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

  async function seed() {
    const customerId = randomUUID();
    const roleId = randomUUID();
    const userId = context.actor.userId;
    await db.insert(tenants).values(
      [business, foreign].map((id) => ({
        id,
        name: 'Business',
        slug: id,
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      })),
    );
    await db
      .insert(roles)
      .values({ id: roleId, tenantId: business, name: 'Staff' });
    await db.insert(users).values({
      id: userId,
      email: 'availability@example.test',
      fullName: 'Staff',
    });
    await db.insert(tenantMemberships).values({
      id: context.actor.membershipId,
      tenantId: business,
      roleId,
      userId,
    });
    await db
      .insert(customers)
      .values({ id: customerId, tenantId: business, fullName: 'Customer' });
    await db.insert(services).values([
      {
        id: serviceId,
        tenantId: business,
        name: 'Cut',
        duration: 30,
        price: '7500.00',
      },
      {
        id: inactiveService,
        tenantId: business,
        name: 'Inactive',
        duration: 30,
        price: '0.00',
        isActive: false,
      },
      {
        id: foreignService,
        tenantId: foreign,
        name: 'Foreign',
        duration: 30,
        price: '0.00',
      },
    ]);
    await db.insert(resources).values([
      ...candidates.map((id, index) => ({
        id,
        tenantId: business,
        name: `Resource ${index}`,
        kind: 'PROFESSIONAL' as const,
        preferenceOrder: index < 2 ? 0 : index === 7 ? null : index,
      })),
      {
        id: inactive,
        tenantId: business,
        name: 'Inactive',
        kind: 'PROFESSIONAL',
        isActive: false,
      },
      {
        id: unlinked,
        tenantId: business,
        name: 'Unlinked',
        kind: 'PROFESSIONAL',
      },
      {
        id: foreignResource,
        tenantId: foreign,
        name: 'Foreign',
        kind: 'PROFESSIONAL',
      },
    ]);
    await db.insert(serviceResources).values([
      ...[...candidates, inactive].map((resourceId) => ({
        tenantId: business,
        serviceId,
        resourceId,
      })),
      {
        tenantId: foreign,
        serviceId: foreignService,
        resourceId: foreignResource,
      },
    ]);
    await db
      .update(tenants)
      .set({
        resourceAssignmentMode: 'ROTATION',
        resourceRotationCursor: firstResource,
      })
      .where(eq(tenants.id, business));
    await db.insert(bookingPolicies).values([
      { tenantId: business, scope: 'TENANT', bookingLead: 45 },
      {
        tenantId: business,
        scope: 'SERVICE',
        serviceId,
        depositMode: 'FIXED',
        depositValue: '500.00',
      },
    ]);
    await db
      .insert(availabilityCalendars)
      .values({ id: calendarId, tenantId: business, scope: 'TENANT' });
    await db.insert(availabilityRules).values(
      Array.from({ length: 7 }, (_, weekday) => ({
        tenantId: business,
        calendarId,
        weekday,
        startTime: '09:00',
        endTime: '17:00',
      })),
    );
    await db.insert(availabilityExceptions).values([
      {
        tenantId: business,
        calendarId,
        kind: 'BLOCK',
        startAt: at('15:00'),
        endAt: at('15:30'),
        createdByMembershipId: context.actor.membershipId,
      },
      {
        tenantId: business,
        calendarId,
        kind: 'OPENING',
        startAt: at('20:00'),
        endAt: at('20:30'),
        createdByMembershipId: context.actor.membershipId,
      },
    ]);
    const occupancy = candidates.flatMap((resourceId) => [
      {
        resourceId,
        start: '12:45',
        end: '13:15',
        status: 'HOLD' as const,
        kind: 'BOOKING' as const,
      },
      {
        resourceId,
        start: '13:30',
        end: '14:00',
        status: 'COMPLETED' as const,
        kind: 'PRIVATE_REMAINDER' as const,
      },
    ]);
    const reservationRows = [
      ...occupancy,
      {
        resourceId: firstResource,
        start: '16:00',
        end: '16:30',
        status: 'CANCELLED' as const,
        kind: 'BOOKING' as const,
      },
    ].map((row) => ({ ...row, bookingId: randomUUID() }));
    await db.insert(bookings).values(
      reservationRows.map(({ bookingId, status }) => ({
        id: bookingId,
        tenantId: business,
        customerId,
        serviceId,
        status,
        origin: 'WHATSAPP' as const,
        agreedPrice: '7500.00',
        noticeSnapshot: 600,
        collectionModeSnapshot: 'ALL_PROFESSIONAL' as const,
        holdExpiresAt: status === 'HOLD' ? at('10:00') : null,
      })),
    );
    await db.insert(slotClaims).values(
      reservationRows.map(
        ({ bookingId, resourceId, start, end, status, kind }) => ({
          tenantId: business,
          bookingId,
          resourceId,
          kind,
          startAt: at(start),
          endAt:
            resourceId === firstResource && kind === 'PRIVATE_REMAINDER'
              ? sql`${at(end).toISOString()}::timestamptz + interval '1 microsecond'`
              : at(end),
          status:
            status === 'CANCELLED' ? ('CLOSED' as const) : ('ACTIVE' as const),
          closedAt: status === 'CANCELLED' ? at('10:00') : null,
        }),
      ),
    );
  }

  it('uses real windows, policy, active holds and private claims, releases closed claims and writes nothing on repeat', async () => {
    recordWrites = true;
    const selection = {
      ...query,
      resource: { mode: 'SPECIFIC', resourceId: firstResource },
    } as const;
    try {
      const result = await reader.findFreeSlots(authority, selection);
      expect(await reader.findFreeSlots(authority, selection)).toEqual(result);
      if (result.kind !== 'found')
        throw new Error(`Unexpected refusal: ${result.reason}`);
      expect(result.items[0]).toEqual({
        resourceId: firstResource,
        startAt: at('12:15').toISOString(),
        endAt: at('12:45').toISOString(),
        price: '7500.00',
      });
      const starts = result.items.map((item) => item.startAt);
      expect(starts).toContain(at('14:15').toISOString());
      expect(starts).toContain(at('16:00').toISOString());
      expect(starts).toContain(at('20:00').toISOString());
      for (const blocked of [
        '12:00',
        '12:30',
        '13:15',
        '14:00',
        '14:45',
        '15:00',
        '20:15',
      ]) {
        expect(starts).not.toContain(at(blocked).toISOString());
      }
      expect(writes).toEqual([0, 0]);
    } finally {
      recordWrites = false;
    }
  });

  it('restricts the resources by verified tenant and connection and hides invalid explicit selections', async () => {
    const result = await reader.findFreeSlots(authority, query);
    if (result.kind !== 'found')
      throw new Error(`Unexpected refusal: ${result.reason}`);
    expect(
      result.items
        .slice(0, candidates.length)
        .map(({ resourceId }) => resourceId),
    ).toEqual(candidates);
    expect(new Set(result.items.map(({ resourceId }) => resourceId))).toEqual(
      new Set(candidates),
    );

    for (const [resourceId, reason] of [
      [inactive, 'inactive_resource'],
      [unlinked, 'incompatible_resource'],
      [foreignResource, 'not_found'],
    ] as const) {
      await expect(
        reader.findFreeSlots(authority, {
          ...query,
          resource: { mode: 'SPECIFIC', resourceId },
        }),
      ).resolves.toEqual({ kind: 'refused', reason });
    }
    await expect(
      reader.findFreeSlots(authority, { ...query, serviceId: inactiveService }),
    ).resolves.toEqual({ kind: 'refused', reason: 'inactive_service' });
    await expect(
      reader.findFreeSlots(authority, { ...query, serviceId: foreignService }),
    ).resolves.toEqual({ kind: 'refused', reason: 'not_found' });

    const restricted = await reader.findFreeSlots(
      {
        kind: 'whatsapp',
        tenantId: business,
        connectionId: randomUUID(),
        requesterId: randomUUID(),
        scope: {
          kind: 'RESTRICTED',
          resourceIds: [firstResource, foreignResource],
        },
      },
      query,
    );
    if (restricted.kind !== 'found')
      throw new Error(`Unexpected refusal: ${restricted.reason}`);
    expect(
      new Set(restricted.items.map(({ resourceId }) => resourceId)),
    ).toEqual(new Set([firstResource]));
  });

  it('records a representative 14-day run without asserting a timing threshold', async () => {
    const totals: number[] = [];
    const guardStart = guardTimes.length;
    let items = 0;
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      const result = await reader.findFreeSlots(authority, {
        ...query,
        to: '2031-06-22',
      });
      totals.push(performance.now() - start);
      if (result.kind !== 'found')
        throw new Error(`Unexpected refusal: ${result.reason}`);
      expect(result.items.length).toBeGreaterThan(3_000);
      items = result.items.length;
      expect(
        new Set(result.items.map(({ resourceId }) => resourceId)).size,
      ).toBe(candidates.length);
    }
    console.info('14-day availability measurement', {
      resources: candidates.length,
      activeClaims: candidates.length * 2,
      items,
      totalMs: totals.map((value) => Number(value.toFixed(1))),
      guardedMs: guardTimes
        .slice(guardStart)
        .map((value) => Number(value.toFixed(1))),
    });
  });
});
