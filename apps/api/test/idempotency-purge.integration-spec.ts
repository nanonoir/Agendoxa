import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  purgeExpiredIdempotencyBatch,
  runIdempotencyPurge,
} from '../src/platform/http/idempotency/purge-expired-idempotency.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}
const suffix = randomUUID().replaceAll('-', '');
const databaseName = `agendoxa_purge_it_${suffix}`;
const roleName = `purge_role_${suffix.slice(0, 16)}`;
const rolePassword = `pw${suffix}`;
const isolated = new URL(testUrl);
isolated.pathname = `/${databaseName}`;
const maintenance = new URL(isolated);
maintenance.username = roleName;
maintenance.password = rolePassword;
const migrations = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);

describe('expired HTTP idempotency purge (PLT-01, TD-09)', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolated.toString());
  let created = false;
  let roleCreated = false;
  let tenantId: string;
  let userId: string;

  /** `expires` is a trusted SQL expression evaluated by PostgreSQL. */
  async function insert(expires: string, operation = 'op') {
    const key = randomUUID();
    await observer.pool.query(
      `INSERT INTO http_idempotency_records (tenant_id, user_id, operation, key, fingerprint, response_status, response_body, expires_at)
       VALUES ($1, $2, $3, $4, repeat('a', 64), 201, '{"secret":"body"}', ${expires})`,
      [tenantId, userId, operation, key],
    );
    return key;
  }
  const remaining = async () =>
    (
      await observer.pool.query<{ key: string }>(
        'SELECT key FROM http_idempotency_records ORDER BY key',
      )
    ).rows.map((row) => row.key);
  const clear = () =>
    observer.pool.query('DELETE FROM http_idempotency_records');
  const config = (batchSize: number, timeoutMs = 5_000) => ({
    connectionString: maintenance.toString(),
    batchSize,
    timeoutMs,
  });

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder: migrations });
    tenantId = randomUUID();
    userId = randomUUID();
    await observer.pool.query(
      "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'UTC', 'ARS')",
      [tenantId, `purge-${tenantId}`],
    );
    await observer.pool.query(
      "INSERT INTO users (id, email, full_name, credential_ref) VALUES ($1, $2, 'Synthetic person', 'x')",
      [userId, `${userId}@example.test`],
    );
    await admin.pool.query(
      `CREATE ROLE "${roleName}" LOGIN PASSWORD '${rolePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE`,
    );
    roleCreated = true;
    await observer.pool.query(`
      REVOKE ALL ON DATABASE "${databaseName}" FROM PUBLIC;
      GRANT CONNECT ON DATABASE "${databaseName}" TO "${roleName}";
      GRANT USAGE ON SCHEMA public TO "${roleName}";
      GRANT SELECT (tenant_id, user_id, operation, key, expires_at),
            UPDATE (expires_at), DELETE
        ON http_idempotency_records TO "${roleName}";
    `);
  }, 60_000);

  afterAll(async () => {
    try {
      await observer.close();
      if (created) {
        await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
      if (roleCreated) await admin.pool.query(`DROP ROLE "${roleName}"`);
    } finally {
      await admin.close();
    }
  });

  it('deletes only expired rows and leaves fresh and active ones', async () => {
    await clear();
    const expired = await insert("now() - interval '1 second'");
    const old = await insert("now() - interval '30 days'");
    const fresh = await insert("now() + interval '24 hours'");
    const soon = await insert("now() + interval '5 seconds'");
    const result = await runIdempotencyPurge(config(10));
    expect(result).toEqual({
      deleted: 2,
      batchSize: 10,
      backlogPossible: false,
    });
    const left = await remaining();
    expect(left.sort()).toEqual([fresh, soon].sort());
    expect(left).not.toContain(expired);
    expect(left).not.toContain(old);
  });

  it('honours the batch cap, oldest expiry first, and reports backlog', async () => {
    await clear();
    const keys: string[] = [];
    for (let i = 7; i >= 1; i -= 1) {
      keys.push(await insert(`now() - interval '${String(i)} hours'`));
    }
    const first = await runIdempotencyPurge(config(3));
    expect(first).toEqual({ deleted: 3, batchSize: 3, backlogPossible: true });
    // The three oldest (7h, 6h, 5h) went; the four newest remain.
    expect((await remaining()).sort()).toEqual(keys.slice(3).sort());
    expect((await runIdempotencyPurge(config(3))).deleted).toBe(3);
    const last = await runIdempotencyPurge(config(3));
    expect(last).toEqual({ deleted: 1, batchSize: 3, backlogPossible: false });
    expect(await remaining()).toEqual([]);
  });

  it('rejects a non-positive or oversized batch without touching rows', async () => {
    await clear();
    await insert("now() - interval '1 hour'");
    for (const size of [0, -1, 1.5, 5_001]) {
      await expect(
        purgeExpiredIdempotencyBatch(observer.pool, size),
      ).rejects.toThrow('Invalid idempotency purge batch size');
    }
    expect(await remaining()).toHaveLength(1);
  });

  it('uses the replay boundary: expires_at = now() is expired, one microsecond later is not', async () => {
    await clear();
    const client = await observer.pool.connect();
    try {
      await client.query('BEGIN');
      const key = (suffix: string) => `${randomUUID()}${suffix}`.slice(0, 40);
      const at = key('b1');
      const after = key('b2');
      for (const [k, expires] of [
        [at, 'now()'],
        [after, "now() + interval '1 microsecond'"],
      ] as const) {
        await client.query(
          `INSERT INTO http_idempotency_records (tenant_id, user_id, operation, key, fingerprint, response_status, expires_at)
           VALUES ($1, $2, 'op', $3, repeat('a', 64), 200, ${expires})`,
          [tenantId, userId, k],
        );
      }
      // Same transaction, so now() is identical to the stored boundary.
      expect(await purgeExpiredIdempotencyBatch(client, 10)).toBe(1);
      const { rows } = await client.query<{ key: string }>(
        'SELECT key FROM http_idempotency_records',
      );
      expect(rows.map((row) => row.key)).toEqual([after]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('skips rows locked by another transaction instead of waiting', async () => {
    await clear();
    const locked = await insert("now() - interval '2 hours'");
    const free = await insert("now() - interval '1 hour'");
    const holder = await observer.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        'SELECT key FROM http_idempotency_records WHERE key = $1 FOR UPDATE',
        [locked],
      );
      const started = Date.now();
      const result = await runIdempotencyPurge(config(10, 2_000));
      expect(Date.now() - started).toBeLessThan(1_500);
      expect(result.deleted).toBe(1);
      expect(await remaining()).toEqual([locked]);
      await holder.query('ROLLBACK');
    } finally {
      holder.release();
    }
    expect(free).not.toBe(locked);
    expect((await runIdempotencyPurge(config(10))).deleted).toBe(1);
    expect(await remaining()).toEqual([]);
  });

  it('two purges run independently without duplicating or losing deletions', async () => {
    await clear();
    for (let i = 0; i < 60; i += 1) {
      await insert(`now() - interval '${String(i + 1)} minutes'`);
    }
    const drain = async () => {
      let total = 0;
      for (;;) {
        const { deleted } = await runIdempotencyPurge(config(7));
        total += deleted;
        if (deleted === 0) return total;
      }
    };
    const [a, b] = await Promise.all([drain(), drain()]);
    expect(a + b).toBe(60);
    expect(await remaining()).toEqual([]);
  });

  it('coexists with key reuse: a locked expired row is replaced and the fresh record survives', async () => {
    await clear();
    const key = await insert("now() - interval '1 hour'");
    const reuse = await observer.pool.connect();
    try {
      // Same steps as the store when an expired key comes back.
      await reuse.query('BEGIN');
      await reuse.query('DELETE FROM http_idempotency_records WHERE key = $1', [
        key,
      ]);
      expect((await runIdempotencyPurge(config(10))).deleted).toBe(0);
      await reuse.query(
        `INSERT INTO http_idempotency_records (tenant_id, user_id, operation, key, fingerprint, response_status, expires_at)
         VALUES ($1, $2, 'op', $3, repeat('b', 64), 201, now() + interval '24 hours')`,
        [tenantId, userId, key],
      );
      await reuse.query('COMMIT');
    } catch (error) {
      await reuse.query('ROLLBACK');
      throw error;
    } finally {
      reuse.release();
    }
    expect((await runIdempotencyPurge(config(10))).deleted).toBe(0);
    const { rows } = await observer.pool.query<{ fingerprint: string }>(
      'SELECT fingerprint FROM http_idempotency_records WHERE key = $1',
      [key],
    );
    expect(rows).toEqual([{ fingerprint: 'b'.repeat(64) }]);
  });

  it('runs with a role that cannot read bodies or fingerprints, nor write rows', async () => {
    await clear();
    await insert("now() - interval '1 hour'");
    const role = createDatabase(maintenance.toString());
    try {
      await expect(
        role.pool.query('SELECT response_body FROM http_idempotency_records'),
      ).rejects.toThrow(/permission denied/);
      await expect(
        role.pool.query('SELECT fingerprint FROM http_idempotency_records'),
      ).rejects.toThrow(/permission denied/);
      await expect(
        role.pool.query(
          'UPDATE http_idempotency_records SET fingerprint = $1',
          ['c'.repeat(64)],
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(role.pool.query('SELECT 1 FROM tenants')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await role.close();
    }
    expect((await runIdempotencyPurge(config(10))).deleted).toBe(1);
  });

  it('fails, never reporting success, on bad credentials or a blocked table', async () => {
    await clear();
    await insert("now() - interval '1 hour'");
    const wrong = new URL(maintenance);
    wrong.password = 'wrong';
    await expect(
      runIdempotencyPurge({
        ...config(10),
        connectionString: wrong.toString(),
      }),
    ).rejects.toThrow();

    const blocker = await observer.pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        'LOCK TABLE http_idempotency_records IN ACCESS EXCLUSIVE MODE',
      );
      const started = Date.now();
      await expect(runIdempotencyPurge(config(10, 600))).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(3_000);
      await blocker.query('ROLLBACK');
    } finally {
      blocker.release();
    }
    expect(await remaining()).toHaveLength(1);
  });
});
