import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  createDatabase,
  tenants,
  type DatabaseConnection,
} from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import type { ArgumentsHost } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import { TenantsModule } from '../src/modules/tenants/index.js';
import { ProblemDetailsFilter } from '../src/platform/http/problem-details.filter.js';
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

// `pg` types without a direct dependency on `pg`: the callback overload of
// `connect` names the pooled client.
type Pool = DatabaseConnection['pool'];
type PoolClient = NonNullable<Parameters<Parameters<Pool['connect']>[0]>[1]>;

const tenantA = randomUUID();
const tenantB = randomUUID();

/** PostgreSQL error code, whether or not Drizzle wrapped the driver error. */
function pgCode(error: unknown): string | undefined {
  const value = error as { code?: string; cause?: { code?: string } };
  return value.code ?? value.cause?.code;
}

/** The problem the HTTP filter writes for an error, with its status. */
function problemFor(error: unknown): { status?: number; body: unknown } {
  let status: number | undefined;
  let body = '';
  const response = {
    status: (value: number) => ((status = value), response),
    setHeader: () => response,
    type: () => response,
    send: (value: string) => ((body = value), response),
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ method: 'GET', path: '/', header: () => undefined }),
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  new ProblemDetailsFilter().catch(error, host);
  return { status, body: JSON.parse(body) as unknown };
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
          // `pool.end()` resolves before its sockets close. Give those sessions
          // a bounded moment to end, so FORCE does not terminate them midway
          // (57P01 reaches the pool as an idle-connection error).
          for (let attempt = 0; attempt < 100; attempt++) {
            const { rows } = await admin.pool.query<{ sessions: number }>(
              'SELECT count(*)::int AS sessions FROM pg_stat_activity WHERE datname = $1',
              [databaseName],
            );
            if (rows[0].sessions === 0) break;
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
    try {
      await waitForLockWaiters(1);
      expect(order).toEqual(['first:start']);

      // A writer of another tenant is not blocked by the first one.
      await runner.runInTenant(tenantB, (scope) =>
        setBranding(scope, tenantB, 'independent'),
      );
      expect(await branding(tenantB)).toBe('independent');
    } finally {
      // Ends the first writer even when an assertion fails, so its connection
      // and row lock do not leak into later tests.
      release();
      await Promise.allSettled([first, second]);
    }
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
      connection.pool,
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
      // The real driver error, however Drizzle wraps it, reaches HTTP as a
      // 409 problem without SQL (#74).
      const problem = problemFor(error);
      expect(problem.status).toBe(409);
      expect(problem.body).toMatchObject({
        code: 'conflict',
        reason: 'resource_busy',
      });
      expect(JSON.stringify(problem.body)).not.toMatch(/tenants|lock timeout/);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
  });

  describe('when a transaction statement fails on the connection', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /**
     * The next connection the runner checks out fails `statement`, as a broken
     * connection would; every other statement reaches PostgreSQL. Returns the
     * arguments of each `release` of that connection (`true` destroys it).
     */
    const failNext = (
      statement: 'begin' | 'commit' | 'rollback',
      failure: Error,
    ) => {
      const releases: unknown[] = [];
      const pool = connection.pool;
      const connect = pool.connect.bind(pool) as () => Promise<PoolClient>;
      vi.spyOn(pool, 'connect').mockImplementationOnce((async () => {
        const client = await connect();
        const release = client.release.bind(client);
        vi.spyOn(client, 'release').mockImplementation((destroy) => {
          releases.push(destroy);
          release(destroy);
        });
        const query = client.query.bind(client) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        vi.spyOn(client, 'query').mockImplementation(((
          config: unknown,
          ...rest: unknown[]
        ) => {
          const text =
            typeof config === 'string'
              ? config
              : (config as { text?: string }).text;
          return text?.trim().toLowerCase() === statement
            ? Promise.reject(failure)
            : query(config, ...rest);
        }) as PoolClient['query']);
        return client;
      }) as Pool['connect']);
      return releases;
    };

    /** Bounded wait until no session of this database is left in a transaction. */
    const waitForNoOpenTransactions = async () => {
      for (let attempt = 0; attempt < 250; attempt++) {
        const { rows } = await observer.pool.query<{ open: number }>(
          "SELECT count(*)::int AS open FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'",
        );
        if (rows[0].open === 0) return;
        await delay(20);
      }
      throw new Error('A session is still idle in a transaction');
    };

    /** Every slot of the pool can still be checked out within its timeout. */
    const expectFullCapacity = async () => {
      const pool = connection.pool;
      expect(pool.totalCount - pool.idleCount).toBe(0);
      const clients = await Promise.all(
        Array.from({ length: pool.options.max ?? 10 }, () => pool.connect()),
      );
      for (const client of clients) client.release();
    };

    it('returns the pool slot and skips the work when BEGIN fails', async () => {
      const failure = new Error('simulated BEGIN failure');
      const releases = failNext('begin', failure);
      const work = vi.fn(() => Promise.resolve());

      const error = await runner.runInTenant(tenantA, work).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      // Drizzle wraps the driver error; the original stays as its cause.
      expect([error, (error as { cause?: unknown }).cause]).toContain(failure);
      expect(work).not.toHaveBeenCalled();
      // Released exactly once, and discarded: its session state is unknown.
      expect(releases).toEqual([true]);
      await expectFullCapacity();
      await expect(
        runner.runInTenant(tenantA, () => Promise.resolve('recovered')),
      ).resolves.toBe('recovered');
    }, 15_000);

    it('discards the connection without retrying the work when COMMIT fails', async () => {
      const before = await branding(tenantB);
      const failure = new Error('simulated COMMIT failure');
      const releases = failNext('commit', failure);
      const work = vi.fn((scope: TransactionScope) =>
        setBranding(scope, tenantB, 'must not persist'),
      );

      const error = await runner.runInTenant(tenantB, work).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect([error, (error as { cause?: unknown }).cause]).toContain(failure);
      // The work ran once and is not run again after the failed COMMIT.
      expect(work).toHaveBeenCalledTimes(1);
      // A failed COMMIT leaves the session state unknown: destroyed once.
      expect(releases).toEqual([true]);
      await waitForNoOpenTransactions();
      expect(await branding(tenantB)).toBe(before);
      await expectFullCapacity();
      await expect(
        runner.runInTenant(tenantB, () => Promise.resolve('recovered')),
      ).resolves.toBe('recovered');
      expect(work).toHaveBeenCalledTimes(1);
    }, 15_000);

    it('keeps the original error and discards the connection when ROLLBACK fails', async () => {
      const before = await branding(tenantB);
      const original = new Error('participant failed after writing');
      const releases = failNext(
        'rollback',
        new Error('simulated ROLLBACK failure'),
      );

      await expect(
        runner.runInTenant(tenantB, async (scope) => {
          await setBranding(scope, tenantB, 'must not persist');
          throw original;
        }),
      ).rejects.toBe(original);
      // Never handed back with its transaction open: it is destroyed once, and
      // PostgreSQL rolls back when the session ends.
      expect(releases).toEqual([true]);
      await waitForNoOpenTransactions();
      expect(await branding(tenantB)).toBe(before);
      await expectFullCapacity();
    }, 15_000);
  });
});
