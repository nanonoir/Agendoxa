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

const databaseName = `agendoxa_availability_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

describe('availability migration over develop through 0006', () => {
  const admin = new pg.Pool({ connectionString: testUrl, max: 1 });
  const pool = new pg.Pool({ connectionString: isolatedUrl.toString() });
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const tenantCalendarId = randomUUID();
  const resourceCalendarId = randomUUID();
  const resourceId = randomUUID();
  const ruleId = randomUUID();
  const legacyExceptionId = randomUUID();
  const authorId = randomUUID();
  const removerId = randomUUID();
  const otherRemoverId = randomUUID();
  const removedAt = new Date('2030-01-02T00:00:00Z');
  let created = false;
  let previousFolder: string | undefined;

  function insertException(id: string, calendarId: string) {
    return pool.query(
      `INSERT INTO availability_exceptions
        (id, tenant_id, calendar_id, kind, start_at, end_at, reason, created_by_membership_id)
       VALUES ($1, $2, $3, 'BLOCK', '2030-01-01T10:00Z', '2030-01-01T11:00Z', 'Legacy reason', $4)`,
      [id, tenantId, calendarId, authorId],
    );
  }

  function updateRemoval(
    exceptionId: string,
    at: Date | null,
    membershipId: string | null,
  ) {
    return pool.query(
      'UPDATE availability_exceptions SET removed_at = $2, removed_by_membership_id = $3 WHERE id = $1',
      [exceptionId, at, membershipId],
    );
  }

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    previousFolder = await mkdtemp(join(tmpdir(), 'agendoxa-chain-'));
    await cp(migrationsFolder, previousFolder, { recursive: true });
    const journalPath = join(previousFolder, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 6);
    expect(journal.entries.at(-1)?.tag).toBe('0006_user-sessions');
    await writeFile(journalPath, JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: previousFolder });

    await pool.query(
      `INSERT INTO tenants (id, name, slug, timezone, currency)
       VALUES ($1, 'Configured', 'configured', 'America/Argentina/Buenos_Aires', 'ARS'),
              ($2, 'Missing calendar', 'missing-calendar', 'America/Argentina/Buenos_Aires', 'ARS')`,
      [tenantId, otherTenantId],
    );
    const userId = randomUUID();
    const removerUserId = randomUUID();
    const roleId = randomUUID();
    const otherRoleId = randomUUID();
    await pool.query(
      `INSERT INTO users (id, email, full_name)
       VALUES ($1, 'author@example.test', 'Author'), ($2, 'remover@example.test', 'Remover')`,
      [userId, removerUserId],
    );
    await pool.query(
      `INSERT INTO roles (id, tenant_id, name, system_key)
       VALUES ($1, $2, 'Staff', 'STAFF'), ($3, $4, 'Staff', 'STAFF')`,
      [roleId, tenantId, otherRoleId, otherTenantId],
    );
    await pool.query(
      `INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id)
       VALUES ($1, $2, $3, $4), ($5, $2, $6, $4), ($7, $8, $6, $9)`,
      [
        authorId,
        tenantId,
        userId,
        roleId,
        removerId,
        removerUserId,
        otherRemoverId,
        otherTenantId,
        otherRoleId,
      ],
    );
    await pool.query(
      "INSERT INTO resources (id, tenant_id, name, kind) VALUES ($1, $2, 'Resource', 'PROFESSIONAL')",
      [resourceId, tenantId],
    );
    await pool.query(
      `INSERT INTO availability_calendars (id, tenant_id, scope, resource_id)
       VALUES ($1, $2, 'TENANT', NULL), ($3, $2, 'RESOURCE', $4)`,
      [tenantCalendarId, tenantId, resourceCalendarId, resourceId],
    );
    await pool.query(
      `INSERT INTO availability_rules (id, tenant_id, calendar_id, weekday, start_time, end_time)
       VALUES ($1, $2, $3, 6, '23:00', '24:00')`,
      [ruleId, tenantId, tenantCalendarId],
    );
    await insertException(legacyExceptionId, tenantCalendarId);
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

  it('backfills one empty tenant calendar and preserves configured calendars on repeat migration', async () => {
    const tenantCalendars = () =>
      pool.query(`
        SELECT calendar.id, calendar.tenant_id, calendar.resource_id, calendar.archived_at,
               count(rule.id)::int AS rule_count
        FROM availability_calendars AS calendar
        LEFT JOIN availability_rules AS rule
          ON rule.tenant_id = calendar.tenant_id AND rule.calendar_id = calendar.id
        WHERE calendar.scope = 'TENANT'
        GROUP BY calendar.id
        ORDER BY calendar.tenant_id
      `);
    const beforeRetry = await tenantCalendars();
    expect(beforeRetry.rows).toHaveLength(2);
    expect(beforeRetry.rows).toEqual(
      expect.arrayContaining([
        {
          id: tenantCalendarId,
          tenant_id: tenantId,
          resource_id: null,
          archived_at: null,
          rule_count: 1,
        },
        {
          id: expect.any(String),
          tenant_id: otherTenantId,
          resource_id: null,
          archived_at: null,
          rule_count: 0,
        },
      ]),
    );

    await migrate(drizzle(pool), { migrationsFolder });
    expect((await tenantCalendars()).rows).toEqual(beforeRetry.rows);
  });

  it('keeps legacy exception attribution, calendar references and the 24:00 end of day', async () => {
    const rule = await pool.query(
      'SELECT calendar_id, weekday, start_time, end_time FROM availability_rules WHERE id = $1',
      [ruleId],
    );
    expect(rule.rows).toEqual([
      {
        calendar_id: tenantCalendarId,
        weekday: 6,
        start_time: '23:00:00',
        end_time: '24:00:00',
      },
    ]);
    const history = await pool.query(
      `SELECT calendar_id, reason, created_by_membership_id, removed_at, removed_by_membership_id
       FROM availability_exceptions WHERE id = $1`,
      [legacyExceptionId],
    );
    expect(history.rows).toEqual([
      {
        calendar_id: tenantCalendarId,
        reason: 'Legacy reason',
        created_by_membership_id: authorId,
        removed_at: null,
        removed_by_membership_id: null,
      },
    ]);
  });

  it('requires paired removal fields and retains a deactivated same-tenant remover', async () => {
    const exceptionId = randomUUID();
    await insertException(exceptionId, tenantCalendarId);
    await expect(
      updateRemoval(exceptionId, removedAt, null),
    ).rejects.toMatchObject({
      constraint: 'availability_exceptions_removal_attribution',
    });
    await expect(
      updateRemoval(exceptionId, null, removerId),
    ).rejects.toMatchObject({
      constraint: 'availability_exceptions_removal_attribution',
    });
    await expect(
      updateRemoval(exceptionId, removedAt, otherRemoverId),
    ).rejects.toMatchObject({
      constraint: 'availability_exceptions_remover_same_tenant_fk',
    });
    await updateRemoval(exceptionId, removedAt, removerId);
    await pool.query(
      "UPDATE tenant_memberships SET status = 'DEACTIVATED', deactivated_at = $2 WHERE id = $1",
      [removerId, removedAt],
    );
    await expect(
      pool.query('DELETE FROM tenant_memberships WHERE id = $1', [removerId]),
    ).rejects.toMatchObject({
      constraint: 'availability_exceptions_remover_same_tenant_fk',
    });

    const history = await pool.query(
      'SELECT created_by_membership_id, removed_at, removed_by_membership_id FROM availability_exceptions WHERE id = $1',
      [exceptionId],
    );
    expect(history.rows).toEqual([
      {
        created_by_membership_id: authorId,
        removed_at: removedAt,
        removed_by_membership_id: removerId,
      },
    ]);
  });

  it('keeps the resource calendar history while allowing one replacement active calendar', async () => {
    const insertCalendar = () =>
      pool.query<{ id: string }>(
        `INSERT INTO availability_calendars (tenant_id, scope, resource_id)
         VALUES ($1, 'RESOURCE', $2) RETURNING id`,
        [tenantId, resourceId],
      );
    await expect(insertCalendar()).rejects.toMatchObject({
      constraint: 'availability_calendars_resource_scope_key',
    });
    await expect(
      pool.query(
        'UPDATE availability_calendars SET archived_at = $2 WHERE id = $1',
        [tenantCalendarId, removedAt],
      ),
    ).rejects.toMatchObject({
      constraint: 'availability_calendars_archive_resource_only',
    });

    const historicalExceptionId = randomUUID();
    await insertException(historicalExceptionId, resourceCalendarId);
    await updateRemoval(historicalExceptionId, removedAt, authorId);
    await pool.query(
      'UPDATE availability_calendars SET archived_at = $2 WHERE id = $1',
      [resourceCalendarId, removedAt],
    );
    const replacement = await insertCalendar();
    expect(replacement.rows[0].id).not.toBe(resourceCalendarId);
    await expect(insertCalendar()).rejects.toMatchObject({
      constraint: 'availability_calendars_resource_scope_key',
    });
    await expect(
      pool.query('DELETE FROM availability_calendars WHERE id = $1', [
        resourceCalendarId,
      ]),
    ).rejects.toMatchObject({
      constraint: 'availability_exceptions_calendar_same_tenant_fk',
    });

    const calendars = await pool.query(
      `SELECT calendar.id, calendar.archived_at, exception.id AS exception_id
       FROM availability_calendars AS calendar
       LEFT JOIN availability_exceptions AS exception
         ON exception.tenant_id = calendar.tenant_id AND exception.calendar_id = calendar.id
       WHERE calendar.tenant_id = $1 AND calendar.resource_id = $2
       ORDER BY calendar.archived_at NULLS LAST`,
      [tenantId, resourceId],
    );
    expect(calendars.rows).toEqual([
      {
        id: resourceCalendarId,
        archived_at: removedAt,
        exception_id: historicalExceptionId,
      },
      { id: replacement.rows[0].id, archived_at: null, exception_id: null },
    ]);
  });
});
