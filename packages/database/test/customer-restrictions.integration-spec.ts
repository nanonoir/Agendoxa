import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
const admin = new pg.Pool({ connectionString: testUrl, max: 1 });

afterAll(() => admin.end());

async function withDatabase(work: (pool: pg.Pool) => Promise<void>) {
  const name = 'agendoxa_cli01_it_' + randomUUID().replaceAll('-', '');
  const url = new URL(testUrl!);
  url.pathname = '/' + name;
  await admin.query('CREATE DATABASE "' + name + '"');
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  try {
    await work(pool);
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE "' + name + '"');
  }
}

async function seedCustomer(pool: pg.Pool) {
  const tenantId = randomUUID();
  const customerId = randomUUID();
  const membershipId = randomUUID();
  await pool.query(
    `INSERT INTO tenants (id, name, slug, timezone, currency)
     VALUES ($1, 'CLI-01 tenant', $2, 'UTC', 'ARS')`,
    [tenantId, 'cli-01-' + tenantId],
  );
  await pool.query(
    `WITH account AS (
       INSERT INTO users (email, full_name) VALUES ($1, 'CLI-01 actor') RETURNING id
     ), role AS (
       INSERT INTO roles (tenant_id, name, system_key, is_protected)
       VALUES ($2, 'Admin', 'ADMIN', true) RETURNING id
     )
     INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id)
     SELECT $3, $2, account.id, role.id FROM account CROSS JOIN role`,
    [membershipId + '@example.test', tenantId, membershipId],
  );
  const phone = '+12025550196';
  await pool.query(
    `INSERT INTO customers (id, tenant_id, full_name, phone)
     VALUES ($1, $2, 'Existing customer', $3)`,
    [customerId, tenantId, phone],
  );
  return { customerId, tenantId, membershipId, phone };
}

async function expectPermissionCatalog(pool: pg.Pool) {
  const { rows } = await pool.query(
    `SELECT key, is_delegable FROM permissions
     WHERE key IN ('customers.manage', 'customers.restrict') ORDER BY key`,
  );
  expect(rows).toEqual([
    { key: 'customers.manage', is_delegable: true },
    { key: 'customers.restrict', is_delegable: true },
  ]);
}

describe('customer restriction migration', () => {
  it('upgrades a populated database from the preceding chain and can be rerun', async () => {
    const previousFolder = await mkdtemp(
      join(tmpdir(), 'agendoxa-cli01-chain-'),
    );
    try {
      await cp(migrationsFolder, previousFolder, { recursive: true });
      const path = join(previousFolder, 'meta', '_journal.json');
      const journal = JSON.parse(await readFile(path, 'utf8')) as {
        entries: { tag: string }[];
      };
      const cutoff = journal.entries.findIndex(({ tag }) =>
        tag.endsWith('_customer-restrictions'),
      );
      expect(cutoff).toBeGreaterThan(0);
      journal.entries = journal.entries.slice(0, cutoff);
      await writeFile(path, JSON.stringify(journal), 'utf8');

      await withDatabase(async (pool) => {
        const db = drizzle(pool);
        await migrate(db, { migrationsFolder: previousFolder });
        const customer = await seedCustomer(pool);
        await migrate(db, { migrationsFolder });
        await migrate(db, { migrationsFolder });
        expect(
          (
            await pool.query(
              'SELECT full_name, phone FROM customers WHERE id = $1 AND tenant_id = $2',
              [customer.customerId, customer.tenantId],
            )
          ).rows,
        ).toEqual([{ full_name: 'Existing customer', phone: customer.phone }]);
        expect(
          (await pool.query('SELECT id FROM customer_restrictions')).rows,
        ).toEqual([]);
        await expectPermissionCatalog(pool);
      });
    } finally {
      await rm(previousFolder, { recursive: true, force: true });
    }
  });

  it('enforces tenant references, closure metadata and one active restriction on a fresh database', async () => {
    await withDatabase(async (pool) => {
      await migrate(drizzle(pool), { migrationsFolder });
      await expectPermissionCatalog(pool);
      const a = await seedCustomer(pool);
      const b = await seedCustomer(pool);
      const apply = (tenantId: string, customerId: string, actorId: string) =>
        pool.query<{ id: string }>(
          `INSERT INTO customer_restrictions (tenant_id, customer_id, kind, reason, applied_by_membership_id)
           VALUES ($1, $2, 'BLOCKED', 'Applied', $3) RETURNING id`,
          [tenantId, customerId, actorId],
        );
      await expect(
        apply(a.tenantId, b.customerId, a.membershipId),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'customer_restrictions_customer_fk',
      });
      await expect(
        apply(a.tenantId, a.customerId, b.membershipId),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'customer_restrictions_applied_by_fk',
      });

      const {
        rows: [active],
      } = await apply(a.tenantId, a.customerId, a.membershipId);
      await expect(
        apply(a.tenantId, a.customerId, a.membershipId),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'customer_restrictions_active_key',
      });
      await expect(
        apply(b.tenantId, b.customerId, b.membershipId),
      ).resolves.toMatchObject({ rowCount: 1 });
      const close = (actorId: string, reason: string | null, offset: string) =>
        pool.query(
          `UPDATE customer_restrictions SET removed_by_membership_id = $1,
           removal_reason = $2, effective_to = effective_from + $3::interval WHERE id = $4`,
          [actorId, reason, offset, active!.id],
        );
      await expect(
        close(b.membershipId, 'Removed', '0 seconds'),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'customer_restrictions_removed_by_fk',
      });
      for (const [reason, offset] of [
        [null, '0 seconds'],
        ['Removed', '-1 second'],
      ] as const) {
        await expect(
          close(a.membershipId, reason, offset),
        ).rejects.toMatchObject({
          code: '23514',
          constraint: 'customer_restrictions_closure',
        });
      }
      await close(a.membershipId, 'Removed', '0 seconds');
      await expect(
        apply(a.tenantId, a.customerId, a.membershipId),
      ).resolves.toMatchObject({ rowCount: 1 });
    });
  });
});
