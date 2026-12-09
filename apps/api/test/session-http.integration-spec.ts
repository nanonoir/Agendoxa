import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import {
  problemSchema,
  SESSION_ABSOLUTE_LIFETIME_SECONDS,
  sessionViewSchema,
  type SessionCookieProfile,
} from '@agendoxa/shared';
import {
  type DynamicModule,
  type INestApplication,
  Logger,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PasswordVerifier } from '../src/modules/identity/application/password-verifier.js';
import {
  SESSION_VIEW_READER,
  type SessionViewReader,
} from '../src/modules/identity/application/ports.js';
import { SessionLifecycle } from '../src/modules/identity/application/session-lifecycle.js';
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

const databaseName = `agendoxa_session_http_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const repository = (path: string) =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const fixtures = JSON.parse(
  readFileSync(
    repository('packages/shared/fixtures/session-problems.json'),
    'utf8',
  ),
) as Record<string, Record<string, unknown>>;

// Synthetic installation settings: nothing here is a deployment value.
const origins = {
  http: 'http://crm.example.test',
  https: 'https://crm.example.test',
};
const email = 'synthetic@example.test';
const password = 'synthetic-password';
const marker = 'SYNTHETIC-MARKER';
type Method = 'post' | 'get' | 'delete';

describe('session routes on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const state = { ms: Date.UTC(2030, 0, 1) };
  const clock = { now: () => new Date(state.ms) };
  const apps: INestApplication<App>[] = [];
  const seen = new Set<string>();
  const logged: unknown[] = [];
  let created = false;
  let app: INestApplication<App>;
  let secureApp: INestApplication<App>;

  const identity = (profile: SessionCookieProfile): DynamicModule =>
    IdentityModule.register({
      canonicalEmail: (value) => value.toLowerCase(),
      bcrypt: { concurrency: 1, queueSize: 4, waitMs: 1_000 },
      bcryptCost: 4,
      admission: { maxKeys: 8, maxInflight: 4, maxWaitMs: 1_000 },
      lockTimeoutMs: 200,
      clock,
      http: { publicOrigin: origins[profile], cookieProfile: profile },
    });
  const start = async (...imports: Array<DynamicModule | typeof AppModule>) => {
    const moduleFixture = await Test.createTestingModule({ imports }).compile();
    const started =
      moduleFixture.createNestApplication<INestApplication<App>>();
    configureHttp(started);
    await started.init();
    apps.push(started);
    return started;
  };

  /** Every session response is private and every problem fits the contract. */
  const send = async (
    method: Method,
    headers: Record<string, string> = {},
    body?: string | object,
    target = app,
  ) => {
    const test = request(target.getHttpServer())[method]('/api/v1/session');
    test.set(headers);
    if (body !== undefined) test.send(body);
    const response = await test;
    seen.add(`${method} ${response.status}`);
    expect(response.headers['cache-control']).toBe('no-store');
    if (response.status >= 400) {
      problemSchema.parse(response.body);
      expect(response.headers['set-cookie']).toBeUndefined();
    }
    return response;
  };
  const origin = { Origin: origins.http };
  const signIn = (body: string | object = { email, password }) =>
    send('post', origin, body);
  const open = async () => {
    const response = await signIn();
    expect(response.status).toBe(200);
    const [cookie] = response.headers['set-cookie'] as unknown as string[];
    return {
      cookie: cookie.split(';')[0],
      csrf: sessionViewSchema.parse(response.body).csrfToken,
    };
  };
  const logout = (session: { cookie: string; csrf: string }) =>
    send('delete', {
      ...origin,
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
    });
  const problem = (response: request.Response, name: string) => {
    const { type, status, code, reason } = fixtures[name];
    const body = response.body as Record<string, unknown>;
    expect([body.type, body.status, body.code, body.reason]).toEqual([
      type,
      status,
      code,
      reason,
    ]);
    expect(response.status).toBe(status);
  };
  const rows = async () =>
    (
      await observer.pool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM user_sessions WHERE revoked_at IS NULL',
      )
    ).rows[0].total;

  beforeAll(async () => {
    for (const level of ['warn', 'error'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
        logged.push(...args);
      });
    }
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, {
      migrationsFolder: repository('packages/database/drizzle'),
    });
    const userId = randomUUID();
    const tenantId = randomUUID();
    await observer.pool.query(
      "INSERT INTO users (id, email, full_name, credential_ref) VALUES ($1, $2, 'Synthetic person', $3)",
      [userId, email, await hash(password, 4)],
    );
    await observer.pool.query(
      "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, 'Synthetic', 'synthetic', 'America/Argentina/Buenos_Aires', 'ARS')",
      [tenantId],
    );
    await observer.pool.query(
      `WITH role AS (INSERT INTO roles (tenant_id, name) VALUES ($1, 'Desk') RETURNING id)
       INSERT INTO tenant_memberships (tenant_id, user_id, role_id) SELECT $1, $2, id FROM role`,
      [tenantId, userId],
    );
    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    app = await start(AppModule, identity('http'));
    secureApp = await start(identity('https'));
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

  it('sets, reads and clears only the selected cookie profile', async () => {
    for (const profile of ['http', 'https'] as const) {
      const target = profile === 'http' ? app : secureApp;
      const headers = { Origin: origins[profile] };
      const [name, other, secure] =
        profile === 'http'
          ? ['agendoxa_session', '__Host-agendoxa_session', '']
          : ['__Host-agendoxa_session', 'agendoxa_session', ' Secure;'];
      const flags = `HttpOnly;${secure} SameSite=Lax; Path=/; Max-Age=`;

      const created = await send('post', headers, { email, password }, target);
      expect(created.status).toBe(200);
      const view = sessionViewSchema.parse(created.body);
      expect(view.memberships).toMatchObject([{ tenantSlug: 'synthetic' }]);
      const set = created.headers['set-cookie'] as unknown as string[];
      expect(set).toHaveLength(1);
      expect(set[0]).toMatch(
        new RegExp(`^${name}=[\\w-]{43}; ${flags}2592000$`),
      );
      const cookie = set[0].split(';')[0];
      const token = cookie.slice(name.length + 1);

      const current = await send('get', { Cookie: cookie }, undefined, target);
      expect(current.body).toEqual(view);
      expect(current.headers['set-cookie']).toBeUndefined();

      for (const presented of [
        '',
        `${other}=${token}`,
        `${cookie}; ${cookie}`,
        `${name}=${marker}`,
      ]) {
        const refused = await send(
          'get',
          { Cookie: presented },
          undefined,
          target,
        );
        problem(refused, 'sessionRequired');
      }
      const ended = await send(
        'delete',
        { ...headers, Cookie: cookie, 'X-CSRF-Token': view.csrfToken },
        undefined,
        target,
      );
      expect(ended.status).toBe(204);
      expect(ended.headers['set-cookie']).toEqual([`${name}=; ${flags}0`]);
    }
  });

  it('revokes one session only after Origin and CSRF pass', async () => {
    const first = await open();
    const second = await open();
    problem(await send('delete', { Cookie: first.cookie }), 'originNotAllowed');
    for (const csrf of ['', second.csrf, `${first.csrf}x`]) {
      problem(await logout({ ...first, csrf }), 'csrfTokenInvalid');
    }
    expect((await send('get', { Cookie: first.cookie })).status).toBe(200);

    expect((await logout(first)).status).toBe(204);
    problem(await send('get', { Cookie: first.cookie }), 'sessionRequired');
    problem(await logout(first), 'sessionRequired');
    expect((await send('get', { Cookie: second.cookie })).status).toBe(200);

    state.ms += 30 * 24 * 60 * 60 * 1000;
    problem(await send('get', { Cookie: second.cookie }), 'sessionRequired');
  });

  it('requires the exact Origin before any password work', async () => {
    const verify = vi.spyOn(app.get(PasswordVerifier), 'verify');
    const attempts: Record<string, string>[] = [
      {},
      { Origin: 'null' },
      { Origin: `${origins.http}/` },
      { Origin: origins.https },
      { 'X-Forwarded-Host': 'crm.example.test', Referer: origins.http },
    ];
    for (const headers of attempts) {
      const response = await send('post', headers, { email, password });
      problem(response, 'originNotAllowed');
    }
    expect(verify).not.toHaveBeenCalled();
    verify.mockRestore();
  });

  it('rejects bad bodies and credentials without echoing them', async () => {
    const tooLong = await signIn({ email, password: 'é'.repeat(37) });
    problem(tooLong, 'passwordTooLong');
    expect(tooLong.body).toMatchObject({
      errors: fixtures.passwordTooLong.errors,
    });

    const unknown = await signIn({ email, password, [marker]: marker });
    expect(unknown.body).toMatchObject({
      status: 400,
      errors: [{ path: '', message: 'Unknown fields are not allowed' }],
    });
    const responses = [unknown];
    for (const [type, body] of [
      ['application/json', `{"password": ${marker}`],
      ['application/json', `{"password":"${marker}`],
      ['application/x-www-form-urlencoded', `email=${email}&password=x`],
      ['text/plain', marker],
    ]) {
      const response = await send(
        'post',
        { ...origin, 'Content-Type': type },
        body,
      );
      expect(response.status).toBe(400);
      responses.push(response);
    }
    for (const credentials of [
      { email, password: marker },
      { email: 'nobody@example.test', password: marker },
    ]) {
      const refused = await signIn(credentials);
      problem(refused, 'invalidCredentials');
      responses.push(refused);
    }
    // The commit can refuse a verified credential that changed meanwhile.
    vi.spyOn(app.get(SessionLifecycle), 'signIn').mockResolvedValueOnce({
      kind: 'rejected',
    });
    problem(await signIn(), 'invalidCredentials');

    for (const response of responses) {
      expect(response.text).not.toContain(marker);
    }
    expect(logged.join('\n')).not.toContain(marker);
  });

  it('throttles with Retry-After and no reason', async () => {
    const credentials = { email: 'limited@example.test', password: 'wrong' };
    for (let attempt = 0; attempt < 10; attempt++) {
      expect((await signIn(credentials)).status).toBe(401);
    }
    const limited = await send(
      'post',
      { ...origin, 'X-Forwarded-For': '203.0.113.7' },
      credentials,
    );
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('300');
    expect(limited.body).toMatchObject({ code: 'rate_limited' });
    expect(limited.body).not.toHaveProperty('reason');
  });

  it('answers 503 on outages, keeps the session and recovers', async () => {
    const session = await open();
    const before = await rows();
    const holder = await observer.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM users FOR UPDATE');
      problem(await signIn(), 'unavailable');
      problem(await logout(session), 'unavailable');
      await holder.query('ROLLBACK');
      expect(await rows()).toBe(before);

      await holder.query('ALTER TABLE user_sessions RENAME TO hidden');
      problem(await send('get', { Cookie: session.cookie }), 'unavailable');
      problem(await logout(session), 'unavailable');
      await holder.query('ALTER TABLE hidden RENAME TO user_sessions');

      // The view fails after the commit: no cookie and no claim of rollback.
      await holder.query('ALTER TABLE tenant_memberships RENAME TO hidden');
      problem(await signIn(), 'unavailable');
      problem(await send('get', { Cookie: session.cookie }), 'unavailable');
      await holder.query('ALTER TABLE hidden RENAME TO tenant_memberships');
      expect(await rows()).toBe(before + 1);
    } finally {
      holder.release(true);
    }
    expect((await send('get', { Cookie: session.cookie })).status).toBe(200);
    expect((await logout(session)).status).toBe(204);
    for (const secret of [email, password, session.csrf, session.cookie]) {
      expect(logged.join('\n')).not.toContain(secret);
    }
  });

  it('writes no cookie without a view or with no time left', async () => {
    const views = app.get<SessionViewReader>(SESSION_VIEW_READER);
    const read = views.findActive.bind(views);
    const find = vi.spyOn(views, 'findActive');
    const started = state.ms;
    try {
      const { cookie } = await open();
      const before = await rows();
      // `send` also asserts that no problem carries `Set-Cookie`.
      find.mockResolvedValueOnce(null);
      problem(await signIn(), 'unavailable');
      find.mockResolvedValueOnce(null);
      problem(await send('get', { Cookie: cookie }), 'sessionRequired');
      // The committed session has under a second left once its view returns.
      find.mockImplementationOnce(async (userId) => {
        const view = await read(userId);
        state.ms += 30 * 24 * 60 * 60 * 1000 - 999;
        return view;
      });
      problem(await signIn(), 'unavailable');
      expect(await rows()).toBe(before + 2);
    } finally {
      state.ms = started;
      find.mockRestore();
    }
  });

  it('checks exact session expiry after the view read', async () => {
    const views = app.get<SessionViewReader>(SESSION_VIEW_READER);
    const read = views.findActive.bind(views);
    const started = state.ms;
    const { cookie } = await open();
    const expiresAt = started + SESSION_ABSOLUTE_LIFETIME_SECONDS * 1000;
    const find = vi.spyOn(views, 'findActive');
    const readAt = (ms: number) =>
      find.mockImplementationOnce(async (userId) => {
        const view = await read(userId);
        state.ms = ms;
        return view;
      });
    try {
      readAt(expiresAt - 1);
      expect((await send('get', { Cookie: cookie })).status).toBe(200);
      readAt(expiresAt);
      problem(await send('get', { Cookie: cookie }), 'sessionRequired');
      expect(find).toHaveBeenCalledTimes(2);
    } finally {
      state.ms = started;
      find.mockRestore();
    }
  });

  it('leaves public reads alone and answers only documented statuses', async () => {
    const { cookie } = await open();
    const resolve = vi.spyOn(app.get(SessionLifecycle), 'resolve');
    const published = await request(app.getHttpServer())
      .get('/api/v1/public/businesses/synthetic/services')
      .set('Cookie', cookie)
      .expect(200);
    expect(published.headers['cache-control']).toBe('public, max-age=300');
    expect(published.headers['set-cookie']).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();

    const contract = readFileSync(
      repository('docs/design-docs/api-contracts.openapi.yaml'),
      'utf8',
    ).replaceAll('\r\n', '\n');
    const operations = contract
      .slice(
        contract.indexOf('\n  /session:'),
        contract.indexOf('\n  /session/revoke-others:'),
      )
      .split(/\n {4}(?=(?:post|get|delete):\n)/)
      .slice(1);
    const documented = operations.flatMap((operation) =>
      [...operation.matchAll(/\n {8}'(\d{3})':/g)].map(
        ([, status]) => `${operation.split(':')[0]} ${status}`,
      ),
    );
    // Needs the whole file: exact both ways for the session states exercised
    // above. The framework-wide 413 and 415 are not sent to these operations.
    expect([...seen].sort((a, b) => a.localeCompare(b))).toEqual(
      documented.sort((a, b) => a.localeCompare(b)),
    );
  });

  it('has no routes unless a composer configures them', async () => {
    const plain = await start(AppModule);
    await request(plain.getHttpServer()).get('/api/v1/session').expect(404);
  });
});
