import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase, type DatabaseConnection } from '@agendoxa/database';
import { sessionViewSchema } from '@agendoxa/shared';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DrizzleSessionReader } from '../src/modules/identity/adapters/out/persistence/drizzle-session-reader.js';
import { DrizzleSessionViewReader } from '../src/modules/identity/adapters/out/persistence/drizzle-session-view-reader.js';
import { DrizzleUserDirectory } from '../src/modules/identity/adapters/out/persistence/drizzle-user-directory.js';
import { DrizzleTenantDirectory } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-directory.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_identity_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);
const day1 = '2020-01-01Z';
const day2 = '2020-01-02Z';

const none = { id: randomUUID(), email: 'none@example.test' };
const single = { id: randomUUID(), email: 'single@example.test' };
const several = { id: randomUUID(), email: 'several@example.test' };
const disabled = { id: randomUUID(), email: 'disabled@example.test' };
const verifier = 'synthetic-verifier-marker';
const first = { id: randomUUID(), slug: 'first-business' };
const second = { id: randomUUID(), slug: 'second-business' };

const digestOf = (value: Buffer) =>
  createHash('sha256').update(value).digest('hex');
const rawToken = randomBytes(32);
const stored = (userId: string, expires: string, revoked?: string) => ({
  tokenDigest: digestOf(randomBytes(32)),
  csrfToken: randomBytes(32).toString('base64url'),
  userId,
  issuedAt: new Date('2020-01-01'),
  expiresAt: new Date(expires),
  revokedAt: revoked ? new Date(revoked) : null,
});
const live = {
  ...stored(single.id, '2090-01-01'),
  tokenDigest: digestOf(rawToken),
};
const revoked = stored(several.id, '2090-01-01', '2020-01-02');
const expired = stored(several.id, '2020-01-31');

describe('identity reads on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  let created = false;
  let connection: DatabaseConnection;

  const viewReader = ({ db }: DatabaseConnection) =>
    new DrizzleSessionViewReader(db, new DrizzleTenantDirectory(db));

  async function membership(
    userId: string,
    tenantId: string,
    roleName: string,
    createdAt: string,
    deactivatedAt: string | null = null,
  ) {
    const role = await connection.pool.query<{ id: string }>(
      'INSERT INTO roles (tenant_id, name) VALUES ($1, $2) ON CONFLICT (tenant_id, name) DO UPDATE SET name = excluded.name RETURNING id',
      [tenantId, roleName],
    );
    const id = randomUUID();
    await connection.pool.query(
      'INSERT INTO tenant_memberships (id, tenant_id, user_id, role_id, status, deactivated_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [
        id,
        tenantId,
        userId,
        role.rows[0].id,
        deactivatedAt ? 'DEACTIVATED' : 'ACTIVE',
        deactivatedAt,
        createdAt,
      ],
    );
    return id;
  }

  let singleMembership: string;
  let severalMemberships: string[];

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    connection = createDatabase(isolatedUrl.toString());
    await migrate(connection.db, { migrationsFolder });

    for (const user of [none, single, several, disabled]) {
      await connection.pool.query(
        "INSERT INTO users (id, email, full_name, credential_ref, status) VALUES ($1, $2, 'Synthetic person', $3, $4)",
        [
          user.id,
          user.email,
          user === none ? null : verifier,
          user === disabled ? 'DISABLED' : 'ACTIVE',
        ],
      );
    }
    for (const tenant of [first, second]) {
      await connection.pool.query(
        "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'America/Argentina/Buenos_Aires', 'ARS')",
        [tenant.id, tenant.slug],
      );
    }
    await membership(none.id, first.id, 'Former', day1, day2);
    singleMembership = await membership(single.id, first.id, 'Desk', day1);
    await membership(single.id, second.id, 'Former', day1, day2);
    severalMemberships = [
      await membership(several.id, second.id, 'Coach', day1),
      await membership(several.id, first.id, 'Desk', day2),
    ];
    await membership(disabled.id, first.id, 'Desk', day1);

    for (const session of [live, revoked, expired]) {
      await connection.pool.query(
        'INSERT INTO user_sessions (token_digest, csrf_token, user_id, issued_at, expires_at, revoked_at) VALUES ($1, $2, $3, $4, $5, $6)',
        Object.values(session),
      );
    }
  }, 60_000);

  afterAll(async () => {
    try {
      await connection?.close();
      if (created) {
        await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
    } finally {
      await admin.close();
    }
  });

  it('finds an account by the exact stored key or by ID', async () => {
    const users = new DrizzleUserDirectory(connection.db);
    const account = {
      userId: single.id,
      canonicalEmail: single.email,
      active: true,
      credentialRef: verifier,
    };

    await expect(users.findByCanonicalEmail(single.email)).resolves.toEqual(
      account,
    );
    await expect(users.findById(single.id)).resolves.toEqual(account);
    for (const key of [single.email.toUpperCase(), ` ${single.email}`]) {
      await expect(users.findByCanonicalEmail(key)).resolves.toBeNull();
    }
    await expect(users.findById(randomUUID())).resolves.toBeNull();
    await expect(users.findById(none.id)).resolves.toMatchObject({
      credentialRef: null,
    });
    await expect(users.findById(disabled.id)).resolves.toMatchObject({
      active: false,
    });
  });

  it('reads a session by digest as stored, from a fresh pool and without renewal', async () => {
    const fresh = createDatabase(isolatedUrl.toString());
    const sessions = new DrizzleSessionReader(fresh.db);
    try {
      for (const session of [live, revoked, expired, live]) {
        await expect(
          sessions.findByDigest(session.tokenDigest),
        ).resolves.toEqual(session);
      }
      for (const key of [
        rawToken.toString('base64url'),
        digestOf(randomBytes(32)),
      ]) {
        await expect(sessions.findByDigest(key)).resolves.toBeNull();
      }
    } finally {
      await fresh.close();
    }
    await expect(sessions.findByDigest(live.tokenDigest)).rejects.toThrow();
  });

  it('projects only the active memberships of that user, without secrets', async () => {
    const views = viewReader(connection);
    const entry = (
      membershipId: string,
      tenant: typeof first,
      roleName: string,
    ) => ({
      membershipId,
      tenantId: tenant.id,
      tenantName: tenant.slug,
      tenantSlug: tenant.slug,
      roleName,
    });

    for (const [user, memberships] of [
      [none, []],
      [single, [entry(singleMembership, first, 'Desk')]],
      [
        several,
        [
          entry(severalMemberships[0], second, 'Coach'),
          entry(severalMemberships[1], first, 'Desk'),
        ],
      ],
    ] as const) {
      const view = await views.findActive(user.id);
      expect(view).toEqual({
        user: { id: user.id, email: user.email, fullName: 'Synthetic person' },
        memberships,
      });
      sessionViewSchema.parse({ ...view, csrfToken: live.csrfToken });
      expect(JSON.stringify(view)).not.toContain(verifier);
    }
    await expect(views.findActive(disabled.id)).resolves.toBeNull();
    await expect(views.findActive(randomUUID())).resolves.toBeNull();
  });

  it('fails instead of answering when the business read is incomplete', async () => {
    for (const [findNames, message] of [
      [() => Promise.reject(new Error('unreadable')), 'unreadable'],
      [() => Promise.resolve([]), 'Membership business could not be read'],
    ] as const) {
      const views = new DrizzleSessionViewReader(connection.db, { findNames });
      await expect(views.findActive(single.id)).rejects.toThrow(message);
    }
  });
});
