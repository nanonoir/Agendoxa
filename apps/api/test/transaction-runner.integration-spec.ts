import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  createDatabase,
  eq,
  tenants,
  type DatabaseConnection,
} from '@agendoxa/database';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import { TenantsModule } from '../src/modules/tenants/index.js';
import {
  DrizzleTransactionRunner,
  TenantNotFoundError,
  transactionOf,
} from '../src/platform/transactions/drizzle-transaction-runner.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
  type TransactionScope,
} from '../src/platform/transactions/transaction-runner.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

// A uniquely named child database, migrated with the versioned SQL of
// @agendoxa/database and dropped afterwards. Development data is never used.
const databaseName = `agendoxa_api_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

const tenantA = randomUUID();
const tenantB = randomUUID();

/** PostgreSQL error code, whether or not Drizzle wrapped the driver error. */
function pgCode(error: unknown): string | undefined {
  const value = error as { code?: string; cause?: { code?: string } };
  return value.code ?? value.cause?.code;
}

describe('DrizzleTransactionRunner on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  let created = false;
  let moduleRef: TestingModule | undefined;
  let connection: DatabaseConnection;
  let observer: DatabaseConnection;
  let runner: TransactionRunner;

  const branding = async (tenantId: string) => {
    const [row] = await observer.db
      .select({ branding: tenants.branding })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    return row?.branding;
  };

  const setBranding = (
    scope: TransactionScope,
    tenantId: string,
    value: string,
  ) =>
    transactionOf(scope)
      .update(tenants)
      .set({ branding: value })
      .where(eq(tenants.id, tenantId));

  /** Bounded wait until `count` sessions of this database wait on a lock. */
  const waitForLockWaiters = async (count: number) => {
    for (let attempt = 0; attempt < 250; attempt++) {
      const { rows } = await observer.pool.query<{ waiting: number }>(
        "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if (rows[0].waiting >= count) return;
      await delay(20);
    }
    throw new Error(`Expected ${count} session(s) waiting on a lock`);
  };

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
      imports: [TenantsModule],
    }).compile();
    connection = moduleRef.get<DatabaseConnection>(DATABASE_CONNECTION);
    runner = moduleRef.get<TransactionRunner>(TRANSACTION_RUNNER);
    observer = createDatabase(isolatedUrl.toString());

    for (const [id, slug] of [
      [tenantA, 'first-business'],
      [tenantB, 'second-business'],
    ]) {
      await observer.pool.query(
        "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'America/Argentina/Buenos_Aires', 'ARS')",
        [id, slug],
      );
    }
  }, 60_000);

  afterAll(async () => {
    try {
      await observer?.close();
      await moduleRef?.close();
    } finally {
      vi.unstubAllEnvs();
      try {
        if (created) {
          await admin.pool.query(
            `DROP DATABASE "${databaseName}" WITH (FORCE)`,
          );
        }
      } finally {
        await admin.close();
      }
    }
  });

  it('holds the tenant guard and a local lock_timeout before the work runs', async () => {
    await runner.runInTenant(tenantA, async (scope) => {
      // Another connection cannot take a conflicting lock on the tenant row...
      const conflicting = await observer.pool
        .query(
          'SELECT id FROM tenants WHERE id = $1 FOR NO KEY UPDATE NOWAIT',
          [tenantA],
        )
        .then(
          () => undefined,
          (error: unknown) => pgCode(error),
        );
      expect(conflicting).toBe('55P03');
      // ...while foreign-key checks, which take FOR KEY SHARE, still pass.
      const keyShare = await observer.pool.query(
        'SELECT id FROM tenants WHERE id = $1 FOR KEY SHARE NOWAIT',
        [tenantA],
      );
      expect(keyShare.rowCount).toBe(1);

      const timeout = await transactionOf(scope).execute('SHOW lock_timeout');
      expect(timeout.rows[0]).toEqual({ lock_timeout: '5s' });
    });

    // SET LOCAL ends with the transaction: the pooled connection is clean.
    expect(connection.pool.totalCount).toBe(1);
    const after = await connection.pool.query('SHOW lock_timeout');
    expect(after.rows[0]).toEqual({ lock_timeout: '0' });
  });

  it('runs two writers of the same tenant one after the other', async () => {
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let signalEntered!: () => void;
    const entered = new Promise<void>((resolve) => (signalEntered = resolve));

    const first = runner.runInTenant(tenantA, async (scope) => {
      order.push('first:start');
      await setBranding(scope, tenantA, 'first');
      signalEntered();
      await held;
      order.push('first:end');
    });
    await entered;

    const second = runner.runInTenant(tenantA, async (scope) => {
      order.push('second:start');
      await setBranding(scope, tenantA, 'second');
    });
    await waitForLockWaiters(1);
    expect(order).toEqual(['first:start']);

    // A writer of another tenant is not blocked by the first one.
    await runner.runInTenant(tenantB, (scope) =>
      setBranding(scope, tenantB, 'independent'),
    );
    expect(await branding(tenantB)).toBe('independent');

    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['first:start', 'first:end', 'second:start']);
    expect(await branding(tenantA)).toBe('second');
  });

  it('does not run the work when the tenant does not exist', async () => {
    const work = vi.fn(() => Promise.resolve());

    await expect(runner.runInTenant(randomUUID(), work)).rejects.toBeInstanceOf(
      TenantNotFoundError,
    );
    expect(work).not.toHaveBeenCalled();
  });

  it('rolls back writes made through the scope when the work fails', async () => {
    const before = await branding(tenantB);
    const failure = new Error('participant failed after writing');

    await expect(
      runner.runInTenant(tenantB, async (scope) => {
        await setBranding(scope, tenantB, 'must not persist');
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await branding(tenantB)).toBe(before);
  });

  it('rejects a participant that opens its own transaction and rolls back', async () => {
    const before = await branding(tenantB);

    await expect(
      runner.runInTenant(tenantB, async (scope) => {
        await setBranding(scope, tenantB, 'must not persist');
        await runner.runInTenant(tenantB, () => Promise.resolve());
      }),
    ).rejects.toThrow(/already open/);
    expect(await branding(tenantB)).toBe(before);
  });

  it('rejects a scope used after its transaction ended', async () => {
    const leaked = await runner.runInTenant(tenantB, (scope) =>
      Promise.resolve(scope),
    );

    expect(() => transactionOf(leaked)).toThrow(/not open/);
  });

  it('bounds the wait for the tenant guard with lock_timeout', async () => {
    const shortRunner = new DrizzleTransactionRunner(
      connection.db,
      new DrizzleTenantGuard(),
      200,
    );
    const holder = await observer.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [
        tenantA,
      ]);
      const work = vi.fn(() => Promise.resolve());

      const error = await shortRunner.runInTenant(tenantA, work).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(pgCode(error)).toBe('55P03');
      expect(work).not.toHaveBeenCalled();
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
  });
});
