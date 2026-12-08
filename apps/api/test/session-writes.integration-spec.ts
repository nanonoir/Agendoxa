import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  createDatabase,
  userSessions,
  type DatabaseConnection,
} from '@agendoxa/database';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DrizzleSessionReader } from '../src/modules/identity/adapters/out/persistence/drizzle-session-reader.js';
import {
  DrizzleSessionWriter,
  SessionStoreError,
} from '../src/modules/identity/adapters/out/persistence/drizzle-session-writer.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_sessions_api_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);
const verifier = 'synthetic-verifier-marker';
const now = new Date('2030-01-01T00:00:00Z');
const clock = { now: () => now };

const newSession = (expiresAt = new Date('2030-01-31T00:00:00Z')) => ({
  tokenDigest: randomBytes(32).toString('hex'),
  csrfToken: randomBytes(32).toString('base64url'),
  issuedAt: new Date('2029-12-31T00:00:00Z'),
  expiresAt,
});

const failureOf = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

/** Only the SQLSTATE survives: no cause, SQL, table or session secrets. */
const expectRedacted = (
  failure: unknown,
  sqlState: string | null,
  secrets: string[],
) => {
  expect(failure).toBeInstanceOf(SessionStoreError);
  const error = failure as SessionStoreError;
  expect(error.sqlState).toBe(sqlState);
  expect(error.cause).toBeUndefined();
  const text = `${error.stack} ${JSON.stringify(error)}`;
  for (const secret of [...secrets, 'user_sessions']) {
    expect(text).not.toContain(secret);
  }
};

describe('session issuance and logout on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  let created = false;
  let connection: DatabaseConnection;
  let observer: DatabaseConnection;
  let writer: DrizzleSessionWriter;

  const person = async () => {
    const id = randomUUID();
    await observer.pool.query(
      "INSERT INTO users (id, email, full_name, credential_ref) VALUES ($1, $2, 'Synthetic person', $3)",
      [id, `${id}@example.test`, verifier],
    );
    return id;
  };
  const issue = (
    userId: string,
    session = newSession(),
    verifiedSnapshot = verifier,
    by = writer,
  ) => by.issue({ userId, verifiedSnapshot, session });
  const issued = async (userId: string, session = newSession()) => {
    await expect(issue(userId, session)).resolves.toBe('committed');
    return session.tokenDigest;
  };
  /** Read on another connection: digest and revocation of every session. */
  const stored = async (userId: string) => {
    const { rows } = await observer.pool.query<{
      token_digest: string;
      revoked_at: Date | null;
    }>(
      'SELECT token_digest, revoked_at FROM user_sessions WHERE user_id = $1',
      [userId],
    );
    return new Map(rows.map((row) => [row.token_digest, row.revoked_at]));
  };

  /** Bounded wait until `count` backends of this database wait on a lock. */
  const waiting = async (count: number) => {
    for (let attempt = 0; attempt < 250; attempt++) {
      const { rows } = await observer.pool.query<{ waiting: number }>(
        "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if (rows[0].waiting >= count) return;
      await delay(20);
    }
    throw new Error(`Expected ${count} backend(s) waiting on a lock`);
  };

  /** Runs `during` while another transaction holds what `statement` locked. */
  const holding = async (
    statement: string,
    values: unknown[],
    during: () => Promise<void>,
  ) => {
    const holder = await observer.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(statement, values);
      await during();
      await holder.query('COMMIT');
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
  };
  const lockUser = 'SELECT id FROM users WHERE id = $1 FOR UPDATE';

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    connection = createDatabase(isolatedUrl.toString());
    observer = createDatabase(isolatedUrl.toString());
    await migrate(connection.db, { migrationsFolder });
    writer = new DrizzleSessionWriter(connection.pool);
  }, 60_000);

  afterAll(async () => {
    try {
      await connection?.close();
      await observer?.close();
      if (created) {
        await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
    } finally {
      await admin.close();
    }
  });

  it('persists independent sessions that a fresh pool can read', async () => {
    const userId = await person();
    const session = newSession();
    await issued(userId, session);
    await issued(userId);

    expect((await stored(userId)).size).toBe(2);
    const fresh = createDatabase(isolatedUrl.toString());
    try {
      await expect(
        new DrizzleSessionReader(fresh.db).findByDigest(session.tokenDigest),
      ).resolves.toEqual({ ...session, userId, revokedAt: null });
    } finally {
      await fresh.close();
    }
  });

  it('rechecks status and the exact credential after waiting for the user', async () => {
    for (const change of [
      "credential_ref = 'replaced-verifier'",
      "status = 'DISABLED'",
    ]) {
      const userId = await person();
      let result!: Promise<unknown>;
      await holding(
        `UPDATE users SET ${change} WHERE id = $1`,
        [userId],
        async () => {
          result = issue(userId);
          await waiting(1);
        },
      );

      await expect(result).resolves.toBe('rejected');
      expect((await stored(userId)).size).toBe(0);
    }
    await expect(issue(randomUUID())).resolves.toBe('rejected');
    await expect(
      issue(await person(), newSession(), verifier.toUpperCase()),
    ).resolves.toBe('rejected');
  });

  it('holds the user row before touching sessions, until commit', async () => {
    const userId = await person();
    const first = await issued(userId);
    for (const start of [
      () => issue(userId),
      () => writer.revokePresented(first, clock),
    ]) {
      let write!: Promise<unknown>;
      let change!: Promise<unknown>;
      // Blocks session writes but not reads, so the writer stops mid-way.
      await holding(
        'LOCK TABLE user_sessions IN EXCLUSIVE MODE',
        [],
        async () => {
          write = start();
          await waiting(1);
          change = observer.pool.query(
            "UPDATE users SET full_name = 'Renamed' WHERE id = $1",
            [userId],
          );
          await waiting(2);
        },
      );
      await Promise.all([write, change]);
    }
    const sessions = await stored(userId);
    expect(sessions.size).toBe(2);
    expect(sessions.get(first)).toEqual(now);
  });

  it('revokes only the presented session, once', async () => {
    const userId = await person();
    const otherId = await person();
    const presented = await issued(userId);
    const sibling = await issued(userId);
    const foreign = await issued(otherId);

    // Both discover the owner before either can lock it.
    let attempts!: Promise<boolean[]>;
    await holding(lockUser, [userId], async () => {
      attempts = Promise.all([
        writer.revokePresented(presented, clock),
        writer.revokePresented(presented, clock),
      ]);
      await waiting(2);
    });

    expect((await attempts).filter(Boolean)).toHaveLength(1);
    expect(await stored(userId)).toEqual(
      new Map([
        [presented, now],
        [sibling, null],
      ]),
    );
    expect(await stored(otherId)).toEqual(new Map([[foreign, null]]));
    await expect(
      writer.revokePresented(newSession().tokenDigest, clock),
    ).resolves.toBe(false);

    await observer.pool.query(
      "UPDATE users SET status = 'DISABLED' WHERE id = $1",
      [otherId],
    );
    await expect(writer.revokePresented(foreign, clock)).resolves.toBe(false);
    expect(await stored(otherId)).toEqual(new Map([[foreign, null]]));
  });

  it('reads the clock under the lock, so expiry during the wait wins', async () => {
    const userId = await person();
    const session = newSession(new Date(now.getTime() + 1_000));
    await issued(userId, session);
    let current = now;
    const read = vi.fn(() => current);
    let result!: Promise<boolean>;

    await holding(lockUser, [userId], async () => {
      result = writer.revokePresented(session.tokenDigest, { now: read });
      await waiting(1);
      expect(read).not.toHaveBeenCalled();
      current = session.expiresAt;
    });

    await expect(result).resolves.toBe(false);
    expect(await stored(userId)).toEqual(
      new Map([[session.tokenDigest, null]]),
    );
  });

  it('bounds the lock wait and leaves sessions and the pool intact', async () => {
    const userId = await person();
    const digest = await issued(userId);
    const impatient = new DrizzleSessionWriter(connection.pool, 200);

    await holding(lockUser, [userId], async () => {
      for (const attempt of [
        () => issue(userId, newSession(), verifier, impatient),
        () => impatient.revokePresented(digest, clock),
      ]) {
        const error = await failureOf(attempt());
        expect(error).toBeInstanceOf(SessionStoreError);
        expect(error).toMatchObject({ sqlState: '55P03' });
      }
    });

    expect(await stored(userId)).toEqual(new Map([[digest, null]]));
    const setting = await connection.pool.query('SHOW lock_timeout');
    expect(setting.rows[0]).toEqual({ lock_timeout: '0' });
    expect(connection.pool.totalCount).toBe(connection.pool.idleCount);
    await expect(writer.revokePresented(digest, clock)).resolves.toBe(true);
  });

  it('does not report an EPIPE transport code as SQLSTATE', async () => {
    const userId = await person();
    const marker = 'synthetic-transport-details';
    const transport = Object.assign(new Error(marker), { code: 'EPIPE' });
    const connect = vi.spyOn(connection.pool, 'connect');
    try {
      for (const error of [
        transport,
        new Error(marker, { cause: transport }),
      ]) {
        connect.mockRejectedValueOnce(error);
        expectRedacted(await failureOf(issue(userId)), null, [marker, 'EPIPE']);
      }
    } finally {
      connect.mockRestore();
    }
    expect(await stored(userId)).toEqual(new Map());
  });

  it('redacts a duplicate digest, whose driver error quotes the insert', async () => {
    const userId = await person();
    const session = newSession();
    const secrets = [session.tokenDigest, session.csrfToken];
    await issued(userId, session);
    // Control: the same insert outside the writer exposes all of this.
    const driver = (await failureOf(
      connection.db.insert(userSessions).values({ ...session, userId }),
    )) as Error;
    expect(driver.cause).toMatchObject({ code: '23505' });
    for (const secret of [...secrets, 'user_sessions']) {
      expect(driver.message).toContain(secret);
    }

    expectRedacted(await failureOf(issue(userId, session)), '23505', secrets);
    expect(await stored(userId)).toEqual(
      new Map([[session.tokenDigest, null]]),
    );
    expect(connection.pool.totalCount).toBe(connection.pool.idleCount);
  });

  it('rolls back a failed commit and reports it without SQL or secrets', async () => {
    const userId = await person();
    const digest = await issued(userId);
    const session = newSession();
    // Deferred, so the write succeeds and the COMMIT is what fails.
    await observer.pool.query(`
      CREATE FUNCTION fail_commit() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$;
      CREATE CONSTRAINT TRIGGER fail_commit AFTER INSERT OR UPDATE
        ON user_sessions DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION fail_commit()`);
    try {
      for (const attempt of [
        () => issue(userId, session),
        () => writer.revokePresented(digest, clock),
      ]) {
        expectRedacted(await failureOf(attempt()), 'P0001', [
          digest,
          session.tokenDigest,
          session.csrfToken,
        ]);
      }
    } finally {
      await observer.pool.query('DROP FUNCTION fail_commit() CASCADE');
    }
    expect(await stored(userId)).toEqual(new Map([[digest, null]]));
  });
});
