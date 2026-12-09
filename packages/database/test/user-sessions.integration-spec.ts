import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_sessions_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
const userId = randomUUID();
const csrf = 'c'.repeat(43);

describe('session migration over the preceding chain', () => {
  const admin = new pg.Pool({ connectionString: testUrl, max: 1 });
  const pool = new pg.Pool({ connectionString: isolatedUrl.toString() });
  let created = false;
  let previousFolder: string | undefined;

  const insert = (overrides: Record<string, unknown> = {}) => {
    const row = {
      token_digest: 'a'.repeat(64),
      user_id: userId,
      csrf_token: csrf,
      issued_at: '2030-01-01T00:00:00Z',
      expires_at: '2030-01-31T00:00:00Z',
      ...overrides,
    };
    return pool.query(
      `INSERT INTO user_sessions (${Object.keys(row).join(', ')}) VALUES ($1, $2, $3, $4, $5)`,
      Object.values(row),
    );
  };

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    // Upgrade from the integrated chain, including CAT-01 but not sessions.
    previousFolder = await mkdtemp(join(tmpdir(), 'agendoxa-chain-'));
    await cp(migrationsFolder, previousFolder, { recursive: true });
    const journalPath = join(previousFolder, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 5);
    expect(journal.entries.at(-1)?.tag).toBe('0005_catalog-query-indexes');
    await writeFile(journalPath, JSON.stringify(journal));

    await migrate(drizzle(pool), { migrationsFolder: previousFolder });
    const prior = await pool.query(
      "SELECT to_regclass('public.user_sessions') AS sessions",
    );
    expect(prior.rows).toEqual([{ sessions: null }]);
    await pool.query(
      "INSERT INTO users (id, email, full_name, credential_ref) VALUES ($1, 'existing@example.test', 'Existing person', 'legacy-value')",
      [userId],
    );
    await migrate(drizzle(pool), { migrationsFolder });
  });

  afterAll(async () => {
    await pool.end();
    try {
      if (created) await admin.query(`DROP DATABASE "${databaseName}"`);
    } finally {
      await admin.end();
      if (previousFolder) {
        await rm(previousFolder, { recursive: true, force: true });
      }
    }
  });

  it('keeps existing users untouched and indexes sessions by user', async () => {
    const users = await pool.query(
      'SELECT email, credential_ref FROM users WHERE id = $1',
      [userId],
    );
    expect(users.rows).toEqual([
      { email: 'existing@example.test', credential_ref: 'legacy-value' },
    ]);
    const indexes = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'user_sessions' ORDER BY indexname",
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual([
      'user_sessions_pkey',
      'user_sessions_user_id_idx',
    ]);
  });

  it('enforces a unique digest, a real user and well-formed values', async () => {
    await insert();
    await insert({ token_digest: 'b'.repeat(64) });

    await expect(insert()).rejects.toMatchObject({
      constraint: 'user_sessions_pkey',
    });
    for (const [overrides, constraint] of [
      [{ user_id: randomUUID() }, 'user_sessions_user_id_users_id_fk'],
      // A cookie token is 43 base64url characters, never a digest.
      [{ token_digest: 'A'.repeat(43) }, 'user_sessions_token_digest_format'],
      [{ csrf_token: '' }, 'user_sessions_csrf_token_format'],
      [
        { expires_at: '2030-01-01T00:00:00Z' },
        'user_sessions_expiry_after_issue',
      ],
    ] as const) {
      await expect(
        insert({ token_digest: 'd'.repeat(64), ...overrides }),
      ).rejects.toMatchObject({ constraint });
    }
    await expect(
      pool.query('DELETE FROM users WHERE id = $1', [userId]),
    ).rejects.toMatchObject({
      constraint: 'user_sessions_user_id_users_id_fk',
    });
  });
});
