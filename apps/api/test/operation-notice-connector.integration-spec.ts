// Real PostgreSQL 18 evidence for the NOT-01 connector with the Drizzle notice
// store and transaction runner. The result source is a double over a scratch
// table of the child database: this is not a commercial integration.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  bookings,
  createDatabase,
  customers,
  type DatabaseConnection,
  internalNotices,
  services,
  tenants,
} from '@agendoxa/database';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DrizzleInternalNoticeStore } from '../src/modules/notifications/adapters/out/persistence/drizzle-internal-notice-store.js';
import { ProjectInternalNotice } from '../src/modules/notifications/application/use-cases/project-internal-notice.js';
import type { InternalOperationNotice } from '../src/modules/notifications/contracts/internal-operation-notices.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  DrizzleTransactionRunner,
  tenantTransactionOf,
} from '../src/platform/transactions/drizzle-transaction-runner.js';
import { OperationNoticeConnector } from '../src/workflows/notifications/operation-notice-connector.js';
import { OperationNoticesModule } from '../src/workflows/notifications/operation-notices.module.js';
import type { PendingOperationNotices } from '../src/workflows/notifications/pending-operation-notices.port.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_notice_link_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;

const sourceDouble: PendingOperationNotices = {
  async listPending(scope, { tenantId, limit }) {
    const { rows } = await tenantTransactionOf(scope, tenantId).execute(sql`
      SELECT tenant_id, operation_id, booking_id, operation, confirmed_at
      FROM pending_notice_double
      WHERE tenant_id = ${tenantId} AND NOT projected
      ORDER BY confirmed_at, operation_id
      LIMIT ${limit}`);
    return rows.map((row) => ({
      version: '1.0',
      tenantId: row.tenant_id as string,
      operationId: row.operation_id as string,
      bookingId: row.booking_id as string,
      operation: row.operation as InternalOperationNotice['operation'],
      confirmedAt: row.confirmed_at as string,
    }));
  },
  async markProjected(scope, { tenantId, operationIds }) {
    const transaction = tenantTransactionOf(scope, tenantId);
    for (const operationId of operationIds) {
      await transaction.execute(sql`
        UPDATE pending_notice_double SET projected = true
        WHERE tenant_id = ${tenantId} AND operation_id = ${operationId}`);
    }
  },
};

describe('operation notice connector (PostgreSQL 18)', () => {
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
    await database.pool.query(`
      CREATE TABLE pending_notice_double (
        tenant_id uuid NOT NULL,
        operation_id uuid NOT NULL,
        booking_id uuid NOT NULL,
        operation text NOT NULL,
        confirmed_at text NOT NULL,
        projected boolean NOT NULL DEFAULT false,
        PRIMARY KEY (tenant_id, operation_id)
      )`);
  }, 30_000);

  afterAll(async () => {
    await database?.close();
    if (created)
      await adminPool.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    await adminPool.end();
  });

  const connectorOn = (
    source: PendingOperationNotices | null = sourceDouble,
    store: DatabaseConnection = database,
  ) =>
    new OperationNoticeConnector(
      source,
      new ProjectInternalNotice(new DrizzleInternalNoticeStore(store)),
      new DrizzleTransactionRunner(database.pool, new DrizzleTenantGuard()),
    );

  async function seedBooking() {
    const tenantId = randomUUID();
    const customerId = randomUUID();
    const serviceId = randomUUID();
    const bookingId = randomUUID();
    await database.db.insert(tenants).values({
      id: tenantId,
      name: 'Negocio ficticio',
      slug: `notice-link-${tenantId}`,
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

  async function addFact(
    booking: { tenantId: string; bookingId: string },
    operation = 'CREATE',
  ) {
    const operationId = randomUUID();
    await database.pool.query(
      `INSERT INTO pending_notice_double VALUES ($1, $2, $3, $4, $5)`,
      [
        booking.tenantId,
        operationId,
        booking.bookingId,
        operation,
        '2026-12-09T13:00:00Z',
      ],
    );
    return operationId;
  }

  const noticesOf = (tenantId: string) =>
    database.db
      .select({ operationId: internalNotices.operationId })
      .from(internalNotices)
      .where(eq(internalNotices.tenantId, tenantId));

  const pendingOf = async (tenantId: string) => {
    const { rows } = await database.pool.query<{ operation_id: string }>(
      `SELECT operation_id FROM pending_notice_double
       WHERE tenant_id = $1 AND NOT projected`,
      [tenantId],
    );
    return rows.map((row) => row.operation_id);
  };

  it('keeps a single notice after a crash between projection and mark', async () => {
    const booking = await seedBooking();
    const operationId = await addFact(booking);
    const crashing: PendingOperationNotices = {
      listPending: (scope, input) => sourceDouble.listPending(scope, input),
      markProjected: () => Promise.reject(new Error('process died')),
    };

    await expect(
      connectorOn(crashing).projectPending(booking.tenantId),
    ).resolves.toEqual({ projected: 0, failed: true });
    expect(await noticesOf(booking.tenantId)).toEqual([{ operationId }]);
    expect(await pendingOf(booking.tenantId)).toEqual([operationId]);

    await expect(
      connectorOn().projectPending(booking.tenantId),
    ).resolves.toEqual({ projected: 1, failed: false });
    expect(await noticesOf(booking.tenantId)).toEqual([{ operationId }]);
    expect(await pendingOf(booking.tenantId)).toEqual([]);
  });

  it('keeps a single notice under concurrent passes', async () => {
    const booking = await seedBooking();
    const operationId = await addFact(booking);
    const connector = connectorOn();

    const passes = await Promise.all(
      Array.from({ length: 5 }, () =>
        connector.projectPending(booking.tenantId),
      ),
    );

    expect(passes.every((pass) => !pass.failed)).toBe(true);
    expect(await noticesOf(booking.tenantId)).toEqual([{ operationId }]);
    expect(await pendingOf(booking.tenantId)).toEqual([]);
  });

  it('keeps facts pending while the notice store fails, then recovers', async () => {
    const booking = await seedBooking();
    const operationId = await addFact(booking);
    const down = createDatabase(isolatedUrl.toString());
    await down.close();

    await expect(
      connectorOn(sourceDouble, down).projectPending(booking.tenantId),
    ).resolves.toEqual({ projected: 0, failed: true });
    expect(await noticesOf(booking.tenantId)).toEqual([]);
    expect(await pendingOf(booking.tenantId)).toEqual([operationId]);
    const [committed] = await database.db
      .select({ status: bookings.status })
      .from(bookings)
      .where(eq(bookings.id, booking.bookingId));
    expect(committed?.status).toBe('CONFIRMED');

    await expect(
      connectorOn().projectPending(booking.tenantId),
    ).resolves.toEqual({ projected: 1, failed: false });
    expect(await noticesOf(booking.tenantId)).toEqual([{ operationId }]);
  });

  it('isolates tenants and does not let a bad fact block the rest', async () => {
    const own = await seedBooking();
    const other = await seedBooking();
    const otherOperation = await addFact(other);
    const foreignBooking = await addFact({
      tenantId: own.tenantId,
      bookingId: other.bookingId,
    });
    const operationId = await addFact(own);

    await expect(connectorOn().projectPending(own.tenantId)).resolves.toEqual({
      projected: 1,
      failed: true,
    });

    expect(await noticesOf(own.tenantId)).toEqual([{ operationId }]);
    expect(await noticesOf(other.tenantId)).toEqual([]);
    expect(await pendingOf(own.tenantId)).toEqual([foreignBooking]);
    expect(await pendingOf(other.tenantId)).toEqual([otherOperation]);
  });

  it('does not publish hold creation or expiry facts', async () => {
    const booking = await seedBooking();
    const holds = [
      await addFact(booking, 'HOLD_CREATE'),
      await addFact(booking, 'HOLD_EXPIRE'),
    ];

    await expect(
      connectorOn().projectPending(booking.tenantId),
    ).resolves.toEqual({ projected: 0, failed: true });
    expect(await noticesOf(booking.tenantId)).toEqual([]);
    expect((await pendingOf(booking.tenantId)).sort()).toEqual(holds.sort());
  });

  it('composes as a no-op while no source is wired', async () => {
    const booking = await seedBooking();
    const operationId = await addFact(booking);
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = isolatedUrl.toString();
    const moduleRef = await Test.createTestingModule({
      imports: [OperationNoticesModule],
    }).compile();
    const app = moduleRef.createNestApplication();
    app.enableShutdownHooks();
    await app.init();
    try {
      await expect(
        app.get(OperationNoticeConnector).projectPending(booking.tenantId),
      ).resolves.toEqual({ projected: 0, failed: false });
      expect(await noticesOf(booking.tenantId)).toEqual([]);
      expect(await pendingOf(booking.tenantId)).toEqual([operationId]);
    } finally {
      await app.close();
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });
});
