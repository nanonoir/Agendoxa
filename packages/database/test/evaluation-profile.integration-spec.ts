import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoId } from '../src/demo-tenant.js';
import {
  EvaluationProfileError,
  provisionDemoTenant,
  provisionEvaluationProfile,
} from '../src/index.js';

// Functional pilot SPEC-01: the evaluation profile on an operating business.
// The demo seed stands in for the business's real configuration and current
// and future occupancy, which the profile must leave untouched.

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_eval_it_${randomUUID().replaceAll('-', '')}`;
const admin = new pg.Pool({ connectionString: testUrl, max: 1 });
let pool: pg.Pool;

const now = new Date('2026-12-16T13:00:00Z');
const DAY = 86_400_000;
const operating = { id: randomUUID(), slug: 'onflow-test' };
const other = { id: randomUUID(), slug: 'otro-negocio' };
const empty = { id: randomUUID(), slug: 'sin-catalogo' };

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

const rows = async (text: string, values: unknown[] = []) =>
  (await pool.query(text, values)).rows;

async function tableCounts() {
  const tables = await rows(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       AND table_name <> '__drizzle_migrations' ORDER BY 1`,
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables as { name: string }[]) {
    const [row] = await rows(`SELECT count(*)::int AS total FROM "${name}"`);
    counts[name] = row.total;
  }
  return counts;
}

/** Commercial configuration and every current or future claim, verbatim. */
async function witness(tenantId: string) {
  const config = {} as Record<string, unknown[]>;
  for (const table of [
    'tenants',
    'services',
    'resources',
    'service_resources',
    'availability_calendars',
    'availability_rules',
    'availability_exceptions',
    'booking_policies',
    'roles',
    'role_permissions',
    'tenant_memberships',
  ]) {
    const column = table === 'tenants' ? 'id' : 'tenant_id';
    config[table] = await rows(
      `SELECT * FROM "${table}" WHERE ${column} = $1 ORDER BY 1, 2`,
      [tenantId],
    );
  }
  const occupancy = await rows(
    `SELECT * FROM slot_claims
     WHERE tenant_id = $1 AND (status = 'ACTIVE' OR end_at > $2) ORDER BY id`,
    [tenantId, now],
  );
  return { config, occupancy };
}

beforeAll(async () => {
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  const url = new URL(testUrl);
  url.pathname = `/${databaseName}`;
  pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
  await migrate(drizzle(pool), {
    migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
  });
  for (const tenant of [operating, other, empty]) await bootstrap(tenant);
  await provisionDemoTenant(pool, { slug: other.slug, now });
  // Keep the unrelated tenant's occupancy fixture, but give its team distinct
  // identities. The demo emails are global and cannot belong to both tenants.
  await pool.query(
    `UPDATE users SET email = 'fixture-' || email WHERE id IN ($1, $2)`,
    [demoId(other.id, 'user:staff'), demoId(other.id, 'user:evaluador')],
  );
  await provisionDemoTenant(pool, { slug: operating.slug, now });
});

afterAll(async () => {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.end();
});

describe('evaluation profile', () => {
  it('adds only terminal history, without touching configuration or occupancy', async () => {
    const before = await witness(operating.id);
    const otherBefore = await witness(other.id);
    const countsBefore = await tableCounts();

    const first = await provisionEvaluationProfile(pool, {
      slug: operating.slug,
      now,
    });
    expect(first.created.customers).toBe(12);
    expect(first.created.bookings).toBeGreaterThan(20);

    expect(await witness(operating.id)).toEqual(before);
    expect(await witness(other.id)).toEqual(otherBefore);

    const countsAfter = await tableCounts();
    const changed = Object.keys(countsAfter).filter(
      (table) => countsAfter[table] !== countsBefore[table],
    );
    expect(changed.sort()).toEqual([
      'booking_events',
      'bookings',
      'customers',
      'slot_claims',
    ]);

    // Every evaluation booking is terminal, closed and ended a day ago.
    const open = await rows(
      `SELECT b.id FROM bookings b
       JOIN slot_claims c ON c.tenant_id = b.tenant_id AND c.booking_id = b.id
       WHERE b.tenant_id = $1
         AND b.customer_id IN (SELECT id FROM customers
           WHERE phone BETWEEN '+12025550150' AND '+12025550161')
         AND (b.status NOT IN ('COMPLETED', 'NO_SHOW', 'CANCELLED')
              OR c.status <> 'CLOSED' OR c.end_at > $2)`,
      [operating.id, new Date(now.getTime() - DAY)],
    );
    expect(open).toEqual([]);
  });

  it('writes nothing on a second run of the same edition', async () => {
    const before = await tableCounts();
    const again = await provisionEvaluationProfile(pool, {
      slug: operating.slug,
      now: new Date(now.getTime() + 3 * DAY),
    });
    expect(again.created).toEqual({ customers: 0, bookings: 0 });
    expect(await tableCounts()).toEqual(before);
  });

  it('aborts without writes when the business lacks its own catalog', async () => {
    const before = await tableCounts();
    await expect(
      provisionEvaluationProfile(pool, { slug: empty.slug, now }),
    ).rejects.toBeInstanceOf(EvaluationProfileError);
    await expect(
      provisionEvaluationProfile(pool, { slug: 'no-existe', now }),
    ).rejects.toBeInstanceOf(EvaluationProfileError);
    expect(await tableCounts()).toEqual(before);
  });
});
