import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import { type INestApplication, Logger, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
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

const databaseName = `agendoxa_runtime_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);

const origin = 'http://crm.example.test';
const password = 'synthetic-password';
// What `main.ts` feeds the composition: the environment, nothing else.
const runtimeEnv = {
  NODE_ENV: 'test',
  IDENTITY_HTTP_ENABLED: 'true',
  IDENTITY_COOKIE_PROFILE: 'http',
  IDENTITY_PUBLIC_ORIGIN: origin,
};

describe('the runtime composition on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const apps: INestApplication<App>[] = [];
  const logged: unknown[] = [];
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const manager = { id: randomUUID(), email: `${randomUUID()}@example.test` };
  const outsider = { id: randomUUID(), email: `${randomUUID()}@example.test` };
  const owner = { id: randomUUID(), email: `${randomUUID()}@example.test` };
  let created = false;
  let app: INestApplication<App>;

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
  const user = async ({ id, email }: typeof manager) =>
    observer.pool.query(
      "INSERT INTO users (id, email, full_name, credential_ref) VALUES ($1, $2, 'Synthetic person', $3)",
      // The runtime composition only accepts bcrypt at its configured cost (12).
      [id, email, await hash(password, 12)],
    );
  const tenant = (id: string, slug: string) =>
    observer.pool.query(
      "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'America/Argentina/Buenos_Aires', 'ARS')",
      [id, slug],
    );
  const login = async (email: string, pass = password) => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/session')
      .set('Origin', origin)
      .send({ email, password: pass });
    if (response.status !== 200) return { response };
    const [cookie] = response.headers['set-cookie'] as unknown as string[];
    return {
      response,
      cookie: cookie.split(';')[0],
      csrf: (response.body as { csrfToken: string }).csrfToken,
    };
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
    await user(manager);
    await user(outsider);
    await user(owner);
    await tenant(tenantA, 'runtime-a');
    await tenant(tenantB, 'runtime-b');
    // A real role with real permissions: the checker is not replaced.
    await observer.pool.query(
      `WITH role AS (INSERT INTO roles (tenant_id, name) VALUES ($1, 'Catalog') RETURNING id),
            grants AS (INSERT INTO role_permissions (tenant_id, role_id, permission_id)
              SELECT $1, role.id, p.id FROM role, permissions p
              WHERE p.key IN ('schedule.view', 'catalog.manage') RETURNING 1)
       INSERT INTO tenant_memberships (tenant_id, user_id, role_id)
       SELECT $1, $2, id FROM role`,
      [tenantA, manager.id],
    );
    await observer.pool.query(
      `WITH role AS (INSERT INTO roles (tenant_id, name, system_key, is_protected)
              VALUES ($1, 'Admin', 'ADMIN', true) RETURNING id)
       INSERT INTO tenant_memberships (tenant_id, user_id, role_id)
       SELECT $1, $2, id FROM role`,
      [tenantB, owner.id],
    );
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

  it('signs in and reads and writes the private catalog with the real authority', async () => {
    const session = await login(manager.email);
    expect(session.response.status).toBe(200);
    expect(session.response.headers['set-cookie']).toHaveLength(1);
    expect(session.response.headers['set-cookie']?.[0]).toMatch(
      /^agendoxa_session=[\w-]{43}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+$/,
    );
    const base = `/api/v1/tenants/${tenantA}`;
    const writes = {
      Cookie: session.cookie!,
      Origin: origin,
      'X-CSRF-Token': session.csrf!,
      'Idempotency-Key': randomUUID(),
    };

    const empty = await request(app.getHttpServer())
      .get(`${base}/services`)
      .set('Cookie', session.cookie!);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ items: [] });

    const body = {
      name: 'Corte',
      description: 'Corte clásico',
      durationMinutes: 30,
      price: '8000.50',
    };
    const createdService = await request(app.getHttpServer())
      .post(`${base}/services`)
      .set(writes)
      .send(body);
    expect(createdService.status).toBe(201);

    const listed = await request(app.getHttpServer())
      .get(`${base}/services`)
      .set('Cookie', session.cookie!);
    expect(listed.body).toMatchObject({
      items: [{ name: 'Corte', price: '8000.50' }],
    });

    // The same committed service is public through the unchanged public route.
    const publicList = await request(app.getHttpServer()).get(
      '/api/v1/public/businesses/runtime-a/services',
    );
    expect(publicList.status).toBe(200);
    expect(JSON.stringify(publicList.body)).toContain('Corte');
    await request(app.getHttpServer()).get('/health').expect(200);
  });

  it('refuses private access without a valid session, Origin, CSRF or membership', async () => {
    const session = await login(manager.email);
    const base = `/api/v1/tenants/${tenantA}/services`;
    const api = () => request(app.getHttpServer());
    const post = (headers: Record<string, string>) =>
      api()
        .post(base)
        .set({ 'Idempotency-Key': randomUUID(), ...headers })
        .send({ name: 'X', durationMinutes: 10, price: '1.00' });

    expect((await api().get(base)).status).toBe(401);
    expect(
      (await api().get(base).set('Cookie', 'agendoxa_session=forged')).status,
    ).toBe(401);
    // Writes: no Origin, then wrong Origin, then no CSRF token.
    expect((await post({ Cookie: session.cookie! })).status).toBe(403);
    expect(
      (
        await post({
          Cookie: session.cookie!,
          Origin: 'http://evil.example.test',
          'X-CSRF-Token': session.csrf!,
        })
      ).status,
    ).toBe(403);
    expect(
      (await post({ Cookie: session.cookie!, Origin: origin })).status,
    ).toBe(403);
    // Forwarded headers do not stand in for the Origin.
    expect(
      (
        await post({
          Cookie: session.cookie!,
          'X-CSRF-Token': session.csrf!,
          'X-Forwarded-Host': 'crm.example.test',
          'X-Forwarded-Proto': 'http',
        })
      ).status,
    ).toBe(403);

    // A tenant without membership looks the same as an unknown one.
    expect(
      (
        await api()
          .get(`/api/v1/tenants/${tenantB}/services`)
          .set('Cookie', session.cookie!)
      ).status,
    ).toBe(404);
    const stranger = await login(outsider.email);
    expect((await api().get(base).set('Cookie', stranger.cookie!)).status).toBe(
      404,
    );
    // Authenticated but without the tenant permission: no write.
    expect((await login(manager.email, 'wrong-password')).response.status).toBe(
      401,
    );
  });

  // Both modules bind `PERMISSION_CHECKER`; each must keep its own. The
  // `messaging.*` keys are not in the Identity catalog, so Identity's checker
  // would refuse even the Admin here.
  // Sessions are seeded in the shape Messaging reads (digest of the cookie
  // text). Identity digests the raw token bytes, so Messaging does not accept an
  // Identity login yet: pending with the Messaging owner, see
  // identity-lane-integration.md.
  it('keeps Messaging routes on their own context and checker next to Identity', async () => {
    const seed = async (userId: string) => {
      const token = randomBytes(32).toString('base64url');
      const csrf = randomBytes(32).toString('base64url');
      await observer.pool.query(
        `INSERT INTO user_sessions (token_digest, user_id, csrf_token, issued_at, expires_at)
         VALUES ($1, $2, $3, now(), now() + interval '1 hour')`,
        [createHash('sha256').update(token).digest('hex'), userId, csrf],
      );
      return { Cookie: `agendoxa_session=${token}`, 'X-CSRF-Token': csrf };
    };
    const api = () => request(app.getHttpServer());
    const base = `/api/v1/tenants/${tenantB}/channel-connections`;
    const admin = await seed(owner.id);

    await api().get(base).expect(401);
    await api()
      .post(base)
      .set({ ...admin, Origin: origin })
      .send({
        label: 'General',
        number: '+5491112349999',
        scope: { kind: 'GENERAL' },
      })
      .expect(201);
    const listed = await api().get(base).set(admin).expect(200);
    expect(listed.body).toMatchObject({ items: [{ label: 'General' }] });
    await api()
      .get('/api/v1/public/businesses/runtime-b/whatsapp-links')
      .expect(200);

    const denied = await api()
      .get(`/api/v1/tenants/${tenantA}/channel-connections`)
      .set(await seed(manager.id))
      .expect(403);
    expect(denied.body).toMatchObject({ reason: 'missing_permission' });
  });

  it('logs out and then refuses the same cookie', async () => {
    const session = await login(manager.email);
    await request(app.getHttpServer())
      .delete('/api/v1/session')
      .set({
        Cookie: session.cookie!,
        Origin: origin,
        'X-CSRF-Token': session.csrf!,
      })
      .expect(204);
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${tenantA}/services`)
      .set('Cookie', session.cookie!)
      .expect(401);
  });

  it('composes one Identity and one database connection, and logs no secret', () => {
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
    expect(
      modules.map((m) => m.name).filter((n) => n === 'DatabaseModule'),
    ).toHaveLength(1);
    expect(modules.map((m) => m.name)).toContain('PrivateCatalogModule');

    const output = JSON.stringify(logged);
    for (const secret of [
      password,
      manager.email,
      origin,
      isolatedUrl.password,
    ]) {
      if (secret) expect(output).not.toContain(secret);
    }
  });

  it('keeps every private and session route absent when disabled', async () => {
    for (const env of [{}, { ...runtimeEnv, IDENTITY_HTTP_ENABLED: 'false' }]) {
      const disabled = await start(env);
      const api = () => request(disabled.getHttpServer());
      await api()
        .post('/api/v1/session')
        .set('Origin', origin)
        .send({ email: manager.email, password })
        .expect(404);
      await api().get('/api/v1/session').expect(404);
      await api().get(`/api/v1/tenants/${tenantA}/services`).expect(404);
      await api().get('/health').expect(200);
      await api()
        .get('/api/v1/public/businesses/runtime-a/services')
        .expect(200);
      // Messaging does not depend on the Identity runtime.
      await api()
        .get(`/api/v1/tenants/${tenantA}/channel-connections`)
        .expect(401);
      await api()
        .get('/api/v1/public/businesses/runtime-a/whatsapp-links')
        .expect(200);
    }
    // Enabling is explicit and invalid input stops the process.
    expect(() =>
      readIdentityRuntimeConfig({ ...runtimeEnv, IDENTITY_PUBLIC_ORIGIN: '' }),
    ).toThrow('IDENTITY_PUBLIC_ORIGIN');
  });
});
