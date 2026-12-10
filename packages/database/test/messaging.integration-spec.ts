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

const databaseName = `agendoxa_msg_schema_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

const tenantA = randomUUID();
const tenantB = randomUUID();
const resourceA = randomUUID();
const resourceB = randomUUID();

describe('messaging core migration 0009 over existing 0000..0008 chain', () => {
  const admin = new pg.Pool({ connectionString: testUrl, max: 1 });
  const pool = new pg.Pool({ connectionString: isolatedUrl.toString() });
  let created = false;
  let previousFolder: string | undefined;

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;

    // Step 1: Apply existing 0000..0008 chain first (simulating upgrade of live DB).
    previousFolder = await mkdtemp(join(tmpdir(), 'agendoxa-msg-chain-'));
    await cp(migrationsFolder, previousFolder, { recursive: true });
    const journalPath = join(previousFolder, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 8);
    await writeFile(journalPath, JSON.stringify(journal, null, 2));

    const db = drizzle(pool);
    await migrate(db, { migrationsFolder: previousFolder });

    // Seed two tenants + one resource each BEFORE applying 0009.
    await pool.query(
      `INSERT INTO tenants (id, name, slug, timezone, currency)
       VALUES ($1, 'Alpha', 'alpha', 'America/Argentina/Buenos_Aires', 'ARS'),
              ($2, 'Beta', 'beta', 'America/Argentina/Buenos_Aires', 'ARS')`,
      [tenantA, tenantB],
    );
    await pool.query(
      `INSERT INTO resources (id, tenant_id, name, kind)
       VALUES ($1, $2, 'Silla A', 'PROFESSIONAL'),
              ($3, $4, 'Silla B', 'PROFESSIONAL')`,
      [resourceA, tenantA, resourceB, tenantB],
    );

    // Step 2: Apply 0009_messaging-core on top of populated 0000..0008 DB.
    await migrate(db, { migrationsFolder });
  });

  afterAll(async () => {
    await pool.end();
    if (previousFolder) {
      await rm(previousFolder, { recursive: true, force: true });
    }
    if (created) {
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [databaseName],
      );
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    }
    await admin.end();
  });

  it('enforces cross-tenant phone & instance uniqueness for ACTIVE/PAUSED and releases both on RETIRED', async () => {
    const connA = randomUUID();
    await pool.query(
      `INSERT INTO channel_connections
       (id, tenant_id, label, provider, provider_instance_key, phone_number, scope_kind, lifecycle, webhook_credential_ref)
       VALUES ($1, $2, 'Main A', 'WAHA', 'inst-shared-1', '+5491111111111', 'GENERAL', 'ACTIVE', 'ref-1')`,
      [connA, tenantA],
    );

    // Cross-tenant duplicate phone while ACTIVE must fail.
    await expect(
      pool.query(
        `INSERT INTO channel_connections
         (id, tenant_id, label, provider, provider_instance_key, phone_number, scope_kind, lifecycle, webhook_credential_ref)
         VALUES ($1, $2, 'Dup Phone', 'WAHA', 'inst-other', '+5491111111111', 'GENERAL', 'ACTIVE', 'ref-2')`,
        [randomUUID(), tenantB],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    // Pause connA -> uniqueness MUST still hold across tenants.
    await pool.query(
      `UPDATE channel_connections SET lifecycle = 'PAUSED', paused_at = now() WHERE id = $1`,
      [connA],
    );
    await expect(
      pool.query(
        `INSERT INTO channel_connections
         (id, tenant_id, label, provider, provider_instance_key, phone_number, scope_kind, lifecycle, webhook_credential_ref)
         VALUES ($1, $2, 'Dup Inst', 'WAHA', 'inst-shared-1', '+5491122222222', 'GENERAL', 'ACTIVE', 'ref-3')`,
        [randomUUID(), tenantB],
      ),
    ).rejects.toMatchObject({ code: '23505' });

    // Retire connA -> history stays, both phone and instance key become available.
    await pool.query(
      `UPDATE channel_connections SET lifecycle = 'RETIRED', retired_at = now() WHERE id = $1`,
      [connA],
    );

    const connB = randomUUID();
    await expect(
      pool.query(
        `INSERT INTO channel_connections
         (id, tenant_id, label, provider, provider_instance_key, phone_number, scope_kind, lifecycle, webhook_credential_ref)
         VALUES ($1, $2, 'Reused on B', 'WAHA', 'inst-shared-1', '+5491111111111', 'GENERAL', 'ACTIVE', 'ref-4')`,
        [connB, tenantB],
      ),
    ).resolves.toBeDefined();
  });

  it('rejects cross-tenant resource links, invalid handoff presets, unbounded secret rotation, and inconsistent handoff checks', async () => {
    const connA = randomUUID();
    await pool.query(
      `INSERT INTO channel_connections
       (id, tenant_id, label, provider, provider_instance_key, phone_number, scope_kind, lifecycle, webhook_credential_ref)
       VALUES ($1, $2, 'Scoped A', 'WAHA', 'inst-scoped-a', '+5491133333333', 'RESOURCES', 'ACTIVE', 'ref-scoped')`,
      [connA, tenantA],
    );

    // Cross-tenant resource assignment must be rejected by composite FK.
    await expect(
      pool.query(
        `INSERT INTO channel_connection_resources (tenant_id, connection_id, resource_id)
         VALUES ($1, $2, $3)`,
        [tenantA, connA, resourceB],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    // Invalid handoff preset (45) must fail CHECK constraint.
    await expect(
      pool.query(
        `UPDATE channel_connections SET handoff_preset_minutes = 45 WHERE id = $1`,
        [connA],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // Unbounded previous webhook secret (without expiry) must fail CHECK constraint.
    await expect(
      pool.query(
        `INSERT INTO channel_connection_credentials
         (connection_id, tenant_id, credential_ref, active_secret_encrypted, previous_secret_encrypted)
         VALUES ($1, $2, 'ref-scoped', 'v1:a:b:c', 'v1:old:b:c')`,
        [connA, tenantA],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // Inconsistent conversation handoff state (TIMED without handoff_expires_at) must fail CHECK.
    const identityId = randomUUID();
    await pool.query(
      `INSERT INTO channel_external_identities (id, tenant_id, connection_id, provider, external_sender_id)
       VALUES ($1, $2, $3, 'WAHA', '184729104829104@lid')`,
      [identityId, tenantA, connA],
    );
    await expect(
      pool.query(
        `INSERT INTO conversations
         (id, tenant_id, connection_id, external_identity_id, external_sender_id, control_mode, handoff_kind, handoff_expires_at)
         VALUES ($1, $2, $3, $4, '184729104829104@lid', 'HUMAN', 'TIMED', NULL)`,
        [randomUUID(), tenantA, connA, identityId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
