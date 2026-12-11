import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  bookings,
  createDatabase,
  customers,
  services,
  tenants,
} from '@agendoxa/database';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import {
  BOOKING_OPERATION_STORE,
  type AdmittedBookingOperationStore,
  type BookingOperationCommand,
} from '../src/modules/bookings/contracts/booking-operation-store.js';
import {
  PENDING_BOOKING_NOTICES,
  type PendingBookingNotices,
} from '../src/modules/bookings/contracts/pending-booking-notices.js';
import type { InternalOperationNotice } from '../src/modules/notifications/contracts/internal-operation-notices.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';

import { admissionDouble } from './doubles/admission.double.js';

const baseUrl = process.env.DATABASE_URL_TEST;
if (!baseUrl || !new URL(baseUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}
const databaseName = `agendoxa_api_it_${randomUUID().replaceAll('-', '')}`;
const childUrl = new URL(baseUrl);
childUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);
const expiresAt = new Date('2030-02-01T00:00:00Z');
const confirmedAt = new Date('2030-01-01T00:00:00Z');
const operationId = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

describe('booking operation foundation on PostgreSQL', () => {
  const admin = createDatabase(baseUrl);
  const connection = createDatabase(childUrl.toString());
  let moduleRef: TestingModule | undefined;
  let runner: TransactionRunner;
  let operations: AdmittedBookingOperationStore;
  let notices: PendingBookingNotices;

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    const migration = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/migrate.ts'],
      {
        cwd: databasePackage,
        env: { ...process.env, DATABASE_URL: childUrl.toString() },
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    if (migration.status !== 0) throw new Error(migration.stderr);
    vi.stubEnv('DATABASE_URL', childUrl.toString());
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    runner = moduleRef.get(TRANSACTION_RUNNER);
    operations = moduleRef.get(BOOKING_OPERATION_STORE);
    notices = moduleRef.get(PENDING_BOOKING_NOTICES);
  }, 60_000);

  afterAll(async () => {
    try {
      await Promise.all([connection.close(), moduleRef?.close()]);
      await admin.pool.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    } finally {
      vi.unstubAllEnvs();
      await admin.close();
    }
  });

  async function fixture() {
    const tenantId = randomUUID();
    const requesterId = randomUUID();
    const serviceId = randomUUID();
    const bookingId = randomUUID();
    const { db } = connection;
    await db.insert(tenants).values({
      id: tenantId,
      slug: tenantId,
      name: 'Business',
      timezone: 'UTC',
      currency: 'ARS',
    });
    await db.insert(customers).values({ id: requesterId, tenantId });
    await db.insert(services).values({
      id: serviceId,
      tenantId,
      name: 'Service',
      duration: 30,
      price: '10.00',
    });
    await db.insert(bookings).values({
      id: bookingId,
      tenantId,
      customerId: requesterId,
      serviceId,
      status: 'CONFIRMED',
      origin: 'WHATSAPP',
      agreedPrice: '10.00',
      noticeSnapshot: 0,
      collectionModeSnapshot: 'ALL_PROFESSIONAL',
    });
    return { tenantId, requesterId, bookingId };
  }

  async function record(
    f: Awaited<ReturnType<typeof fixture>>,
    command: BookingOperationCommand,
    index: number,
    time = confirmedAt,
  ) {
    const key = {
      tenantId: f.tenantId,
      requesterId: f.requesterId,
      command,
      operationId: operationId(index),
    };
    const identity = {
      admissionId: randomUUID(),
      inputFingerprint: 'a'.repeat(64),
    };
    const result = { kind: 'ok', value: { bookingId: f.bookingId } } as const;
    await runner.runInTenant(f.tenantId, async (scope) => {
      await expect(
        operations.reserveAdmitted(scope, key, identity, time),
      ).resolves.toEqual({ kind: 'reserved' });
      await operations.recordAdmitted(
        scope,
        key,
        identity,
        result,
        expiresAt,
        command === 'createHold'
          ? undefined
          : { bookingId: f.bookingId, confirmedAt: time },
      );
    });
    return { key, identity, result };
  }

  it('keeps pending notices past retention until projection is acknowledged', async () => {
    const f = await fixture();
    const pending = await record(f, 'confirmHoldWithoutDeposit', 1);
    const projected = await record(f, 'cancelOwnBooking', 2);
    const hold = await record(f, 'createHold', 3);
    await runner.runInTenant(f.tenantId, async (scope) => {
      await notices.markProjected(scope, {
        tenantId: f.tenantId,
        operationIds: [projected.key.operationId],
      });
      expect(
        await operations.expireResults(scope, f.tenantId, expiresAt, 10),
      ).toBe(2);
      expect(
        await operations.lookupAdmitted(
          scope,
          pending.key,
          pending.identity,
          expiresAt,
        ),
      ).toMatchObject({ kind: 'recorded', result: pending.result });
      expect(
        await operations.lookupAdmitted(
          scope,
          hold.key,
          hold.identity,
          expiresAt,
        ),
      ).toEqual({ kind: 'retention_expired' });
      await notices.markProjected(scope, {
        tenantId: f.tenantId,
        operationIds: [pending.key.operationId],
      });
      expect(
        await operations.lookupAdmitted(
          scope,
          pending.key,
          pending.identity,
          expiresAt,
        ),
      ).toEqual({ kind: 'retention_expired' });
    });
  });

  it('orders by confirmation time then operation ID and scopes listing and acknowledgement to the tenant', async () => {
    const f = await fixture();
    const outside = await fixture();
    await record(
      f,
      'confirmHoldWithoutDeposit',
      1,
      new Date('2030-01-02T00:00:00Z'),
    );
    await record(f, 'cancelOwnBooking', 3);
    await record(f, 'rescheduleOwnBooking', 2);
    await record(outside, 'confirmHoldWithoutDeposit', 4);
    await runner.runInTenant(f.tenantId, async (scope) => {
      const result = await notices.listPending(scope, {
        tenantId: f.tenantId,
        limit: 2,
      });
      const noticeConsumerInput: readonly InternalOperationNotice[] = result;
      expect(noticeConsumerInput).toEqual(
        [
          ['RESCHEDULE', 2],
          ['CANCEL', 3],
        ].map(([operation, index]) => ({
          version: '1.0',
          tenantId: f.tenantId,
          bookingId: f.bookingId,
          operation,
          operationId: operationId(Number(index)),
          confirmedAt: confirmedAt.toISOString(),
        })),
      );
      const input = {
        tenantId: f.tenantId,
        operationIds: [operationId(2), operationId(4)],
      };
      await notices.markProjected(scope, input);
      await notices.markProjected(scope, input);
      expect(
        (await notices.listPending(scope, { tenantId: f.tenantId })).map(
          (fact) => fact.operationId,
        ),
      ).toEqual([operationId(3), operationId(1)]);
    });
    await runner.runInTenant(outside.tenantId, async (scope) => {
      expect(
        await notices.listPending(scope, { tenantId: outside.tenantId }),
      ).toHaveLength(1);
    });
  });

  it('defaults to 100 facts and caps the requested page at 500', async () => {
    const f = await fixture();
    await connection.pool.query(
      `INSERT INTO booking_operation_results (
        tenant_id, requester_id, command, operation_id, admission_id, state,
        input_fingerprint, result, expires_at, pending_notice_booking_id, pending_notice_confirmed_at
      )
      SELECT $1, $2, 'confirmHoldWithoutDeposit', gen_random_uuid(), gen_random_uuid(), 'RECORDED',
        repeat('a', 64), '{"kind":"ok"}'::jsonb, $3, $4, $5
      FROM generate_series(1,501)`,
      [f.tenantId, f.requesterId, expiresAt, f.bookingId, confirmedAt],
    );
    await runner.runInTenant(f.tenantId, async (scope) => {
      expect(
        await notices.listPending(scope, { tenantId: f.tenantId }),
      ).toHaveLength(100);
      expect(
        await notices.listPending(scope, { tenantId: f.tenantId, limit: 501 }),
      ).toHaveLength(500);
    });
  });

  it('replays only with the stored admission and fingerprint', async () => {
    const f = await fixture();
    const { key, identity, result } = await record(
      f,
      'confirmHoldWithoutDeposit',
      1,
    );
    await runner.runInTenant(f.tenantId, async (scope) => {
      const messaging = admissionDouble({
        kind: 'admitted',
        admissionId: identity.admissionId,
      });
      const lookup = {
        tenantId: f.tenantId,
        requesterCustomerId: f.requesterId,
        connectionId: randomUUID(),
        conversationId: randomUUID(),
        command: key.command,
        operationId: key.operationId,
      };
      await expect(
        messaging.findAdmissionInScope(scope, lookup),
      ).resolves.toEqual({ kind: 'none' });
      await expect(
        messaging.admitInScope(scope, {
          ...lookup,
          inputFingerprint: identity.inputFingerprint,
          controlRevision: 'rev-1',
        }),
      ).resolves.toEqual({
        kind: 'admitted',
        admissionId: identity.admissionId,
      });
      const admitted = await messaging.findAdmissionInScope(scope, lookup);
      if (admitted.kind !== 'found')
        throw new Error('Expected existing admission');
      await expect(
        operations.lookupAdmitted(
          scope,
          key,
          { admissionId: admitted.admissionId },
          confirmedAt,
        ),
      ).resolves.toMatchObject({
        kind: 'recorded',
        inputFingerprint: identity.inputFingerprint,
        result,
      });
      for (const different of [
        { ...identity, admissionId: randomUUID() },
        { ...identity, inputFingerprint: 'b'.repeat(64) },
      ]) {
        await expect(
          operations.lookupAdmitted(scope, key, different, confirmedAt),
        ).resolves.toEqual({ kind: 'operation_id_conflict' });
        await expect(
          operations.reserveAdmitted(scope, key, different, confirmedAt),
        ).resolves.toEqual({ kind: 'operation_id_conflict' });
      }
    });
  });
  it('keeps operation IDs unique within a tenant after compaction', async () => {
    const owner = await fixture();
    const outside = await fixture();
    const { key, identity } = await record(owner, 'createHold', 1);
    const differentRequester = randomUUID();
    await connection.db
      .insert(customers)
      .values({ tenantId: owner.tenantId, id: differentRequester });
    const otherCommand = { ...key, command: 'cancelOwnBooking' } as const;
    const otherRequester = { ...key, requesterId: differentRequester };

    await runner.runInTenant(owner.tenantId, async (scope) => {
      expect(
        await operations.reserveAdmitted(
          scope,
          otherCommand,
          identity,
          confirmedAt,
        ),
      ).toEqual({ kind: 'operation_id_conflict' });
      expect(
        await operations.expireResults(scope, owner.tenantId, expiresAt, 10),
      ).toBe(1);
      expect(
        await operations.lookupAdmitted(scope, key, identity, expiresAt),
      ).toEqual({ kind: 'retention_expired' });
      for (const conflictingKey of [otherCommand, otherRequester]) {
        expect(
          await operations.reserveAdmitted(
            scope,
            conflictingKey,
            identity,
            expiresAt,
          ),
        ).toEqual({ kind: 'operation_id_conflict' });
      }
    });
    await expect(
      connection.pool.query(
        'INSERT INTO booking_operation_results (tenant_id, requester_id, command, operation_id, input_fingerprint) VALUES ($1, $2, $3, $4, $5)',
        [
          otherRequester.tenantId,
          otherRequester.requesterId,
          otherCommand.command,
          key.operationId,
          identity.inputFingerprint,
        ],
      ),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'booking_operations_tenant_operation_idx',
    });
    await expect(record(outside, 'createHold', 1)).resolves.toMatchObject({
      key: { operationId: key.operationId },
    });
  });
});
