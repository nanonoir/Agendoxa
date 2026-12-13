import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CUSTOMERS,
  DemoTenantError,
  provisionDemoTenant,
} from '../scripts/demo-tenant-provision.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_demo_it_${randomUUID().replaceAll('-', '')}`;
const admin = new pg.Pool({ connectionString: testUrl, max: 1 });
let pool: pg.Pool;

// A Wednesday 10:00 in Buenos Aires: past, today and future days all apply.
const now = new Date('2026-12-16T13:00:00Z');
const demo = { id: randomUUID(), slug: 'barberia-demo' };
const other = { id: randomUUID(), slug: 'otro-negocio' };

// What the operator console leaves: the tenant, its Admin and an empty
// TENANT calendar. The other business already has its own customer.
async function bootstrap(tenant: { id: string; slug: string }) {
  const userId = randomUUID();
  const roleId = randomUUID();
  await pool.query(
    `INSERT INTO tenants (id, name, slug, timezone, currency)
     VALUES ($1, $2, $2, 'America/Argentina/Buenos_Aires', 'ARS')`,
    [tenant.id, tenant.slug],
  );
  await pool.query(
    `INSERT INTO users (id, email, full_name) VALUES ($1, $2, 'Admin')`,
    [userId, `admin@${tenant.slug}.example.com`],
  );
  await pool.query(
    `INSERT INTO roles (id, tenant_id, name, system_key, is_protected)
     VALUES ($1, $2, 'Admin', 'ADMIN', true)`,
    [roleId, tenant.id],
  );
  await pool.query(
    `INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3)`,
    [tenant.id, userId, roleId],
  );
  await pool.query(
    `INSERT INTO availability_calendars (tenant_id, scope) VALUES ($1, 'TENANT')`,
    [tenant.id],
  );
}

async function tableCounts() {
  const { rows: tables } = await pool.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       AND table_name <> '__drizzle_migrations' ORDER BY 1`,
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const { rows } = await pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM "${name}"`,
    );
    counts[name] = Number(rows[0]!.total);
  }
  return counts;
}

const one = async <T extends pg.QueryResultRow>(
  text: string,
  values: unknown[] = [],
) => (await pool.query<T>(text, values)).rows;

beforeAll(async () => {
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  const url = new URL(testUrl);
  url.pathname = `/${databaseName}`;
  pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
  await migrate(drizzle(pool), {
    migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
  });
  await bootstrap(demo);
  await bootstrap(other);
  await pool.query(
    `INSERT INTO customers (tenant_id, full_name, phone) VALUES ($1, 'Cliente real', '+12025550100')`,
    [other.id],
  );
});

afterAll(async () => {
  try {
    await pool?.end();
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    await admin.end();
  }
});

describe('demo tenant provisioning', () => {
  it('refuses a tenant that does not exist and writes nothing', async () => {
    const before = await tableCounts();
    await expect(
      provisionDemoTenant(pool, { slug: 'no-existe', now }),
    ).rejects.toBeInstanceOf(DemoTenantError);
    expect(await tableCounts()).toEqual(before);
  });

  it('fills only the demo tenant with a coherent dataset', async () => {
    const otherBefore = await one(
      `SELECT * FROM customers WHERE tenant_id = $1`,
      [other.id],
    );
    const first = await provisionDemoTenant(pool, { slug: demo.slug, now });
    expect(first.tenantId).toBe(demo.id);
    expect(first.anchorDate).toBe('2026-12-16');

    const [counts] = await one<Record<string, string>>(
      `SELECT
         (SELECT count(*) FROM customers WHERE tenant_id = $1) AS customers,
         (SELECT count(*) FROM services WHERE tenant_id = $1) AS services,
         (SELECT count(*) FROM resources WHERE tenant_id = $1) AS resources,
         (SELECT count(*) FROM bookings WHERE tenant_id = $1) AS bookings,
         (SELECT count(*) FROM tenant_memberships WHERE tenant_id = $1) AS members,
         (SELECT count(*) FROM availability_exceptions WHERE tenant_id = $1) AS exceptions`,
      [demo.id],
    );
    expect(Number(counts!.customers)).toBe(CUSTOMERS.length);
    expect(Number(counts!.services)).toBe(5);
    expect(Number(counts!.resources)).toBe(3);
    expect(Number(counts!.members)).toBe(3);
    expect(Number(counts!.exceptions)).toBe(1);
    expect(Number(counts!.bookings)).toBeGreaterThanOrEqual(30);
    expect(Number(counts!.bookings)).toBeLessThanOrEqual(50);
    expect(first.created.bookings).toBe(Number(counts!.bookings));

    // Fictional phones only; staff without credentials.
    const phones = await one<{ phone: string }>(
      `SELECT phone FROM customers WHERE tenant_id = $1`,
      [demo.id],
    );
    for (const { phone } of phones) expect(phone).toMatch(/^\+120255501\d\d$/);
    const staff = await one<{ credential_ref: string | null }>(
      `SELECT u.credential_ref FROM users u
       JOIN tenant_memberships m ON m.user_id = u.id
       JOIN roles r ON r.id = m.role_id
       WHERE m.tenant_id = $1 AND r.system_key IS NULL`,
      [demo.id],
    );
    expect(staff).toHaveLength(2);
    expect(staff.every((row) => row.credential_ref === null)).toBe(true);

    // Booking invariants: valid statuses, no HOLD or deposit, one BOOKING
    // claim and a history that ends in the current status.
    const statuses = await one<{ status: string; total: string }>(
      `SELECT status, count(*) AS total FROM bookings WHERE tenant_id = $1 GROUP BY 1`,
      [demo.id],
    );
    expect(statuses.map(({ status }) => status).sort()).toEqual([
      'CANCELLED',
      'COMPLETED',
      'CONFIRMED',
      'NO_SHOW',
    ]);
    const broken = await one(
      `SELECT b.id FROM bookings b
       LEFT JOIN LATERAL (
         SELECT count(*) AS claims,
                count(*) FILTER (WHERE c.status = 'ACTIVE') AS active
         FROM slot_claims c WHERE c.tenant_id = b.tenant_id AND c.booking_id = b.id
       ) c ON true
       LEFT JOIN LATERAL (
         SELECT e.to_status FROM booking_events e
         WHERE e.tenant_id = b.tenant_id AND e.booking_id = b.id
         ORDER BY e.occurred_at DESC LIMIT 1
       ) e ON true
       WHERE b.tenant_id = $1 AND (
         b.origin <> 'CRM' OR b.required_deposit IS NOT NULL
         OR c.claims <> 1 OR e.to_status IS DISTINCT FROM b.status
         OR (b.status = 'CONFIRMED') <> (c.active = 1)
         OR b.created_at > $2)`,
      [demo.id, now],
    );
    expect(broken).toEqual([]);

    // Bookings that still count never overlap on one resource, and every
    // claim fits the resource's service compatibility.
    const overlaps = await one(
      `SELECT a.id FROM slot_claims a JOIN slot_claims b
         ON a.tenant_id = b.tenant_id AND a.resource_id = b.resource_id AND a.id < b.id
        AND tstzrange(a.start_at, a.end_at) && tstzrange(b.start_at, b.end_at)
       JOIN bookings ba ON ba.id = a.booking_id JOIN bookings bb ON bb.id = b.booking_id
       WHERE a.tenant_id = $1 AND ba.status <> 'CANCELLED' AND bb.status <> 'CANCELLED'`,
      [demo.id],
    );
    expect(overlaps).toEqual([]);
    const incompatible = await one(
      `SELECT c.id FROM slot_claims c JOIN bookings b ON b.id = c.booking_id
       LEFT JOIN service_resources sr
         ON sr.service_id = b.service_id AND sr.resource_id = c.resource_id
       WHERE c.tenant_id = $1 AND sr.service_id IS NULL`,
      [demo.id],
    );
    expect(incompatible).toEqual([]);

    // The other business is untouched, field by field.
    expect(
      await one(`SELECT * FROM customers WHERE tenant_id = $1`, [other.id]),
    ).toEqual(otherBefore);
    for (const table of [
      'bookings',
      'services',
      'resources',
      'availability_rules',
      'booking_policies',
    ])
      expect(
        await one(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [other.id]),
      ).toEqual([]);
  });

  it('changes nothing when it runs again, that day or another', async () => {
    const before = await tableCounts();
    const [beforeRows] = await one<{ digest: string }>(
      `SELECT md5(string_agg(b::text, ',' ORDER BY b.id)) AS digest FROM bookings b`,
    );
    const again = await provisionDemoTenant(pool, { slug: demo.slug, now });
    const later = await provisionDemoTenant(pool, {
      slug: demo.slug,
      now: new Date(now.getTime() + 3 * 86_400_000),
    });
    expect(again.created).toEqual({ bookings: 0, skippedOccupied: 0 });
    expect(later.created).toEqual({ bookings: 0, skippedOccupied: 0 });
    expect(await tableCounts()).toEqual(before);
    const [afterRows] = await one<{ digest: string }>(
      `SELECT md5(string_agg(b::text, ',' ORDER BY b.id)) AS digest FROM bookings b`,
    );
    expect(afterRows).toEqual(beforeRows);
  });

  it('a new edition adds bookings only where the resource is free', async () => {
    const result = await provisionDemoTenant(pool, {
      slug: demo.slug,
      edition: '2',
      now: new Date(now.getTime() + 2 * 86_400_000),
    });
    expect(result.created.bookings).toBeGreaterThan(0);
    expect(result.created.skippedOccupied).toBeGreaterThan(0);
    const overlaps = await one(
      `SELECT a.id FROM slot_claims a JOIN slot_claims b
         ON a.resource_id = b.resource_id AND a.id < b.id
        AND tstzrange(a.start_at, a.end_at) && tstzrange(b.start_at, b.end_at)
       JOIN bookings ba ON ba.id = a.booking_id JOIN bookings bb ON bb.id = b.booking_id
       WHERE a.tenant_id = $1 AND ba.status <> 'CANCELLED' AND bb.status <> 'CANCELLED'`,
      [demo.id],
    );
    expect(overlaps).toEqual([]);
  });

  it('refuses a tenant whose policy requires a deposit', async () => {
    await pool.query(
      `INSERT INTO booking_policies (tenant_id, scope, deposit_mode, deposit_value)
       VALUES ($1, 'TENANT', 'FIXED', 1000)`,
      [other.id],
    );
    const before = await tableCounts();
    await expect(
      provisionDemoTenant(pool, { slug: other.slug, now }),
    ).rejects.toThrow(/without deposit/);
    expect(await tableCounts()).toEqual(before);
  });
});
