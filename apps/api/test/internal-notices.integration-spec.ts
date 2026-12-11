// Real PostgreSQL 18 evidence for the NOT-01 notice store: idempotent
// projection per tenant and operation, CRM visibility and recovery. The
// confirmed booking outcomes are fixtures, not a commercial integration.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  bookings,
  createDatabase,
  customers,
  type DatabaseConnection,
  services,
  tenants,
} from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DrizzleInternalNoticeStore } from '../src/modules/notifications/adapters/out/persistence/drizzle-internal-notice-store.js';
import { ListInternalNotices } from '../src/modules/notifications/application/use-cases/list-internal-notices.js';
import { ProjectInternalNotice } from '../src/modules/notifications/application/use-cases/project-internal-notice.js';
import type { BookingOutcomeForNotice } from '../src/modules/notifications/contracts/internal-operation-notices.js';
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

const databaseName = `agendoxa_notices_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;

describe('internal CRM notices (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  let database: DatabaseConnection;
  let created = false;

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migration = spawnSync('pnpm', ['exec', 'tsx', 'scripts/migrate.ts'], {
      cwd: fileURLToPath(
        new URL('../../../packages/database', import.meta.url),
      ),
      env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
      shell: process.platform === 'win32',
      encoding: 'utf8',
    });
    if (migration.status !== 0)
      throw new Error(migration.stderr || migration.stdout);
    database = createDatabase(isolatedUrl.toString());
  }, 30_000);

  afterAll(async () => {
    await database?.close();
    if (created)
      await adminPool.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    await adminPool.end();
  });

  const projectorOn = (connection: DatabaseConnection) =>
    new ProjectInternalNotice(new DrizzleInternalNoticeStore(connection));

  const listOn = (connection: DatabaseConnection) =>
    new ListInternalNotices(
      new DrizzleInternalNoticeStore(connection),
      new FakePermissionChecker(['schedule.view']),
    );

  /** One tenant with a committed CONFIRMED booking. */
  async function seedBooking() {
    const tenantId = randomUUID();
    const customerId = randomUUID();
    const serviceId = randomUUID();
    const bookingId = randomUUID();
    await database.db.insert(tenants).values({
      id: tenantId,
      name: 'Negocio ficticio',
      slug: `notices-${tenantId}`,
      timezone: 'UTC',
      currency: 'ARS',
    });
    await database.db
      .insert(customers)
      .values({ id: customerId, tenantId, fullName: 'Solicitante' });
    await database.db.insert(services).values({
      id: serviceId,
      tenantId,
      name: 'Corte',
      duration: 30,
      price: '7500.00',
    });
    await database.db.insert(bookings).values({
      id: bookingId,
      tenantId,
      customerId,
      serviceId,
      status: 'CONFIRMED',
      origin: 'WHATSAPP',
      agreedPrice: '7500.00',
      noticeSnapshot: 600,
      collectionModeSnapshot: 'ALL_PROFESSIONAL',
    });
    return { tenantId, bookingId };
  }

  const confirmed = (
    booking: { tenantId: string; bookingId: string },
    operationId: string = randomUUID(),
    confirmedAt = '2026-12-09T13:00:00Z',
  ) =>
    ({
      kind: 'automatic_confirmed',
      ...booking,
      operationId,
      confirmedAt,
    }) satisfies BookingOutcomeForNotice;

  it('keeps one notice per tenant and operation under concurrent replay', async () => {
    const first = await seedBooking();
    const second = await seedBooking();
    const operationId = randomUUID();
    const projector = projectorOn(database);

    const attempts = await Promise.all(
      Array.from({ length: 5 }, () =>
        projector.projectFromBookingOutcome(confirmed(first, operationId)),
      ),
    );
    expect(attempts.filter((a) => a.kind === 'visible')).toHaveLength(1);
    expect(attempts.filter((a) => a.kind === 'already_visible')).toHaveLength(
      4,
    );
    await expect(
      projector.projectFromBookingOutcome(confirmed(second, operationId)),
    ).resolves.toMatchObject({ kind: 'visible' });

    for (const booking of [first, second]) {
      const page = await listOn(database).execute(
        memberContext({ tenantId: booking.tenantId }),
      );
      expect(page.items).toEqual([
        expect.objectContaining({
          operationId,
          bookingId: booking.bookingId,
          operation: 'CREATE',
        }),
      ]);
    }
  });

  it('recovers a failed publication from the committed outcome after a restart', async () => {
    const booking = await seedBooking();
    const outcome = confirmed(booking);
    const down = createDatabase(isolatedUrl.toString());
    await down.close();

    await expect(projectorOn(down).tryProjectSafely(outcome)).resolves.toEqual({
      kind: 'deferred_for_recovery',
    });
    const [committed] = await database.db
      .select({ status: bookings.status })
      .from(bookings)
      .where(eq(bookings.id, booking.bookingId));
    expect(committed?.status).toBe('CONFIRMED');

    const restarted = createDatabase(isolatedUrl.toString());
    try {
      const recovered = await projectorOn(restarted).tryProjectSafely(outcome);
      expect(recovered.kind).toBe('visible');
      const replayed = await projectorOn(database).tryProjectSafely(outcome);
      expect(replayed).toEqual({ ...recovered, kind: 'already_visible' });
      const page = await listOn(restarted).execute(
        memberContext({ tenantId: booking.tenantId }),
      );
      expect(page.items).toHaveLength(1);
    } finally {
      await restarted.close();
    }
  });

  it('projects changes even without reply delivery and filters them by tenant, booking and operation', async () => {
    const booking = await seedBooking();
    const other = await seedBooking();
    const projector = projectorOn(database);
    for (const kind of [
      'automatic_cancelled',
      'automatic_rescheduled',
    ] as const) {
      await expect(
        projector.tryProjectSafely({
          ...confirmed(booking),
          kind,
          replySuppressed: true,
          providerAvailable: false,
        }),
      ).resolves.toMatchObject({ kind: 'visible' });
    }
    const context = memberContext({ tenantId: booking.tenantId });
    const list = listOn(database);
    const page = await list.execute(context, {
      bookingId: booking.bookingId,
      operation: 'CANCEL',
    });
    expect(page.items).toMatchObject([
      { bookingId: booking.bookingId, operation: 'CANCEL' },
    ]);
    await expect(
      list.execute(context, {
        bookingId: other.bookingId,
        operation: 'CANCEL',
      }),
    ).resolves.toMatchObject({ items: [] });
    await expect(
      projector.tryProjectSafely(
        confirmed({ ...other, tenantId: booking.tenantId }),
      ),
    ).resolves.toEqual({ kind: 'deferred_for_recovery' });
  });

  it('pages newest first, with ties, without repeating a notice', async () => {
    const booking = await seedBooking();
    const projector = projectorOn(database);
    for (const confirmedAt of [
      '2026-12-09T13:00:00Z',
      '2026-12-09T14:00:00.500Z',
      '2026-12-09T14:00:00.500Z',
    ]) {
      await projector.projectFromBookingOutcome(
        confirmed(booking, randomUUID(), confirmedAt),
      );
    }
    const context = memberContext({ tenantId: booking.tenantId });
    const query = listOn(database);

    const all = await query.execute(context);
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await query.execute(context, { limit: 1, cursor });
      paged.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor && paged.length <= all.items.length);

    expect(paged).toEqual(all.items.map((item) => item.id));
    expect(all.items.map((item) => item.confirmedAt)).toEqual([
      '2026-12-09T14:00:00.500Z',
      '2026-12-09T14:00:00.500Z',
      '2026-12-09T13:00:00.000Z',
    ]);
  });
});
