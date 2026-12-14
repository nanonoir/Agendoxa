// Functional pilot SPEC-01 (D15): an evaluator holding a custom role with
// every delegable permission can read connections and switch the business's
// AI (approved 2026-12-14), but still cannot raise its privileges, alter the
// Admin, or create/pause/retire/relink a WhatsApp connection or change its
// per-connection controls, over the real HTTP API and PostgreSQL. A second
// tenant stays invisible.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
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

const databaseName = `agendoxa_eval_access_it_${randomUUID().replaceAll('-', '')}`;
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

describe('evaluator access boundaries (functional pilot SPEC-01)', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let created = false;
  let app: INestApplication<App>;
  let passwordHash: string;
  let owner: Person;
  let evaluator: Person;
  let evaluatorRole = '';
  let adminRole = '';

  const q = <T extends object>(text: string, values: unknown[] = []) =>
    observer.pool.query<T>(text, values).then((result) => result.rows);

  const login = async (email: string) => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/session')
      .set('Origin', origin)
      .send({ email, password });
    expect(response.status).toBe(200);
    const [cookie] = response.headers['set-cookie'] as unknown as string[];
    return {
      cookie: cookie.split(';')[0],
      csrf: (response.body as { csrfToken: string }).csrfToken,
    };
  };
  const person = async (tenantId: string, roleId: string): Promise<Person> => {
    const email = `${randomUUID()}@example.test`;
    const [user] = await q<{ id: string }>(
      "INSERT INTO users (email, full_name, credential_ref) VALUES ($1, 'Synthetic person', $2) RETURNING id",
      [email, passwordHash],
    );
    const [{ id: membershipId }] = await q<{ id: string }>(
      'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3) RETURNING id',
      [tenantId, user.id, roleId],
    );
    return { membershipId, ...(await login(email)) };
  };
  const send = (
    who: Person,
    method: 'get' | 'post' | 'patch' | 'put',
    path: string,
    body?: object,
  ) => {
    let call = request(app.getHttpServer())
      [method](`/api/v1/tenants${path}`)
      .set('Cookie', who.cookie);
    if (method !== 'get')
      call = call
        .set({ Origin: origin, 'X-CSRF-Token': who.csrf })
        .set('Idempotency-Key', randomUUID());
    return body === undefined ? call : call.send(body);
  };

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder });
    passwordHash = await hash(password, 12);
    for (const [id, slug] of [
      [tenantA, 'eval-a'],
      [tenantB, 'eval-b'],
    ]) {
      await q(
        "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'America/Argentina/Buenos_Aires', 'ARS')",
        [id, slug],
      );
    }
    [{ id: adminRole }] = await q<{ id: string }>(
      "INSERT INTO roles (tenant_id, name, system_key, is_protected) VALUES ($1, 'Admin', 'ADMIN', true) RETURNING id",
      [tenantA],
    );
    // The broadest custom role the catalog allows: every delegable key.
    [{ id: evaluatorRole }] = await q<{ id: string }>(
      "INSERT INTO roles (tenant_id, name) VALUES ($1, 'Evaluador') RETURNING id",
      [tenantA],
    );
    await q(
      'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE is_delegable',
      [tenantA, evaluatorRole],
    );
    const [{ id: adminRoleB }] = await q<{ id: string }>(
      "INSERT INTO roles (tenant_id, name, system_key, is_protected) VALUES ($1, 'Admin', 'ADMIN', true) RETURNING id",
      [tenantB],
    );

    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    const module = await Test.createTestingModule({
      imports: [AppModule.register(readIdentityRuntimeConfig(runtimeEnv))],
    }).compile();
    app = module.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();

    owner = await person(tenantA, adminRole);
    evaluator = await person(tenantA, evaluatorRole);
    await person(tenantB, adminRoleB);
  });

  afterAll(async () => {
    await app?.close();
    await observer.pool.end();
    if (created)
      await admin.pool.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    await admin.pool.end();
    vi.unstubAllEnvs();
  });

  it('keeps the connection lifecycle Admin-only', async () => {
    const [manage] = await q<{ is_delegable: boolean }>(
      "SELECT is_delegable FROM permissions WHERE key = 'messaging.connections.manage'",
    );
    expect(manage?.is_delegable).toBe(false);

    const missing = randomUUID();
    for (const action of ['pause', 'resume', 'retire', 'qr']) {
      await send(
        evaluator,
        'post',
        `/${tenantA}/channel-connections/${missing}/${action}`,
        {},
      ).expect(403);
      // The Admin passes authorization and only misses the connection.
      await send(
        owner,
        'post',
        `/${tenantA}/channel-connections/${missing}/${action}`,
        {},
      ).expect(404);
    }
    await send(evaluator, 'post', `/${tenantA}/channel-connections`, {
      label: 'Nueva',
      number: '+5491112340001',
      scope: { kind: 'GENERAL' },
    }).expect(403);
    await send(
      evaluator,
      'patch',
      `/${tenantA}/channel-connections/${missing}/controls`,
      { aiEnabled: false },
    ).expect(403);

    // Reading is delegable.
    await send(evaluator, 'get', `/${tenantA}/channel-connections`).expect(200);
  });

  it('switches the business AI off and on', async () => {
    for (const enabled of [false, true]) {
      const response = await send(evaluator, 'put', `/${tenantA}/settings/ai`, {
        enabled,
      }).expect(200);
      expect((response.body as { enabled: boolean }).enabled).toBe(enabled);
      const [tenant] = await q<{ ai_enabled: boolean }>(
        'SELECT ai_enabled FROM tenants WHERE id = $1',
        [tenantA],
      );
      expect(tenant?.ai_enabled).toBe(enabled);
    }
    // Messaging's audit writer is still the Noop in the default wiring: its
    // persistence is SPEC-07 work, so no audit row is asserted here.
    // Another business's AI stays out of reach.
    expect(
      (
        await send(evaluator, 'put', `/${tenantB}/settings/ai`, {
          enabled: false,
        })
      ).status,
    ).toBeGreaterThanOrEqual(403);
  });

  it('cannot raise its privileges or alter the Admin', async () => {
    await send(evaluator, 'post', `/${tenantA}/roles`, {
      name: 'Super',
      permissions: [],
    }).expect(403);
    await send(
      evaluator,
      'put',
      `/${tenantA}/roles/${evaluatorRole}/permissions`,
      { permissions: ['messaging.connections.manage'] },
    ).expect(403);
    await send(evaluator, 'patch', `/${tenantA}/roles/${adminRole}`, {
      name: 'Otro',
    }).expect(403);
    await send(
      evaluator,
      'patch',
      `/${tenantA}/memberships/${owner.membershipId}`,
      { status: 'INACTIVE' },
    ).expect(403);
    await send(
      evaluator,
      'patch',
      `/${tenantA}/memberships/${evaluator.membershipId}`,
      { roleId: adminRole },
    ).expect(403);

    const [state] = await q<{ role_id: string; status: string }>(
      'SELECT role_id, status FROM tenant_memberships WHERE id = $1',
      [owner.membershipId],
    );
    expect(state).toEqual({ role_id: adminRole, status: 'ACTIVE' });
    const [self] = await q<{ role_id: string }>(
      'SELECT role_id FROM tenant_memberships WHERE id = $1',
      [evaluator.membershipId],
    );
    expect(self?.role_id).toBe(evaluatorRole);
  });

  it('sees nothing of another tenant', async () => {
    for (const path of ['/channel-connections', '/conversations', '/roles'])
      expect(
        (await send(evaluator, 'get', `/${tenantB}${path}`)).status,
      ).toBeGreaterThanOrEqual(403);
  });
});
