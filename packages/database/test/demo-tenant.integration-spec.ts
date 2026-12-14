import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compare } from 'bcrypt';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import {
  ACCOUNTS,
  BCRYPT_COST,
  CUSTOMERS,
  LEGACY_EVALUATOR_EMAILS,
  TENANT_HOURS,
  demoId,
} from '../src/demo-tenant.js';
import {
  DemoTenantError,
  formatDemoTenantSummary,
  parseDemoTenantCommand,
  provisionDemoTenant,
  verifyDemoEvaluator,
} from '../src/index.js';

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
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const demo = { id: randomUUID(), slug: 'onflowlabs' };
const other = { id: randomUUID(), slug: 'otro-negocio' };
// Throwaway values for the test database only.
const PASSWORDS = { staff: 'Staff-Test-1!', evaluador: 'Evaluador-Test-1!' };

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

async function publicTables() {
  const { rows } = await pool.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       AND table_name <> '__drizzle_migrations' ORDER BY 1`,
  );
  return rows.map(({ name }) => name);
}

async function tableCounts() {
  const counts: Record<string, number> = {};
  for (const name of await publicTables()) {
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

// Active blocks of the base calendar (they close every resource) or of a
// resource's own calendar, and the bookings that still mean a visit.
const ACTIVE_BLOCKS = `
  SELECT x.id, x.start_at, x.end_at, cal.scope, cal.resource_id
  FROM availability_exceptions x
  JOIN availability_calendars cal
    ON cal.tenant_id = x.tenant_id AND cal.id = x.calendar_id
  WHERE x.tenant_id = $1 AND x.kind = 'BLOCK' AND x.removed_at IS NULL
    AND cal.archived_at IS NULL`;
const CURRENT_BOOKINGS = `
  SELECT b.id, c.resource_id, c.start_at, c.end_at
  FROM bookings b
  JOIN slot_claims c
    ON c.tenant_id = b.tenant_id AND c.booking_id = b.id AND c.kind = 'BOOKING'
  WHERE b.tenant_id = $1 AND b.status NOT IN ('CANCELLED', 'EXPIRED')`;
const TOUCHES = `(bl.scope = 'TENANT' OR bl.resource_id = bk.resource_id)
  AND tstzrange(bl.start_at, bl.end_at) && tstzrange(bk.start_at, bk.end_at)`;

/** Checked from both sides: no booking inside a block, no block on a booking. */
async function blockConflicts(tenantId: string) {
  const bookingsInBlocks = await one(
    `SELECT bk.id FROM (${CURRENT_BOOKINGS}) bk
     WHERE EXISTS (SELECT 1 FROM (${ACTIVE_BLOCKS}) bl WHERE ${TOUCHES})`,
    [tenantId],
  );
  const blocksOnBookings = await one(
    `SELECT bl.id FROM (${ACTIVE_BLOCKS}) bl
     WHERE EXISTS (SELECT 1 FROM (${CURRENT_BOOKINGS}) bk WHERE ${TOUCHES})`,
    [tenantId],
  );
  return { bookingsInBlocks, blocksOnBookings };
}
const NO_CONFLICTS = { bookingsInBlocks: [], blocksOnBookings: [] };

async function freshTenant(slug: string) {
  const tenant = { id: randomUUID(), slug };
  await bootstrap(tenant);
  return tenant;
}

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
    const first = await provisionDemoTenant(pool, {
      slug: demo.slug,
      now,
      passwords: PASSWORDS,
    });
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
    expect(Number(counts!.services)).toBe(4);
    expect(Number(counts!.resources)).toBe(4);
    expect(Number(counts!.members)).toBe(3);
    expect(Number(counts!.exceptions)).toBe(1);
    expect(Number(counts!.bookings)).toBeGreaterThanOrEqual(30);
    expect(Number(counts!.bookings)).toBeLessThanOrEqual(50);
    expect(first.created.bookings).toBe(Number(counts!.bookings));

    // Fictional phones only; the accounts are checked below.
    const phones = await one<{ phone: string }>(
      `SELECT phone FROM customers WHERE tenant_id = $1`,
      [demo.id],
    );
    for (const { phone } of phones) expect(phone).toMatch(/^\+120255501\d\d$/);
    expect(first.credentials).toEqual({ staff: 'SET', evaluador: 'SET' });

    // The two accounts hold a bcrypt hash (the API's cost) of their own
    // password, never the password itself; the owner's Admin is untouched.
    const accounts = await one<{
      email: string;
      role: string;
      credential_ref: string | null;
      permissions: string[];
    }>(
      `SELECT u.email, r.name AS role, u.credential_ref,
              COALESCE(array_agg(p.key ORDER BY p.key)
                FILTER (WHERE p.key IS NOT NULL), '{}') AS permissions
       FROM users u
       JOIN tenant_memberships m ON m.user_id = u.id
       JOIN roles r ON r.id = m.role_id
       LEFT JOIN role_permissions rp ON rp.tenant_id = r.tenant_id AND rp.role_id = r.id
       LEFT JOIN permissions p ON p.id = rp.permission_id
       WHERE m.tenant_id = $1 AND r.system_key IS NULL
       GROUP BY u.email, r.name, u.credential_ref ORDER BY u.email`,
      [demo.id],
    );
    expect(accounts.map(({ email, role }) => [email, role])).toEqual([
      ['evaluador@devlights.com', 'Evaluador'],
      ['staff@onflowlabs.com', 'Staff'],
    ]);
    const [evaluator, staff] = accounts;
    expect(evaluator!.credential_ref).toMatch(/^\$2[aby]\$12\$/);
    expect(evaluator!.credential_ref).not.toContain(PASSWORDS.evaluador);
    expect(await compare(PASSWORDS.evaluador, evaluator!.credential_ref!)).toBe(
      true,
    );
    expect(await compare(PASSWORDS.staff, staff!.credential_ref!)).toBe(true);
    expect(await compare(PASSWORDS.staff, evaluator!.credential_ref!)).toBe(
      false,
    );
    expect(BCRYPT_COST).toBe(12);
    expect(staff!.permissions).toEqual([...ACCOUNTS[0].permissions].sort());
    const delegable = await one<{ key: string }>(
      `SELECT key FROM permissions WHERE is_delegable ORDER BY key`,
    );
    expect(evaluator!.permissions).toEqual(delegable.map(({ key }) => key));
    expect(evaluator!.permissions).toContain('messaging.ai.manage');

    // Bookings are authored by the Staff membership.
    const authors = await one<{ email: string }>(
      `SELECT DISTINCT u.email FROM bookings b
       JOIN tenant_memberships m ON m.id = b.created_by_membership_id
       JOIN users u ON u.id = m.user_id WHERE b.tenant_id = $1`,
      [demo.id],
    );
    expect(authors).toEqual([{ email: 'staff@onflowlabs.com' }]);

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
    const nothing = {
      bookings: 0,
      skippedOccupied: 0,
      skippedBlocked: 0,
      skippedInactive: 0,
    };
    expect(again.created).toEqual(nothing);
    expect(later.created).toEqual(nothing);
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
    expect(await blockConflicts(demo.id)).toEqual(NO_CONFLICTS);
  });
});

// The two demo emails are instance-global and can only belong to one tenant.
// Scenarios provisioning another tenant each run in their own database.
describe('demo provisioning with isolated accounts', () => {
  let accountsDatabase = '';
  let mainPool: pg.Pool;
  beforeEach(async () => {
    accountsDatabase = `agendoxa_demo_acc_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${accountsDatabase}"`);
    const url = new URL(testUrl);
    url.pathname = `/${accountsDatabase}`;
    mainPool = pool;
    pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
    await migrate(drizzle(pool), {
      migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
    });
  });
  afterEach(async () => {
    await pool.end();
    pool = mainPool;
    await admin.query(`DROP DATABASE IF EXISTS "${accountsDatabase}"`);
  });

  // Edition 1 runs on day D and blocks D+2 in the afternoon (local).
  // Its own block lands on edition 1 bookings one or three days later, so it
  // is only recorded as removed; two days later it falls on a free Sunday noon.
  it.each([
    ['one day later', DAY, 'WITHDRAWN'],
    [
      'two days later, while its block is in effect',
      2 * DAY + 7 * HOUR,
      'ACTIVE',
    ],
    ['three days later', 3 * DAY, 'WITHDRAWN'],
  ] as const)(
    'a new edition run %s keeps bookings and blocks apart',
    async (label, delay, trainingBlock) => {
      const tenant = await freshTenant(`sucesiva-${delay / HOUR}`);
      await provisionDemoTenant(pool, { slug: tenant.slug, now });
      expect(await blockConflicts(tenant.id)).toEqual(NO_CONFLICTS);
      const later = new Date(now.getTime() + delay);
      const second = await provisionDemoTenant(pool, {
        slug: tenant.slug,
        edition: '2',
        now: later,
      });
      expect(second.created.bookings, label).toBeGreaterThan(0);
      expect(second.trainingBlock).toBe(trainingBlock);
      expect(await blockConflicts(tenant.id)).toEqual(NO_CONFLICTS);

      // Running edition 2 again, that day or later, adds nothing.
      const before = await tableCounts();
      for (const extra of [0, 2 * DAY]) {
        const again = await provisionDemoTenant(pool, {
          slug: tenant.slug,
          edition: '2',
          now: new Date(later.getTime() + extra),
        });
        expect(again.created.bookings).toBe(0);
        expect(again.anchorDate).toBe(second.anchorDate);
        expect(again.trainingBlock).toBe(trainingBlock);
      }
      expect(await tableCounts()).toEqual(before);
    },
  );

  it('a new edition respects blocks the team added', async () => {
    const tenant = await freshTenant('bloqueos-equipo');
    await provisionDemoTenant(pool, { slug: tenant.slug, now });
    const [gonzalo] = await one<{ id: string; membership: string }>(
      `SELECT cal.id, (SELECT m.id FROM tenant_memberships m
                       WHERE m.tenant_id = cal.tenant_id LIMIT 1) AS membership
       FROM availability_calendars cal JOIN resources r ON r.id = cal.resource_id
       WHERE cal.tenant_id = $1 AND r.name LIKE 'Gonzalo%'`,
      [tenant.id],
    );
    const [base] = await one<{ id: string }>(
      `SELECT id FROM availability_calendars WHERE tenant_id = $1 AND scope = 'TENANT'`,
      [tenant.id],
    );
    // Gonzalo is away for days; the whole business closes one morning.
    await pool.query(
      `INSERT INTO availability_exceptions
         (tenant_id, calendar_id, kind, start_at, end_at, reason, created_by_membership_id)
       VALUES ($1, $2, 'BLOCK', $4, $5, 'Licencia', $6),
              ($1, $3, 'BLOCK', $7, $8, 'Corte de luz', $6)`,
      [
        tenant.id,
        gonzalo!.id,
        base!.id,
        new Date(now.getTime() + DAY),
        new Date(now.getTime() + 5 * DAY),
        gonzalo!.membership,
        new Date(now.getTime() + 2 * DAY - 3 * HOUR),
        new Date(now.getTime() + 2 * DAY + 3 * HOUR),
      ],
    );
    // The team's blocks fall on edition 1 bookings on purpose (the CRM lets
    // a block coexist with them); edition 2 must not add any.
    const teamConflicts = await blockConflicts(tenant.id);
    expect(teamConflicts.bookingsInBlocks.length).toBeGreaterThan(0);
    const second = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      edition: '2',
      now: new Date(now.getTime() + DAY),
    });
    expect(second.created.bookings).toBeGreaterThan(0);
    expect(second.created.skippedBlocked).toBeGreaterThan(0);
    expect(await blockConflicts(tenant.id)).toEqual(teamConflicts);
  });

  it('a new edition skips deactivated services and resources', async () => {
    const tenant = await freshTenant('catalogo-inactivo');
    await provisionDemoTenant(pool, { slug: tenant.slug, now });
    await pool.query(
      `UPDATE services SET is_active = false WHERE tenant_id = $1 AND name LIKE 'Diagnóstico%'`,
      [tenant.id],
    );
    await pool.query(
      `UPDATE resources SET is_active = false WHERE tenant_id = $1 AND name LIKE 'Nuria%'`,
      [tenant.id],
    );
    const inactive = `
      SELECT count(*) AS total FROM bookings b
      JOIN slot_claims c ON c.tenant_id = b.tenant_id AND c.booking_id = b.id
      JOIN services s ON s.id = b.service_id JOIN resources r ON r.id = c.resource_id
      WHERE b.tenant_id = $1 AND (NOT s.is_active OR NOT r.is_active)`;
    const [before] = await one<{ total: string }>(inactive, [tenant.id]);
    expect(Number(before!.total)).toBeGreaterThan(0);
    const second = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      edition: '2',
      now: new Date(now.getTime() + DAY),
    });
    expect(second.created.bookings).toBeGreaterThan(0);
    expect(second.created.skippedInactive).toBeGreaterThan(0);
    expect(await one(inactive, [tenant.id])).toEqual([before]);
  });

  it('refuses a tenant whose policy requires a deposit', async () => {
    const tenant = await freshTenant('con-sena');
    await pool.query(
      `INSERT INTO booking_policies (tenant_id, scope, deposit_mode, deposit_value)
       VALUES ($1, 'TENANT', 'FIXED', 1000)`,
      [tenant.id],
    );
    const before = await tableCounts();
    await expect(
      provisionDemoTenant(pool, { slug: tenant.slug, now }),
    ).rejects.toThrow(/without deposit/);
    expect(await tableCounts()).toEqual(before);
  });

  const credentialOf = async (email: string) =>
    (
      await one<{ credential_ref: string | null }>(
        `SELECT credential_ref FROM users WHERE email = $1`,
        [email],
      )
    )[0]?.credential_ref;

  it('fills empty credentials and revokes only evaluator sessions on real alignment', async () => {
    const tenant = await freshTenant('sin-clave');
    const first = await provisionDemoTenant(pool, { slug: tenant.slug, now });
    expect(first.credentials).toEqual({ staff: 'NONE', evaluador: 'NONE' });
    expect(await credentialOf('staff@onflowlabs.com')).toBe(null);
    expect(await credentialOf('evaluador@devlights.com')).toBe(null);
    // Both accounts are members of the business even without a password.
    const [members] = await one<{ total: string }>(
      `SELECT count(*) AS total FROM tenant_memberships WHERE tenant_id = $1`,
      [tenant.id],
    );
    expect(Number(members!.total)).toBe(3);

    // A later run with passwords fills the empty credential...
    const filled = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      passwords: PASSWORDS,
    });
    expect(filled.credentials).toEqual({ staff: 'SET', evaluador: 'SET' });
    const kept = await credentialOf('evaluador@devlights.com');
    expect(await compare(PASSWORDS.evaluador, kept!)).toBe(true);

    const liveEvaluator = 'a'.repeat(64);
    const expiredEvaluator = 'b'.repeat(64);
    await pool.query(
      `INSERT INTO user_sessions (token_digest, user_id, csrf_token, issued_at, expires_at, revoked_at)
       VALUES ($1, $5, repeat('c', 43), $7, $9, NULL),
              ($2, $5, repeat('c', 43), $7, $8, NULL),
              ($3, $5, repeat('c', 43), $7, $9, $8),
              ($4, $6, repeat('c', 43), $7, $9, NULL)`,
      [
        liveEvaluator,
        expiredEvaluator,
        'c'.repeat(64),
        'd'.repeat(64),
        demoId(tenant.id, 'user:evaluador'),
        demoId(tenant.id, 'user:staff'),
        new Date(now.getTime() - 2 * DAY),
        new Date(now.getTime() - DAY),
        new Date(now.getTime() + DAY),
      ],
    );
    const sessions = () =>
      one<{ token_digest: string; revoked_at: Date | null }>(
        `SELECT * FROM user_sessions ORDER BY token_digest`,
      );
    const sessionsBefore = await sessions();

    // The same passwords again change nothing...
    const same = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      passwords: PASSWORDS,
    });
    expect(same.credentials).toEqual({
      staff: 'EXISTING',
      evaluador: 'UNCHANGED',
    });
    expect(await credentialOf('evaluador@devlights.com')).toBe(kept);
    expect(await sessions()).toEqual(sessionsBefore);

    const replacement = { staff: 'Otra-clave-1!', evaluador: 'Otra-clave-2!' };
    const staffKept = await credentialOf('staff@onflowlabs.com');
    const dryRun = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      passwords: replacement,
      dryRun: true,
    });
    expect(dryRun.credentials.evaluador).toBe('ALIGNED');
    expect(await credentialOf('evaluador@devlights.com')).toBe(kept);
    expect(await sessions()).toEqual(sessionsBefore);

    const again = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      passwords: replacement,
    });
    expect(again.credentials).toEqual({
      staff: 'EXISTING',
      evaluador: 'ALIGNED',
    });
    expect(await credentialOf('staff@onflowlabs.com')).toBe(staffKept);
    const aligned = await credentialOf('evaluador@devlights.com');
    expect(await compare('Otra-clave-2!', aligned!)).toBe(true);
    // Operator reset semantics include expired rows not yet marked revoked.
    expect(await sessions()).toEqual(
      sessionsBefore.map((session) =>
        [liveEvaluator, expiredEvaluator].includes(session.token_digest)
          ? { ...session, revoked_at: now }
          : session,
      ),
    );
  });

  it('reuses an existing user and role, aligning only the evaluator credential', async () => {
    const tenant = await freshTenant('cuentas-previas');
    // The evaluator was created earlier (operator console) with a verifier.
    const verifier = 'existing-verifier';
    const userId = randomUUID();
    const roleId = randomUUID();
    const membershipId = randomUUID();
    await pool.query(
      `INSERT INTO users (email, full_name, credential_ref, id)
       VALUES ('Evaluador@Devlights.com', 'Evaluador previo', $1, $2)`,
      [verifier, userId],
    );
    await pool.query(
      `INSERT INTO roles (tenant_id, id, name) VALUES ($1, $2, 'Evaluador')`,
      [tenant.id, roleId],
    );
    await pool.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
       SELECT $1, $2, id FROM permissions WHERE is_delegable`,
      [tenant.id, roleId],
    );
    await pool.query(
      `INSERT INTO tenant_memberships (tenant_id, role_id, user_id, id)
       VALUES ($1, $2, $3, $4)`,
      [tenant.id, roleId, userId, membershipId],
    );
    const result = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      passwords: PASSWORDS,
    });
    expect(result.credentials).toEqual({ staff: 'SET', evaluador: 'ALIGNED' });
    const [stored] = await one<{ credential_ref: string }>(
      `SELECT credential_ref FROM users WHERE lower(email) = $1`,
      ['evaluador@devlights.com'],
    );
    expect(await compare(PASSWORDS.evaluador, stored!.credential_ref)).toBe(
      true,
    );
    const members = await one(
      `SELECT id, role_id FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2`,
      [tenant.id, userId],
    );
    expect(members).toEqual([{ id: membershipId, role_id: roleId }]);
  });

  async function snapshotTables() {
    const snapshot: Record<string, { digest: string | null }[]> = {};
    for (const table of await publicTables())
      snapshot[table] = await one<{ digest: string | null }>(
        `SELECT md5(string_agg(row_data::text, E'\\n' ORDER BY row_data::text)) AS digest
         FROM "${table}" AS row_data`,
      );
    return snapshot;
  }

  it.each([
    ['Admin membership', /different role/],
    ['inactive membership', /inactive membership/],
    ['different role', /different role/],
    ['cross-tenant membership', /membership in another tenant/],
    ['protected role', /protected/],
    ['disabled account', /account .* is disabled/],
    ['role with other members', /already has other members/],
    [
      'seeded role with other members and missing permissions',
      /already has other members/,
    ],
    ['non-delegable permission', /non-delegable permission/],
    ['incomplete role with other members', /already has other members/],
    ['incomplete Staff role', /expected permission set/],
  ] as const)(
    'refuses %s and leaves every row unchanged',
    async (scenario, error) => {
      const tenant = await freshTenant('conflicto');
      const userId = randomUUID();
      const roleId = [
        'role with other members',
        'incomplete role with other members',
      ].includes(scenario)
        ? randomUUID()
        : demoId(tenant.id, 'role:evaluador');
      await pool.query(
        `INSERT INTO users (id, email, full_name, status)
       VALUES ($1, $2, 'Evaluador previo', $3)`,
        [
          userId,
          ACCOUNTS[1].email,
          scenario === 'disabled account' ? 'DISABLED' : 'ACTIVE',
        ],
      );
      await pool.query(
        `INSERT INTO roles (tenant_id, id, name, is_protected)
       VALUES ($1, $2, 'Evaluador', $3)`,
        [tenant.id, roleId, scenario === 'protected role'],
      );
      switch (scenario) {
        case 'Admin membership':
        case 'cross-tenant membership': {
          const target =
            scenario === 'Admin membership'
              ? tenant
              : await freshTenant('ajeno');
          await pool.query(
            `INSERT INTO tenant_memberships (tenant_id, role_id, user_id)
             SELECT tenant_id, id, $2 FROM roles WHERE tenant_id = $1 AND system_key = 'ADMIN'`,
            [target.id, userId],
          );
          if (scenario === 'cross-tenant membership')
            await pool.query(
              `INSERT INTO tenant_memberships (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`,
              [tenant.id, roleId, userId],
            );
          break;
        }
        case 'protected role': {
          await pool.query(
            `INSERT INTO tenant_memberships (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`,
            [tenant.id, roleId, userId],
          );
          break;
        }
        case 'inactive membership':
          await pool.query(
            `INSERT INTO tenant_memberships (tenant_id, role_id, user_id, status, deactivated_at)
           VALUES ($1, $2, $3, 'DEACTIVATED', now())`,
            [tenant.id, roleId, userId],
          );
          break;
        case 'different role':
          await pool.query(
            `WITH custom AS (
             INSERT INTO roles (tenant_id, name) VALUES ($1, 'Otro rol') RETURNING id
           )
           INSERT INTO tenant_memberships (tenant_id, role_id, user_id)
           SELECT $1, id, $2 FROM custom`,
            [tenant.id, userId],
          );
          break;
        case 'incomplete Staff role':
          await pool.query(
            `INSERT INTO roles (tenant_id, name) VALUES ($1, 'Staff')`,
            [tenant.id],
          );
          break;
        case 'role with other members':
        case 'seeded role with other members and missing permissions':
        case 'incomplete role with other members':
          if (scenario === 'role with other members')
            await pool.query(
              `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
             SELECT $1, $2, id FROM permissions WHERE is_delegable`,
              [tenant.id, roleId],
            );
          await pool.query(
            `WITH teammate AS (
             INSERT INTO users (email, full_name) VALUES ('team@example.com', 'Team') RETURNING id
           )
           INSERT INTO tenant_memberships (tenant_id, role_id, user_id)
           SELECT $1, $2, id FROM teammate`,
            [tenant.id, roleId],
          );
          break;
        case 'non-delegable permission':
          await pool.query(
            `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
           SELECT $1, $2, id FROM permissions WHERE NOT is_delegable ORDER BY key LIMIT 1`,
            [tenant.id, roleId],
          );
          break;
      }
      const before = await snapshotTables();
      await expect(
        provisionDemoTenant(pool, {
          slug: tenant.slug,
          now,
          passwords: PASSWORDS,
        }),
      ).rejects.toThrow(error);
      expect(await snapshotTables()).toEqual(before);
    },
  );

  it('refuses a password the API could not verify and writes nothing', async () => {
    const tenant = await freshTenant('clave-larga');
    const before = await tableCounts();
    await expect(
      provisionDemoTenant(pool, {
        slug: tenant.slug,
        now,
        passwords: { staff: 'ñ'.repeat(37) },
      }),
    ).rejects.toThrow(/DEMO_STAFF_PASSWORD must be at most 72/);
    expect(await tableCounts()).toEqual(before);
  });

  it('never prints a password: the summary carries none', async () => {
    const tenant = await freshTenant('resumen-seguro');
    const result = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      passwords: PASSWORDS,
    });
    const summary = formatDemoTenantSummary(tenant.slug, '1', result);
    for (const secret of Object.values(PASSWORDS))
      expect(summary).not.toContain(secret);
    expect(summary).toContain('staff credential set, evaluador credential set');
    expect(
      parseDemoTenantCommand({
        DEMO_TENANT_SLUG: 'onflowlabs',
        DEMO_SEED_CONFIRM: 'onflowlabs',
        DEMO_STAFF_PASSWORD: 'a',
        DEMO_EVALUATOR_PASSWORD: '',
      }),
    ).toEqual({
      slug: 'onflowlabs',
      edition: '1',
      passwords: { staff: 'a' },
      adoptConfig: false,
      dryRun: false,
    });
  });

  // What the operator console and the CRM left in production: a legacy
  // evaluator account as the member of a hand-made "Evaluador" role.
  async function legacyEvaluator(tenantId: string, roleName = 'Evaluador') {
    const userId = randomUUID();
    const roleId = randomUUID();
    await pool.query(
      `INSERT INTO users (id, email, full_name, credential_ref)
       VALUES ($1, $2, 'Evaluador anterior', 'legacy-verifier')`,
      [userId, 'Evaluador@Onflowlabs.com'],
    );
    await pool.query(
      `INSERT INTO roles (tenant_id, id, name) VALUES ($1, $2, $3)`,
      [tenantId, roleId, roleName],
    );
    await pool.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
       SELECT $1, $2, id FROM permissions WHERE is_delegable`,
      [tenantId, roleId],
    );
    await pool.query(
      `INSERT INTO tenant_memberships (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`,
      [tenantId, roleId, userId],
    );
    return { userId, roleId };
  }

  const membershipsOf = (userId: string) =>
    one(
      `SELECT tenant_id, status, deactivated_at, role_id FROM tenant_memberships
       WHERE user_id = $1 ORDER BY tenant_id`,
      [userId],
    );

  it('retires only the legacy evaluator membership of this tenant, once', async () => {
    const tenant = await freshTenant('retiro');
    const elsewhere = await freshTenant('retiro-ajeno');
    const legacy = await legacyEvaluator(tenant.id);
    await pool.query(
      `INSERT INTO tenant_memberships (tenant_id, role_id, user_id)
       SELECT tenant_id, id, $2 FROM roles WHERE tenant_id = $1 AND system_key = 'ADMIN'`,
      [elsewhere.id, legacy.userId],
    );
    const outside = () =>
      one(`SELECT * FROM tenant_memberships WHERE tenant_id = $1 ORDER BY id`, [
        elsewhere.id,
      ]);
    const outsideBefore = await outside();

    const first = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      passwords: PASSWORDS,
    });
    expect(first.legacyEvaluators).toEqual({
      retired: [...LEGACY_EVALUATOR_EMAILS],
      protected: [],
    });
    expect(await outside()).toEqual(outsideBefore);
    expect(await membershipsOf(legacy.userId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tenant_id: tenant.id,
          status: 'DEACTIVATED',
          deactivated_at: now,
        }),
      ]),
    );
    // The account and its credential stay: nothing is deleted.
    expect(await credentialOf('Evaluador@Onflowlabs.com')).toBe(
      'legacy-verifier',
    );

    const before = await snapshotTables();
    const again = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      passwords: PASSWORDS,
    });
    expect(again.legacyEvaluators).toEqual({ retired: [], protected: [] });
    expect(await snapshotTables()).toEqual(before);
  });

  it.each(['system', 'protected'] as const)(
    'never deactivates a legacy evaluator with a %s role',
    async (kind) => {
      const tenant = await freshTenant('retiro-admin');
      const userId = randomUUID();
      await pool.query(
        `INSERT INTO users (id, email, full_name) VALUES ($1, $2, 'Anterior')`,
        [userId, LEGACY_EVALUATOR_EMAILS[0]],
      );
      if (kind === 'protected')
        await pool.query(
          `INSERT INTO roles (tenant_id, name, is_protected) VALUES ($1, 'Fijo', true)`,
          [tenant.id],
        );
      await pool.query(
        `INSERT INTO tenant_memberships (tenant_id, role_id, user_id)
         SELECT tenant_id, id, $2 FROM roles WHERE tenant_id = $1 AND name = $3`,
        [tenant.id, userId, kind === 'system' ? 'Admin' : 'Fijo'],
      );
      const before = await membershipsOf(userId);
      const result = await provisionDemoTenant(pool, {
        slug: tenant.slug,
        now,
      });
      expect(result.legacyEvaluators).toEqual({
        retired: [],
        protected: [...LEGACY_EVALUATOR_EMAILS],
      });
      expect(await membershipsOf(userId)).toEqual(before);
    },
  );

  it('still refuses a role shared with a teammate who is not a legacy account', async () => {
    const tenant = await freshTenant('retiro-equipo');
    const legacy = await legacyEvaluator(tenant.id);
    const teammate = randomUUID();
    await pool.query(
      `INSERT INTO users (id, email, full_name) VALUES ($1, 'equipo@example.com', 'Equipo')`,
      [teammate],
    );
    await pool.query(
      `INSERT INTO tenant_memberships (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`,
      [tenant.id, legacy.roleId, teammate],
    );
    const before = await snapshotTables();
    await expect(
      provisionDemoTenant(pool, { slug: tenant.slug, now }),
    ).rejects.toThrow(/already has other members/);
    expect(await snapshotTables()).toEqual(before);
  });

  it('completes an existing Evaluador role nobody else uses', async () => {
    const tenant = await freshTenant('completa-rol');
    const legacy = await legacyEvaluator(tenant.id);
    await pool.query(
      `DELETE FROM role_permissions WHERE role_id = $1 AND permission_id IN
         (SELECT id FROM permissions WHERE key LIKE 'messaging.%')`,
      [legacy.roleId],
    );
    const keys = async (where: string, values: unknown[] = []) =>
      (
        await one<{ key: string }>(
          `SELECT p.key FROM permissions p WHERE ${where} ORDER BY p.key`,
          values,
        )
      ).map(({ key }) => key);
    const delegable = await keys('p.is_delegable');
    const missing = delegable.filter((key) => key.startsWith('messaging.'));
    expect(missing.length).toBeGreaterThan(0);

    const before = await snapshotTables();
    const planned = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      dryRun: true,
    });
    expect(planned.evaluatorPermissionsAdded).toEqual(missing);
    expect(await snapshotTables()).toEqual(before);

    const result = await provisionDemoTenant(pool, { slug: tenant.slug, now });
    expect(result.evaluatorPermissionsAdded).toEqual(missing);
    expect(formatDemoTenantSummary(tenant.slug, '1', result)).toContain(
      `added to the existing Evaluador role: ${missing.join(', ')}.`,
    );
    expect(
      await keys(
        'p.id IN (SELECT permission_id FROM role_permissions WHERE role_id = $1)',
        [legacy.roleId],
      ),
    ).toEqual(delegable);

    const again = await provisionDemoTenant(pool, { slug: tenant.slug, now });
    expect(again.evaluatorPermissionsAdded).toEqual([]);
  });

  const weeklyRows = Object.entries(TENANT_HOURS).flatMap(
    ([weekday, windows]) =>
      windows.map(([from, to]) => [Number(weekday), from, to] as const),
  );
  async function ownHours(
    tenantId: string,
    rows: readonly (readonly [number, string, string])[],
  ) {
    for (const [weekday, from, to] of rows)
      await pool.query(
        `INSERT INTO availability_rules (tenant_id, calendar_id, weekday, start_time, end_time)
         SELECT tenant_id, id, $2, $3, $4 FROM availability_calendars
         WHERE tenant_id = $1 AND scope = 'TENANT'`,
        [tenantId, weekday, from, to],
      );
  }
  const baseHours = (tenantId: string) =>
    one<{ id: string; weekday: number; from: string; to: string }>(
      `SELECT r.id, r.weekday, to_char(r.start_time, 'HH24:MI') AS from,
              to_char(r.end_time, 'HH24:MI') AS to
       FROM availability_rules r
       JOIN availability_calendars c ON c.id = r.calendar_id
       WHERE r.tenant_id = $1 AND c.scope = 'TENANT' ORDER BY r.weekday, r.id`,
      [tenantId],
    );

  it('replaces different hours and a deposit only when asked to adopt', async () => {
    const tenant = await freshTenant('adopta');
    await ownHours(tenant.id, [[1, '10:00', '12:00']]);
    await pool.query(
      `INSERT INTO booking_policies (tenant_id, scope, notice, deposit_mode, deposit_value)
       VALUES ($1, 'TENANT', 90, 'PERCENTAGE', 30)`,
      [tenant.id],
    );
    const before = await snapshotTables();
    await expect(
      provisionDemoTenant(pool, { slug: tenant.slug, now }),
    ).rejects.toThrow(/own hours.*DEMO_ADOPT_CONFIG/);
    expect(await snapshotTables()).toEqual(before);

    const result = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      adoptConfig: true,
    });
    expect(result.config).toEqual({ hours: 'REPLACED', deposit: 'DISABLED' });
    expect(
      (await baseHours(tenant.id)).map((row) => [
        row.weekday,
        row.from,
        row.to,
      ]),
    ).toEqual(weeklyRows);
    expect(
      await one(
        `SELECT notice, deposit_mode, deposit_value FROM booking_policies WHERE tenant_id = $1`,
        [tenant.id],
      ),
    ).toEqual([{ notice: 90, deposit_mode: 'DISABLED', deposit_value: null }]);

    const again = await provisionDemoTenant(pool, {
      slug: tenant.slug,
      now,
      adoptConfig: true,
    });
    expect(again.config).toEqual({ hours: 'UNCHANGED', deposit: 'UNCHANGED' });
  });

  it('keeps identical hours saved by the CRM, without the flag', async () => {
    const tenant = await freshTenant('mismas-horas');
    await ownHours(tenant.id, weeklyRows);
    const before = await baseHours(tenant.id);
    const result = await provisionDemoTenant(pool, { slug: tenant.slug, now });
    expect(result.config).toEqual({ hours: 'UNCHANGED', deposit: 'CREATED' });
    expect(await baseHours(tenant.id)).toEqual(before);
  });

  it('reports the whole run of a dry run and writes nothing', async () => {
    const tenant = await freshTenant('ensayo');
    const legacy = await legacyEvaluator(tenant.id);
    await ownHours(tenant.id, [[1, '10:00', '12:00']]);
    const before = await snapshotTables();
    const options = {
      slug: tenant.slug,
      now,
      passwords: PASSWORDS,
      adoptConfig: true,
    };
    const planned = await provisionDemoTenant(pool, {
      ...options,
      dryRun: true,
    });
    expect(planned.dryRun).toBe(true);
    expect(await snapshotTables()).toEqual(before);
    expect(await membershipsOf(legacy.userId)).toEqual([
      expect.objectContaining({ status: 'ACTIVE' }),
    ]);
    expect(formatDemoTenantSummary(tenant.slug, '1', planned)).toMatch(
      /^\[dry run: nothing was written\] /,
    );

    // The real run does exactly what the dry run reported.
    const real = await provisionDemoTenant(pool, options);
    expect({ ...planned, dryRun: false }).toEqual(real);
    expect(real.created.bookings).toBeGreaterThan(0);

    // A refusal is the same in a dry run.
    await expect(
      provisionDemoTenant(pool, { slug: 'no-existe', dryRun: true }),
    ).rejects.toBeInstanceOf(DemoTenantError);
  });

  it('verifies the evaluator sign-in and its delegable permissions', async () => {
    const tenant = await freshTenant('verificacion');
    const delegable = (
      await one<{ key: string }>(
        `SELECT key FROM permissions WHERE is_delegable ORDER BY key`,
      )
    ).map(({ key }) => key);
    const calls: string[] = [];
    const api =
      (status: number, permissions: string[]): typeof fetch =>
      (input, init) => {
        const url = input as string;
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        if (init?.method === 'DELETE')
          return Promise.resolve(new Response(null, { status: 204 }));
        if (url.endsWith('/session'))
          return Promise.resolve(
            Response.json(
              {
                csrfToken: 'csrf',
                memberships: [{ tenantId: 't1', tenantSlug: tenant.slug }],
              },
              { status, headers: { 'set-cookie': 'session=abc; HttpOnly' } },
            ),
          );
        return Promise.resolve(
          Response.json({
            role: { name: 'Evaluador', systemKey: null },
            permissions,
          }),
        );
      };
    const check = {
      slug: tenant.slug,
      apiUrl: 'http://api:3001',
      origin: 'https://crm.example.test',
      password: PASSWORDS.evaluador,
    };
    await expect(
      verifyDemoEvaluator(pool, { ...check, fetch: api(200, delegable) }),
    ).resolves.toEqual({ role: 'Evaluador', permissions: delegable.length });
    expect(calls).toEqual([
      'POST http://api:3001/api/v1/session',
      'GET http://api:3001/api/v1/tenants/t1/me',
      'DELETE http://api:3001/api/v1/session',
    ]);
    await expect(
      verifyDemoEvaluator(pool, { ...check, fetch: api(401, delegable) }),
    ).rejects.toThrow('The evaluator sign-in returned HTTP 401.');
    await expect(
      verifyDemoEvaluator(pool, {
        ...check,
        fetch: api(200, delegable.slice(1)),
      }),
    ).rejects.toThrow(`missing ${delegable[0]}; extra none`);
  });
});

// Shared by `pnpm db:demo-tenant` and the production `ops/demo-tenant.mjs`.
describe('demo tenant command', () => {
  it('needs a valid slug and a confirmation that repeats it', () => {
    expect(parseDemoTenantCommand({})).toEqual({
      error: 'Set DEMO_TENANT_SLUG to the slug of the demo tenant.',
    });
    expect(
      parseDemoTenantCommand({
        DEMO_TENANT_SLUG: 'Onflowlabs Demo',
        DEMO_SEED_CONFIRM: 'Onflowlabs Demo',
      }),
    ).toEqual({
      error: 'Set DEMO_TENANT_SLUG to the slug of the demo tenant.',
    });
    expect(
      parseDemoTenantCommand({
        DEMO_TENANT_SLUG: 'onflowlabs',
        DEMO_SEED_CONFIRM: 'otro-negocio',
      }),
    ).toEqual({ error: 'Set DEMO_SEED_CONFIRM to the same slug to confirm.' });
  });

  it('trims the slug and defaults the edition to 1', () => {
    expect(
      parseDemoTenantCommand({
        DEMO_TENANT_SLUG: ' onflowlabs ',
        DEMO_SEED_CONFIRM: 'onflowlabs',
        DEMO_SEED_EDITION: ' ',
      }),
    ).toEqual({
      slug: 'onflowlabs',
      edition: '1',
      passwords: {},
      adoptConfig: false,
      dryRun: false,
    });
    expect(
      parseDemoTenantCommand({
        DEMO_TENANT_SLUG: 'onflowlabs',
        DEMO_SEED_CONFIRM: 'onflowlabs',
        DEMO_SEED_EDITION: '2',
      }),
    ).toEqual({
      slug: 'onflowlabs',
      edition: '2',
      passwords: {},
      adoptConfig: false,
      dryRun: false,
    });
  });

  it('reads the opt-ins and refuses a misspelled one', () => {
    const env = {
      DEMO_TENANT_SLUG: 'onflowlabs',
      DEMO_SEED_CONFIRM: 'onflowlabs',
    };
    expect(
      parseDemoTenantCommand({
        ...env,
        DEMO_ADOPT_CONFIG: 'true',
        DEMO_SEED_DRY_RUN: 'true',
      }),
    ).toMatchObject({ adoptConfig: true, dryRun: true });
    expect(parseDemoTenantCommand({ ...env, DEMO_SEED_DRY_RUN: '1' })).toEqual({
      error: 'Set DEMO_SEED_DRY_RUN to true or false, or leave it unset.',
    });
  });

  it('summarizes the run without identifiers or credentials', () => {
    expect(
      formatDemoTenantSummary('onflowlabs', '2', {
        tenantId: demo.id,
        anchorDate: '2026-12-16',
        credentials: { staff: 'EXISTING', evaluador: 'ALIGNED' },
        dryRun: false,
        config: { hours: 'REPLACED', deposit: 'UNCHANGED' },
        legacyEvaluators: {
          retired: ['evaluador@onflowlabs.com'],
          protected: [],
        },
        evaluatorPermissionsAdded: [],
        trainingBlock: 'WITHDRAWN',
        created: {
          bookings: 0,
          skippedOccupied: 3,
          skippedBlocked: 1,
          skippedInactive: 0,
        },
      }),
    ).toBe(
      'Demo data for "onflowlabs" (edition 2, today 2026-12-16 in the business timezone): ' +
        '0 new bookings, 3 skipped on occupied slots, 1 inside active blocks, ' +
        '0 on deactivated services or resources; ' +
        'training block withdrawn (it would cover current bookings). ' +
        'Base hours replaced; deposit policy unchanged. ' +
        'Legacy evaluator memberships deactivated: evaluador@onflowlabs.com; left as Admin or protected: none. ' +
        'Permissions added to the existing Evaluador role: none. ' +
        'Accounts: staff credential kept (already had one), evaluador credential aligned. ' +
        'No holds, messages or jobs were created.',
    );
  });
});
