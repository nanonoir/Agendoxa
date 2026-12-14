import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import { tenantContextViewSchema } from '@agendoxa/shared';
import { type INestApplication, Logger, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { readIdentityRuntimeConfig } from '../src/composition/identity-runtime-config.js';
import { IdentityModule } from '../src/modules/identity/index.js';
import { configureHttp } from '../src/platform/http/configure-http.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_me_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);
const fixture = JSON.parse(
  readFileSync(
    new URL(
      '../../../packages/shared/fixtures/tenant-context.success.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as unknown;

const origin = 'http://crm.example.test';
const password = 'synthetic-password';
const runtimeEnv = {
  NODE_ENV: 'test',
  IDENTITY_HTTP_ENABLED: 'true',
  IDENTITY_COOKIE_PROFILE: 'http',
  IDENTITY_PUBLIC_ORIGIN: origin,
};
const CATALOG = [
  'availability.manage',
  'bookings.cancel',
  'bookings.correct_outcome',
  'bookings.create',
  'bookings.record_outcome',
  'bookings.reschedule',
  'catalog.manage',
  'customers.manage',
  'customers.restrict',
  'messaging.ai.manage',
  'messaging.connections.manage',
  'messaging.connections.read',
  'messaging.conversations.handoff',
  'messaging.conversations.read',
  'messaging.conversations.reply',
  'policies.manage',
  'schedule.view',
  'tenant.manage',
];

type Person = { id: string; email: string; membershipId: string };

describe('GET /tenants/:tenantId/me on the configured Identity runtime (IAM-04)', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const apps: INestApplication<App>[] = [];
  const logged: unknown[] = [];
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const roles = {} as Record<'admin' | 'custom' | 'empty', string>;
  const people = {} as Record<
    'admin' | 'custom' | 'empty' | 'outsider',
    Person
  >;
  let created = false;
  let app: INestApplication<App>;

  const api = () => request(app.getHttpServer());
  const sql = <Row extends QueryResultRow = QueryResultRow>(
    text: string,
    values: unknown[] = [],
  ) => observer.pool.query<Row>(text, values);
  const start = async (env: NodeJS.ProcessEnv) => {
    const module = await Test.createTestingModule({
      imports: [AppModule.register(readIdentityRuntimeConfig(env))],
    }).compile();
    const started = module.createNestApplication<INestApplication<App>>();
    configureHttp(started);
    await started.init();
    apps.push(started);
    return started;
  };
  const role = async (
    name: string,
    systemKey: 'ADMIN' | null,
    keys: string[],
  ) => {
    const {
      rows: [row],
    } = await sql<{ id: string }>(
      'INSERT INTO roles (tenant_id, name, system_key, is_protected) VALUES ($1, $2, $3, $4) RETURNING id',
      [tenantA, name, systemKey, systemKey === 'ADMIN'],
    );
    await sql(
      'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = ANY($3)',
      [tenantA, row.id, keys],
    );
    return row.id;
  };
  const person = async (roleId: string | null): Promise<Person> => {
    const id = randomUUID();
    const email = `${id}@example.test`;
    await sql(
      "INSERT INTO users (id, email, full_name, credential_ref) VALUES ($1, $2, 'Synthetic person', $3)",
      [id, email, await hash(password, 12)],
    );
    if (!roleId) return { id, email, membershipId: '' };
    const {
      rows: [membership],
    } = await sql<{ id: string }>(
      'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3) RETURNING id',
      [tenantA, id, roleId],
    );
    return { id, email, membershipId: membership.id };
  };
  const login = async (email: string) => {
    const response = await api()
      .post('/api/v1/session')
      .set('Origin', origin)
      .send({ email, password })
      .expect(200);
    const [cookie] = response.headers['set-cookie'] as unknown as string[];
    return cookie.split(';')[0];
  };
  const me = (tenantId: string, cookie?: string) => {
    const call = api().get(`/api/v1/tenants/${tenantId}/me`);
    return cookie ? call.set('Cookie', cookie) : call;
  };

  beforeAll(async () => {
    for (const level of ['warn', 'error', 'log'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
        logged.push(...args);
      });
    }
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder });
    for (const [id, slug] of [
      [tenantA, 'me-a'],
      [tenantB, 'me-b'],
    ]) {
      await sql(
        "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'America/Argentina/Buenos_Aires', 'ARS')",
        [id, slug],
      );
    }
    roles.admin = await role('Admin', 'ADMIN', []);
    roles.custom = await role('Recepción', null, [
      'schedule.view',
      'catalog.manage',
    ]);
    roles.empty = await role('Sin permisos', null, []);
    // A stray grant of a non-delegable key must not become effective.
    await sql(
      "INSERT INTO permissions (key, description, is_delegable) VALUES ('iam.test.admin_only', 'Admin only', false)",
    );
    await sql(
      "INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = 'iam.test.admin_only'",
      [tenantA, roles.custom],
    );
    people.admin = await person(roles.admin);
    people.custom = await person(roles.custom);
    people.empty = await person(roles.empty);
    people.outsider = await person(null);
    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    app = await start(runtimeEnv);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    try {
      for (const started of apps) await started.close();
      await observer.close();
      if (created) {
        await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
    } finally {
      await admin.close();
    }
  });

  it('gives ADMIN the whole catalog, including non-delegable keys, sorted', async () => {
    const cookie = await login(people.admin.email);
    const response = await me(tenantA, cookie).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const view = tenantContextViewSchema.parse(response.body);
    expect(view).toEqual({
      tenantId: tenantA,
      membershipId: people.admin.membershipId,
      role: { id: roles.admin, name: 'Admin', systemKey: 'ADMIN' },
      permissions: [...CATALOG, 'iam.test.admin_only'].sort(),
    });
    // The wire shape is the published fixture's shape.
    expect(Object.keys(response.body as object).sort()).toEqual(
      Object.keys(fixture as object).sort(),
    );
  });

  it('gives a custom role only its granted delegable keys, and an empty role none', async () => {
    const custom = await me(tenantA, await login(people.custom.email)).expect(
      200,
    );
    expect(tenantContextViewSchema.parse(custom.body)).toEqual({
      tenantId: tenantA,
      membershipId: people.custom.membershipId,
      role: { id: roles.custom, name: 'Recepción', systemKey: null },
      permissions: ['catalog.manage', 'schedule.view'],
    });
    const empty = await me(tenantA, await login(people.empty.email)).expect(
      200,
    );
    expect((empty.body as { permissions: string[] }).permissions).toEqual([]);
  });

  it('reads authority fresh: a committed change shows on the next request', async () => {
    const cookie = await login(people.custom.email);
    await sql(
      "DELETE FROM role_permissions WHERE role_id = $1 AND permission_id = (SELECT id FROM permissions WHERE key = 'catalog.manage')",
      [roles.custom],
    );
    expect(
      (
        (await me(tenantA, cookie).expect(200)).body as {
          permissions: string[];
        }
      ).permissions,
    ).toEqual(['schedule.view']);

    await sql('UPDATE tenant_memberships SET role_id = $2 WHERE id = $1', [
      people.custom.membershipId,
      roles.empty,
    ]);
    const moved = (await me(tenantA, cookie).expect(200)).body as {
      role: { name: string };
      permissions: string[];
    };
    expect(moved.role.name).toBe('Sin permisos');
    expect(moved.permissions).toEqual([]);

    await sql(
      "UPDATE tenant_memberships SET status = 'DEACTIVATED', deactivated_at = now() WHERE id = $1",
      [people.custom.membershipId],
    );
    const refused = await me(tenantA, cookie).expect(404);
    expect(refused.headers['cache-control']).toBe('no-store');
    expect(refused.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('answers 401 without a session, 404 for any tenant the actor cannot see, 400 for a malformed one', async () => {
    const unauthenticated = await me(tenantA).expect(401);
    expect(unauthenticated.headers['cache-control']).toBe('no-store');
    expect(unauthenticated.body).toMatchObject({
      status: 401,
      reason: 'session_required',
    });
    await me(tenantA, 'agendoxa_session=forged').expect(401);

    const cookie = await login(people.admin.email);
    // Another business, an unknown one and a user without a membership look alike.
    const other = await me(tenantB, cookie).expect(404);
    const unknown = await me(randomUUID(), cookie).expect(404);
    expect(other.body).toMatchObject({ status: 404, code: 'not_found' });
    expect({ ...unknown.body, requestId: null }).toEqual({
      ...other.body,
      requestId: null,
    });
    await me(tenantA, await login(people.outsider.email)).expect(404);
    await me('not-a-uuid', cookie).expect(400);
  });

  it('answers 503, never 401, when the authority store cannot answer, then recovers', async () => {
    const cookie = await login(people.admin.email);
    await sql('ALTER TABLE role_permissions RENAME TO role_permissions_off');
    try {
      const response = await me(tenantA, cookie).expect(503);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toMatchObject({
        status: 503,
        code: 'external_dependency',
      });
      expect(JSON.stringify(response.body)).not.toMatch(/role_permissions/);
    } finally {
      await sql('ALTER TABLE role_permissions_off RENAME TO role_permissions');
    }
    // The session was never invalidated by the outage.
    await me(tenantA, cookie).expect(200);
  });

  it('uses the one Identity composition and keeps the route absent when disabled', async () => {
    const modules = [
      ...(
        app as unknown as {
          container: { getModules(): Map<string, { metatype: Type }> };
        }
      ).container
        .getModules()
        .values(),
    ].map(({ metatype }) => metatype);
    expect(modules.filter((m) => m === IdentityModule)).toHaveLength(1);

    for (const env of [{}, { ...runtimeEnv, IDENTITY_HTTP_ENABLED: 'false' }]) {
      const disabled = await start(env);
      await request(disabled.getHttpServer())
        .get(`/api/v1/tenants/${tenantA}/me`)
        .expect(404);
    }
    const output = JSON.stringify(logged);
    for (const secret of [password, people.admin.email, isolatedUrl.password]) {
      if (secret) expect(output).not.toContain(secret);
    }
  });
});
