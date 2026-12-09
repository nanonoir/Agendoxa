import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import { problemSchema, tenantProfileSchema } from '@agendoxa/shared';
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { readIdentityRuntimeConfig } from '../src/composition/identity-runtime-config.js';
import { configureHttp } from '../src/platform/http/configure-http.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_profile_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);

const origin = 'http://crm.example.test';
const password = 'synthetic-password';
const runtimeEnv = {
  NODE_ENV: 'test',
  IDENTITY_HTTP_ENABLED: 'true',
  IDENTITY_COOKIE_PROFILE: 'http',
  IDENTITY_PUBLIC_ORIGIN: origin,
};

interface Person {
  membershipId: string;
  cookie: string;
  csrf: string;
}
type Json = Record<string, unknown>;
const json = (response: { body: unknown }) => response.body as Json;

describe('private tenant profile over HTTP on PostgreSQL (IAM-05)', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let created = false;
  let app: INestApplication<App>;
  const role = {
    adminA: '',
    viewerA: '',
    managerA: '',
    catalogA: '',
    adminB: '',
  };
  let adminA: Person;
  let viewerA: Person;
  let managerA: Person;
  let catalogA: Person;
  let adminB: Person;
  let outsider: Person;

  const q = <T extends object>(text: string, values: unknown[] = []) =>
    observer.pool.query<T>(text, values).then((result) => result.rows);
  const tenantRow = async (id: string) =>
    (
      await q<Record<string, unknown>>(
        'SELECT name, slug, timezone, currency, branding, collection_mode, ai_enabled, updated_at FROM tenants WHERE id = $1',
        [id],
      )
    )[0];
  const audit = (tenantId: string) =>
    q<Record<string, unknown>>(
      "SELECT action, actor_kind, actor_membership_id, target_type, target_id, channel FROM audit_events WHERE tenant_id = $1 AND action = 'tenant.profile_updated' ORDER BY occurred_at",
      [tenantId],
    );

  const newRole = async (
    tenantId: string,
    name: string,
    systemKey: string | null,
    keys: string[] = [],
  ) => {
    const [row] = await q<{ id: string }>(
      'INSERT INTO roles (tenant_id, name, system_key, is_protected) VALUES ($1, $2, $3, $4) RETURNING id',
      [tenantId, name, systemKey, systemKey === 'ADMIN'],
    );
    for (const key of keys) {
      await q(
        'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = $3',
        [tenantId, row.id, key],
      );
    }
    return row.id;
  };
  const person = async (
    tenantId: string | null,
    roleId: string | null,
    passwordHash: string,
  ): Promise<Person> => {
    const email = `${randomUUID()}@example.test`;
    const [user] = await q<{ id: string }>(
      'INSERT INTO users (email, full_name, credential_ref) VALUES ($1, $2, $3) RETURNING id',
      [email, 'Synthetic person', passwordHash],
    );
    let membershipId = '';
    if (tenantId && roleId) {
      const [membership] = await q<{ id: string }>(
        'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3) RETURNING id',
        [tenantId, user.id, roleId],
      );
      membershipId = membership.id;
    }
    const response = await request(app.getHttpServer())
      .post('/api/v1/session')
      .set('Origin', origin)
      .send({ email, password });
    expect(response.status).toBe(200);
    const [cookie] = response.headers['set-cookie'] as unknown as string[];
    return {
      membershipId,
      cookie: cookie.split(';')[0],
      csrf: (response.body as { csrfToken: string }).csrfToken,
    };
  };

  const get = (who: Person | null, tenantId: string) => {
    const call = request(app.getHttpServer()).get(
      `/api/v1/tenants/${tenantId}`,
    );
    return who ? call.set('Cookie', who.cookie) : call;
  };
  const patch = (
    who: Person | null,
    tenantId: string,
    body: unknown,
    options: { origin?: string | null; csrf?: string | null } = {},
  ) => {
    let call = request(app.getHttpServer()).patch(
      `/api/v1/tenants/${tenantId}`,
    );
    if (who) call = call.set('Cookie', who.cookie);
    const sentOrigin = options.origin === undefined ? origin : options.origin;
    if (sentOrigin) call = call.set('Origin', sentOrigin);
    const csrf = options.csrf === undefined ? who?.csrf : options.csrf;
    if (csrf) call = call.set('X-CSRF-Token', csrf);
    return call.send(body as object);
  };
  const expectProblem = (
    response: { status: number; body: unknown; headers: unknown },
    status: number,
    code: string,
    reason?: string,
  ) => {
    expect(response.status).toBe(status);
    const problem = problemSchema.parse(response.body);
    expect(problem.code).toBe(code);
    if (reason) expect(problem.reason).toBe(reason);
  };

  beforeAll(async () => {
    for (const level of ['warn', 'error', 'log'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder });
    const passwordHash = await hash(password, 12);
    for (const [id, name, slug, branding] of [
      [tenantA, 'Aurora A', 'profile-a', 'Brand A'],
      [tenantB, 'Aurora B', 'profile-b', 'Brand B'],
    ]) {
      await q(
        "INSERT INTO tenants (id, name, slug, timezone, currency, branding) VALUES ($1, $2, $3, 'America/Argentina/Buenos_Aires', 'ARS', $4)",
        [id, name, slug, branding],
      );
    }
    role.adminA = await newRole(tenantA, 'Owners', 'ADMIN');
    role.viewerA = await newRole(tenantA, 'Viewer', null, ['schedule.view']);
    role.managerA = await newRole(tenantA, 'Manager', null, [
      'schedule.view',
      'tenant.manage',
    ]);
    role.catalogA = await newRole(tenantA, 'Catalog', null, ['catalog.manage']);
    role.adminB = await newRole(tenantB, 'Owners', 'ADMIN');

    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    const module = await Test.createTestingModule({
      imports: [AppModule.register(readIdentityRuntimeConfig(runtimeEnv))],
    }).compile();
    app = module.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();

    adminA = await person(tenantA, role.adminA, passwordHash);
    viewerA = await person(tenantA, role.viewerA, passwordHash);
    managerA = await person(tenantA, role.managerA, passwordHash);
    catalogA = await person(tenantA, role.catalogA, passwordHash);
    adminB = await person(tenantB, role.adminB, passwordHash);
    outsider = await person(null, null, passwordHash);
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    try {
      await app?.close();
      await observer.close();
      if (created) {
        await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
    } finally {
      await admin.close();
    }
  });

  it('seeds tenant.manage once as a delegable permission', async () => {
    const rows = await q<{ key: string; is_delegable: boolean }>(
      "SELECT key, is_delegable FROM permissions WHERE key = 'tenant.manage'",
    );
    expect(rows).toEqual([{ key: 'tenant.manage', is_delegable: true }]);
  });

  it('reads the private profile with schedule.view or Admin, no-store, allowlisted', async () => {
    for (const who of [adminA, viewerA, managerA]) {
      const response = await get(who, tenantA);
      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      const profile = tenantProfileSchema.parse(response.body);
      expect(Object.keys(profile).sort()).toEqual([
        'branding',
        'currency',
        'id',
        'name',
        'slug',
        'timezone',
      ]);
      expect(profile).toEqual({
        id: tenantA,
        name: 'Aurora A',
        slug: 'profile-a',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
        branding: 'Brand A',
      });
      const text = JSON.stringify(response.body);
      expect(text).not.toContain(tenantB);
      expect(text).not.toContain('Aurora B');
    }
    // `catalog.manage` is no substitute for the read permission.
    expectProblem(
      await get(catalogA, tenantA),
      403,
      'forbidden',
      'missing_permission',
    );
  });

  it('answers 401, 404 and 400 for no session, other tenants and bad ids', async () => {
    expectProblem(await get(null, tenantA), 401, 'unauthorized');
    expectProblem(await get(outsider, tenantA), 404, 'not_found');
    // Another tenant's Admin and an unknown tenant look the same.
    expectProblem(await get(adminB, tenantA), 404, 'not_found');
    expectProblem(await get(adminA, tenantB), 404, 'not_found');
    expectProblem(await get(adminA, randomUUID()), 404, 'not_found');
    expectProblem(await get(adminA, 'not-a-uuid'), 400, 'validation');
  });

  it('updates name and branding with tenant.manage, leaving the rest alone', async () => {
    const before = await tenantRow(tenantA);
    const response = await patch(managerA, tenantA, {
      name: '  Aurora Palermo ',
      branding: 'Nuevo branding',
    });
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(tenantProfileSchema.parse(response.body)).toEqual({
      id: tenantA,
      name: 'Aurora Palermo',
      slug: 'profile-a',
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      branding: 'Nuevo branding',
    });
    const after = await tenantRow(tenantA);
    expect(after).toMatchObject({
      name: 'Aurora Palermo',
      branding: 'Nuevo branding',
      slug: before.slug,
      timezone: before.timezone,
      currency: before.currency,
      collection_mode: before.collection_mode,
      ai_enabled: before.ai_enabled,
    });
    expect((after.updated_at as Date) > (before.updated_at as Date)).toBe(true);

    // A single field leaves the other untouched; `null` clears branding.
    const nameOnly = await patch(adminA, tenantA, { name: 'Aurora' });
    expect(json(nameOnly)).toMatchObject({
      name: 'Aurora',
      branding: 'Nuevo branding',
    });
    const cleared = await patch(adminA, tenantA, { branding: null });
    expect(json(cleared)).toMatchObject({ name: 'Aurora', branding: null });
    expect(json(await get(viewerA, tenantA))).toMatchObject({
      name: 'Aurora',
      branding: null,
    });
    await patch(adminA, tenantA, { name: 'Aurora A', branding: 'Brand A' });

    // Tenant B was never touched.
    expect(await tenantRow(tenantB)).toMatchObject({
      name: 'Aurora B',
      branding: 'Brand B',
    });
  });

  it('records one audit event per update, without field values', async () => {
    const events = await audit(tenantA);
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events[0]).toEqual({
      action: 'tenant.profile_updated',
      actor_kind: 'MEMBER',
      actor_membership_id: managerA.membershipId,
      target_type: 'TENANT',
      target_id: tenantA,
      channel: 'CRM',
    });
    expect(JSON.stringify(events)).not.toContain('Aurora');
    expect(await audit(tenantB)).toEqual([]);
  });

  it('checks authority before validating the body', async () => {
    const eventsBefore = (await audit(tenantA)).length;
    // Read-only and unrelated permissions: forbidden, even for a bad body.
    for (const who of [viewerA, catalogA]) {
      for (const body of [{ name: 'Nuevo' }, {}, { slug: 'x' }]) {
        expectProblem(
          await patch(who, tenantA, body),
          403,
          'forbidden',
          'missing_permission',
        );
      }
    }
    expect(await tenantRow(tenantA)).toMatchObject({ name: 'Aurora A' });
    expect((await audit(tenantA)).length).toBe(eventsBefore);
  });

  it('rejects malformed payloads and non-editable fields without changing anything', async () => {
    const before = await tenantRow(tenantA);
    const eventsBefore = (await audit(tenantA)).length;
    const long = (n: number) => 'x'.repeat(n);
    const invalid: unknown[] = [
      {},
      { name: '' },
      { name: '   ' },
      { name: null },
      { name: 7 },
      { name: long(121) },
      { branding: long(2001) },
      { branding: 7 },
      { name: 'ok', slug: 'otro' },
      { timezone: 'UTC' },
      { currency: 'USD' },
      { id: randomUUID() },
      { aiEnabled: true },
      { collectionMode: 'ALL_BUSINESS' },
      { name: 'a\u0000b' },
      [],
      'name',
      null,
    ];
    for (const body of invalid) {
      const response = await patch(adminA, tenantA, body);
      expectProblem(response, 400, 'validation');
    }
    expect(await tenantRow(tenantA)).toEqual(before);
    expect((await audit(tenantA)).length).toBe(eventsBefore);
  });

  it('requires session, Origin and CSRF for the mutation', async () => {
    const before = await tenantRow(tenantA);
    const body = { name: 'Intruso' };
    expectProblem(
      await patch(null, tenantA, body),
      401,
      'unauthorized',
      'session_required',
    );
    expectProblem(
      await patch(adminA, tenantA, body, { origin: null }),
      403,
      'forbidden',
      'origin_not_allowed',
    );
    expectProblem(
      await patch(adminA, tenantA, body, { origin: 'http://evil.example' }),
      403,
      'forbidden',
      'origin_not_allowed',
    );
    expectProblem(
      await patch(adminA, tenantA, body, { csrf: null }),
      403,
      'forbidden',
      'csrf_token_invalid',
    );
    expectProblem(
      await patch(adminA, tenantA, body, { csrf: 'wrong-token' }),
      403,
      'forbidden',
      'csrf_token_invalid',
    );
    // Another session's CSRF token is not this session's.
    expectProblem(
      await patch(adminA, tenantA, body, { csrf: managerA.csrf }),
      403,
      'forbidden',
      'csrf_token_invalid',
    );
    expect(await tenantRow(tenantA)).toEqual(before);
  });

  it('never lets the path tenant authorize: other tenants and outsiders get 404', async () => {
    const before = await tenantRow(tenantA);
    const body = { name: 'Cross tenant' };
    expectProblem(await patch(adminB, tenantA, body), 404, 'not_found');
    expectProblem(await patch(outsider, tenantA, body), 404, 'not_found');
    expectProblem(await patch(adminA, tenantB, body), 404, 'not_found');
    expectProblem(await patch(adminA, 'not-a-uuid', body), 400, 'validation');
    expect(await tenantRow(tenantA)).toEqual(before);
    expect(await tenantRow(tenantB)).toMatchObject({ name: 'Aurora B' });
  });

  it('reads authority fresh: a revoked grant stops the next update', async () => {
    const [{ id }] = await q<{ id: string }>(
      'SELECT id FROM roles WHERE id = $1',
      [role.managerA],
    );
    await q(
      "DELETE FROM role_permissions WHERE role_id = $1 AND permission_id = (SELECT id FROM permissions WHERE key = 'tenant.manage')",
      [id],
    );
    try {
      expectProblem(
        await patch(managerA, tenantA, { name: 'Revocado' }),
        403,
        'forbidden',
        'missing_permission',
      );
      expect(await tenantRow(tenantA)).toMatchObject({ name: 'Aurora A' });
      // Reading still works with schedule.view.
      expect((await get(managerA, tenantA)).status).toBe(200);
    } finally {
      await q(
        'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = $3',
        [tenantA, id, 'tenant.manage'],
      );
    }
  });

  it('rechecks authority inside the guarded transaction', async () => {
    const holder = await observer.pool.connect();
    const eventsBefore = (await audit(tenantA)).length;
    try {
      await holder.query('BEGIN');
      await holder.query(
        'SELECT 1 FROM tenants WHERE id = $1 FOR NO KEY UPDATE',
        [tenantA],
      );
      // Revoke while the writer is queued on the tenant guard.
      await holder.query(
        "DELETE FROM role_permissions WHERE role_id = $1 AND permission_id = (SELECT id FROM permissions WHERE key = 'tenant.manage')",
        [role.managerA],
      );
      const pending = patch(managerA, tenantA, { name: 'Carrera' }).then(
        (response) => response,
      );
      for (let waited = 0; waited < 4_000; waited += 50) {
        const [{ n }] = await q<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%no key update%'",
        );
        if (n > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await holder.query('COMMIT');
      expectProblem(await pending, 403, 'forbidden', 'missing_permission');
    } finally {
      holder.release();
      await q(
        'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = $3 ON CONFLICT DO NOTHING',
        [tenantA, role.managerA, 'tenant.manage'],
      );
    }
    expect(await tenantRow(tenantA)).toMatchObject({ name: 'Aurora A' });
    expect((await audit(tenantA)).length).toBe(eventsBefore);
  });
});
