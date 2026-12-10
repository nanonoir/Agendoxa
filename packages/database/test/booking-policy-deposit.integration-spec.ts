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

const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
const testDatabaseUrl = new URL(testUrl);
const admin = new pg.Pool({ connectionString: testUrl, max: 1 });
let previousFolder: string;

beforeAll(async () => {
  previousFolder = await mkdtemp(join(tmpdir(), 'agendoxa-deposit-chain-'));
  await cp(migrationsFolder, previousFolder, { recursive: true });
  const journalPath = join(previousFolder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 7);
  expect(journal.entries.at(-1)?.tag).toBe('0007_availability-history');
  await writeFile(journalPath, JSON.stringify(journal));
});

afterAll(async () => {
  try {
    await admin.end();
  } finally {
    if (previousFolder) {
      await rm(previousFolder, { recursive: true, force: true });
    }
  }
});

async function withDevelopDatabase(run: (pool: pg.Pool) => Promise<void>) {
  const databaseName = `agendoxa_td03_it_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(testDatabaseUrl);
  url.pathname = `/${databaseName}`;
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: previousFolder });
    await run(pool);
  } finally {
    try {
      await pool.end();
    } finally {
      await admin.query(`DROP DATABASE "${databaseName}"`);
    }
  }
}

async function insertTenantPolicy(
  pool: pg.Pool,
  mode: string | null,
  value: string | null,
) {
  const tenantId = randomUUID();
  const id = randomUUID();
  await pool.query(
    `INSERT INTO tenants (id, name, slug, timezone, currency)
     VALUES ($1, 'Deposit migration', $2, 'UTC', 'ARS')`,
    [tenantId, `deposit-${tenantId}`],
  );
  await pool.query(
    `INSERT INTO booking_policies (id, tenant_id, scope, deposit_mode, deposit_value)
     VALUES ($1, $2, 'TENANT', $3, $4)`,
    [id, tenantId, mode, value],
  );
  return { id, tenant_id: tenantId, deposit_mode: mode, deposit_value: value };
}

async function storedPolicies(pool: pg.Pool) {
  const { rows } = await pool.query(
    'SELECT id, tenant_id, deposit_mode, deposit_value FROM booking_policies',
  );
  return rows;
}

async function hasValidatedDepositRule(pool: pg.Pool) {
  const { rows } = await pool.query<{ convalidated: boolean }>(
    `SELECT convalidated FROM pg_constraint
     WHERE conrelid = 'booking_policies'::regclass
       AND conname = 'booking_policies_deposit_rule'`,
  );
  return rows[0]?.convalidated;
}

describe('deposit constraint migration over develop through 0007', () => {
  it('preserves valid legacy policies on upgrade and on repeated migration', async () => {
    await withDevelopDatabase(async (pool) => {
      const expected = [
        await insertTenantPolicy(pool, null, null),
        await insertTenantPolicy(pool, 'DISABLED', null),
        await insertTenantPolicy(pool, 'FIXED', '19.95'),
        await insertTenantPolicy(pool, 'PERCENTAGE', '100.00'),
      ];
      for (let attempt = 0; attempt < 2; attempt++) {
        await migrate(drizzle(pool), { migrationsFolder });
        expect(await hasValidatedDepositRule(pool)).toBe(true);
        const policies = await storedPolicies(pool);
        expect(policies).toHaveLength(expected.length);
        expect(policies).toEqual(expect.arrayContaining(expected));
      }
    });
  });

  it.each([
    ['FIXED', '0.00'],
    [null, '5.00'],
    ['DISABLED', '5.00'],
    ['PERCENTAGE', null],
  ])(
    'rejects legacy deposit (%s, %s) and supports manual correction and retry',
    async (mode, value) => {
      await withDevelopDatabase(async (pool) => {
        const policy = await insertTenantPolicy(pool, mode, value);
        await expect(
          migrate(drizzle(pool), { migrationsFolder }),
        ).rejects.toMatchObject({
          cause: {
            code: '23514',
            constraint: 'booking_policies_deposit_rule',
            message:
              'Existing booking policies have an invalid deposit mode/value pair.',
            detail: `First invalid booking policy id: ${policy.id}.`,
            hint: 'Correct the deposit mode and value according to the intended policy, then rerun the migration.',
          },
        });
        expect(await storedPolicies(pool)).toEqual([policy]);
        expect(await hasValidatedDepositRule(pool)).toBeUndefined();

        // Simulate an operator who confirmed that the policy requires a fixed deposit.
        await pool.query(
          "UPDATE booking_policies SET deposit_mode = 'FIXED', deposit_value = 15 WHERE id = $1",
          [policy.id],
        );
        await migrate(drizzle(pool), { migrationsFolder });
        expect(await hasValidatedDepositRule(pool)).toBe(true);
        expect(await storedPolicies(pool)).toEqual([
          { ...policy, deposit_mode: 'FIXED', deposit_value: '15.00' },
        ]);
      });
    },
  );
});
