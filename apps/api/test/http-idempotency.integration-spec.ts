import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase, services } from '@agendoxa/database';
import { sessionViewSchema } from '@agendoxa/shared';
import {
  type INestApplication,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DatabaseModule } from '../src/database/database.module.js';
import {
  CATALOG_REQUEST_CONTEXT,
  CatalogAdminController,
} from '../src/modules/catalog/adapters/in/http/catalog-admin.controller.js';
import { catalogAdminServiceProvider } from '../src/modules/catalog/catalog.module.js';
import {
  IdentityModule,
  TENANT_REQUEST_CONTEXT,
} from '../src/modules/identity/index.js';
import { TenantsModule } from '../src/modules/tenants/index.js';
import { verifiedTenantContext } from '../src/platform/context/tenant-context.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import {
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
  httpIdempotencyProvider,
} from '../src/platform/http/idempotency/index.js';
import { transactionOf } from '../src/platform/transactions/drizzle-transaction-runner.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}
const databaseName = `agendoxa_idem_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrations = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);

const origin = 'http://crm.example.test';
const password = 'synthetic-password';
const catalogPermissions = ['schedule.view', 'catalog.manage'];
type Collection = 'services' | 'resources';
type Person = {
  userId: string;
  tenantId: string;
  roleId: string;
  cookie: string;
  csrf: string;
};

const bodies = {
  services: (name: string) => ({
    name,
    durationMinutes: 30,
    price: '10.00',
  }),
  resources: (name: string) => ({ name, kind: 'PHYSICAL' }),
};
const newKey = () => randomUUID();

describe('HTTP idempotency over the private catalog (PLT-01)', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const logged: unknown[] = [];
  let created = false;
  let app: INestApplication<App>;
  const tenant = { a: randomUUID(), b: randomUUID() };
  const api = () => request(app.getHttpServer());

  async function person(
    tenantId: string,
    permissionKeys = catalogPermissions,
  ): Promise<Person> {
    const {
      rows: [role],
    } = await observer.pool.query<{ id: string }>(
      'INSERT INTO roles (tenant_id, name) VALUES ($1, $2) RETURNING id',
      [tenantId, randomUUID()],
    );
    await observer.pool.query(
      'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = ANY($3)',
      [tenantId, role.id, permissionKeys],
    );
    const userId = randomUUID();
    const email = `${userId}@example.test`;
    await observer.pool.query(
      "INSERT INTO users (id, email, full_name, credential_ref) VALUES ($1, $2, 'Synthetic person', $3)",
      [userId, email, await hash(password, 4)],
    );
    await observer.pool.query(
      'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3)',
      [tenantId, userId, role.id],
    );
    const login = await api()
      .post('/api/v1/session')
      .set('Origin', origin)
      .send({ email, password })
      .expect(200);
    const [cookie] = login.headers['set-cookie'] as unknown as string[];
    return {
      userId,
      tenantId,
      roleId: role.id,
      cookie: cookie.split(';')[0],
      csrf: sessionViewSchema.parse(login.body).csrfToken,
    };
  }

  const send = (
    who: Person,
    collection: Collection,
    key: string | undefined,
    body: object,
    tenantId = who.tenantId,
  ) => {
    const call = api()
      .post(`/api/v1/tenants/${tenantId}/${collection}`)
      .set({ Cookie: who.cookie, Origin: origin, 'X-CSRF-Token': who.csrf });
    return (key ? call.set('Idempotency-Key', key) : call).send(body);
  };
  const count = async (table: Collection, tenantId: string) =>
    (
      await observer.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`,
        [tenantId],
      )
    ).rows[0].n;
  const records = async (key: string) =>
    (
      await observer.pool.query<Record<string, unknown>>(
        'SELECT * FROM http_idempotency_records WHERE key = $1',
        [key],
      )
    ).rows;

  /** Holds the tenant guard from another connection, as a slow writer would. */
  async function holdGuard(tenantId: string) {
    const holder = await observer.pool.connect();
    await holder.query('BEGIN');
    const {
      rows: [{ pid }],
    } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await holder.query(
      'SELECT id FROM tenants WHERE id = $1 FOR NO KEY UPDATE',
      [tenantId],
    );
    return {
      blocked: () =>
        expect
          .poll(
            async () =>
              (
                await observer.pool.query<{ n: number }>(
                  "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND $1::int = ANY(pg_blocking_pids(pid))",
                  [pid],
                )
              ).rows[0].n,
            { interval: 20, timeout: 3_000 },
          )
          .toBe(1),
      release: async () => {
        try {
          await holder.query('ROLLBACK');
        } finally {
          holder.release();
        }
      },
    };
  }

  beforeAll(async () => {
    for (const level of ['warn', 'error'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
        logged.push(...args);
      });
    }
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder: migrations });
    for (const id of [tenant.a, tenant.b]) {
      await observer.pool.query(
        "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'UTC', 'ARS')",
        [id, `idem-${id}`],
      );
    }
    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    const module = await Test.createTestingModule({
      imports: [
        AppModule,
        DatabaseModule,
        TenantsModule,
        IdentityModule.register({
          canonicalEmail: (value) => value.toLowerCase(),
          bcrypt: { concurrency: 1, queueSize: 8, waitMs: 2_000 },
          bcryptCost: 4,
          admission: { maxKeys: 64, maxInflight: 8, maxWaitMs: 2_000 },
          http: { publicOrigin: origin, cookieProfile: 'http' },
        }),
      ],
      controllers: [CatalogAdminController],
      providers: [
        catalogAdminServiceProvider,
        httpIdempotencyProvider,
        {
          provide: CATALOG_REQUEST_CONTEXT,
          useExisting: TENANT_REQUEST_CONTEXT,
        },
      ],
    }).compile();
    app = module.createNestApplication();
    configureHttp(app);
    await app.init();
  }, 60_000);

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

  it.each(['services', 'resources'] as const)(
    'replays a lost %s reply once, without a second effect or any secret in storage',
    async (collection) => {
      const ada = await person(tenant.a);
      const key = newKey();
      const body = bodies[collection](`Replay ${collection}`);
      const before = await count(collection, tenant.a);
      const first = await send(ada, collection, key, body).expect(201);
      // The client never saw the first reply: it retries the same operation.
      const retry = await send(ada, collection, key, body).expect(201);
      expect(retry.body).toEqual(first.body);
      expect(retry.headers).not.toHaveProperty('set-cookie');
      expect(await count(collection, tenant.a)).toBe(before + 1);

      const [record] = await records(key);
      expect(record).toMatchObject({
        tenant_id: tenant.a,
        user_id: ada.userId,
        operation: `catalog.${collection}.create`,
        response_status: 201,
        response_body: first.body,
      });
      expect(record.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      const retention = await observer.pool.query<{ ok: boolean }>(
        "SELECT expires_at BETWEEN now() + interval '23 hours 59 minutes' AND now() + interval '24 hours' AS ok FROM http_idempotency_records WHERE key = $1",
        [key],
      );
      expect(retention.rows[0].ok).toBe(true);
      const stored = JSON.stringify(record);
      for (const secret of [ada.cookie.split('=')[1], ada.csrf, password]) {
        expect(stored).not.toContain(secret);
      }
      // The only copy of the payload is the result the client was given.
      const rest = Object.entries(record).filter(
        ([column]) => column !== 'response_body',
      );
      expect(JSON.stringify(rest)).not.toContain(body.name);
      expect(JSON.stringify(logged)).not.toContain(body.name);
    },
  );

  it('creates exactly one row for the same key and rejects a different payload', async () => {
    const ada = await person(tenant.a);
    const before = await count('services', tenant.a);
    const key = newKey();
    await send(ada, 'services', key, bodies.services('One')).expect(201);
    await send(ada, 'services', key, bodies.services('One')).expect(201);
    expect(await count('services', tenant.a)).toBe(before + 1);

    const reused = await send(
      ada,
      'services',
      key,
      bodies.services('Two'),
    ).expect(409);
    expect(reused.body).toMatchObject({
      code: 'conflict',
      reason: 'idempotency_key_reused',
    });
    expect(await count('services', tenant.a)).toBe(before + 1);
  });

  it('scopes a key to the user, the operation and the tenant', async () => {
    const [ada, bob, cy] = await Promise.all([
      person(tenant.a),
      person(tenant.a),
      person(tenant.b),
    ]);
    const key = newKey();
    const body = bodies.services('Shared key');
    const mine = await send(ada, 'services', key, body).expect(201);
    // Another user, another operation and another tenant never see ada's record.
    const theirs = await send(bob, 'services', key, body).expect(201);
    const other = await send(
      ada,
      'resources',
      key,
      bodies.resources('R'),
    ).expect(201);
    const foreign = await send(cy, 'services', key, body).expect(201);
    expect(new Set([mine.body.id, theirs.body.id, foreign.body.id]).size).toBe(
      3,
    );
    expect(other.body.kind).toBe('PHYSICAL');
    expect(await records(key)).toHaveLength(4);
    // A path tenant that is not the user's gets the usual 404, never a replay.
    await send(ada, 'services', key, body, tenant.b).expect(404);
  });

  it('refuses a concurrent attempt without waiting while the first one is in flight', async () => {
    const ada = await person(tenant.a);
    const key = newKey();
    const body = bodies.services('In flight');
    const guard = await holdGuard(tenant.a);
    try {
      const first = send(ada, 'services', key, body).then(
        (response) => response,
      );
      await guard.blocked();
      const started = Date.now();
      const second = await send(ada, 'services', key, body).expect(409);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(second.body).toMatchObject({
        reason: 'idempotency_request_in_progress',
      });
      await guard.release();
      const done = await first;
      expect(done.status).toBe(201);
      const replay = await send(ada, 'services', key, body).expect(201);
      expect(replay.body).toEqual(done.body);
    } finally {
      await guard.release().catch(() => undefined);
    }
  });

  it('records a final 4xx, replays it and keeps the key bound to the rejected payload', async () => {
    const ada = await person(tenant.a);
    const before = await count('services', tenant.a);
    const key = newKey();
    const invalid = { ...bodies.services('Invalid'), price: 10 };
    const first = await send(ada, 'services', key, invalid).expect(400);
    const replay = await send(ada, 'services', key, invalid).expect(400);
    expect(first.body).toMatchObject({
      code: 'validation',
      errors: [{ path: '/price' }],
    });
    expect(replay.body.errors).toEqual(first.body.errors);
    expect(replay.body.requestId).not.toBe(first.body.requestId);
    expect((await records(key))[0]).toMatchObject({ response_status: 400 });
    await send(ada, 'services', key, bodies.services('Fixed')).expect(409);
    expect(await count('services', tenant.a)).toBe(before);
  });

  it('undoes partial effects of a business 4xx and keeps 5xx retryable', async () => {
    const ada = await person(tenant.a);
    const idempotency = app.get<HttpIdempotency>(HTTP_IDEMPOTENCY);
    const context = verifiedTenantContext({
      tenantId: tenant.a,
      actor: { kind: 'member', userId: ada.userId, membershipId: randomUUID() },
    });
    const name = `Partial ${randomUUID()}`;
    const named = async () =>
      (
        await observer.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM services WHERE name = $1',
          [name],
        )
      ).rows[0].n;
    const command = (key: string, run: () => Promise<void>) => ({
      context,
      operation: 'test.partial',
      request: { key, target: 'POST /test' },
      payload: { name },
      authorize: () => Promise.resolve(),
      authorizeInScope: () => Promise.resolve(),
      run: async (scope: Parameters<typeof transactionOf>[0]) => {
        await transactionOf(scope)
          .insert(services)
          .values({ tenantId: tenant.a, name, duration: 30, price: '1.00' });
        await run();
        return { status: 201, body: { ok: true } };
      },
    });

    const rejected = newKey();
    const refuse = () => Promise.reject(new UnprocessableEntityException());
    await expect(
      idempotency.execute(command(rejected, refuse)),
    ).rejects.toMatchObject({
      status: 422,
    });
    expect(await named()).toBe(0);
    const run = vi.fn(() => Promise.resolve());
    await expect(
      idempotency.execute(command(rejected, run)),
    ).rejects.toMatchObject({
      status: 422,
    });
    expect(run).not.toHaveBeenCalled();

    const broken = newKey();
    await expect(
      idempotency.execute(
        command(broken, () => Promise.reject(new Error('bug'))),
      ),
    ).rejects.toThrow('bug');
    expect(await named()).toBe(0);
    expect(await records(broken)).toEqual([]);
    await expect(
      idempotency.execute(command(broken, run)),
    ).resolves.toMatchObject({
      status: 201,
    });
    expect(await named()).toBe(1);
  });

  it('does not memoize resource_busy: the same key succeeds after the lock is gone', async () => {
    const ada = await person(tenant.a);
    const key = newKey();
    const body = bodies.services('Busy then free');
    const guard = await holdGuard(tenant.a);
    try {
      const busy = await send(ada, 'services', key, body).expect(409);
      expect(busy.body).toMatchObject({ reason: 'resource_busy' });
    } finally {
      await guard.release();
    }
    expect(await records(key)).toEqual([]);
    await send(ada, 'services', key, body).expect(201);
  }, 15_000);

  it('authorizes every replay with the current session, membership and permission', async () => {
    const [noCookie, revoked, removed, stripped] = await Promise.all([
      person(tenant.a),
      person(tenant.a),
      person(tenant.a),
      person(tenant.a),
    ]);
    const attempts = [noCookie, revoked, removed, stripped].map(
      (who) => [who, newKey(), bodies.services(`Auth ${who.userId}`)] as const,
    );
    for (const [who, key, body] of attempts) {
      await send(who, 'services', key, body).expect(201);
    }
    const [, k1, b1] = attempts[0];
    const [, k2, b2] = attempts[1];
    const [, k3, b3] = attempts[2];
    const [, k4, b4] = attempts[3];

    await api()
      .post(`/api/v1/tenants/${tenant.a}/services`)
      .set('Origin', origin)
      .set('Idempotency-Key', k1)
      .send(b1)
      .expect(401);
    await api()
      .post(`/api/v1/tenants/${tenant.a}/services`)
      .set({ Cookie: noCookie.cookie, Origin: origin })
      .set('Idempotency-Key', k1)
      .send(b1)
      .expect(403);

    await observer.pool.query(
      'UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1',
      [revoked.userId],
    );
    await send(revoked, 'services', k2, b2).expect(401);

    await observer.pool.query(
      "UPDATE tenant_memberships SET status = 'DEACTIVATED', deactivated_at = now() WHERE user_id = $1",
      [removed.userId],
    );
    await send(removed, 'services', k3, b3).expect(404);

    await observer.pool.query(
      'DELETE FROM role_permissions WHERE role_id = $1',
      [stripped.roleId],
    );
    const denied = await send(stripped, 'services', k4, b4).expect(403);
    expect(denied.body).toMatchObject({ reason: 'missing_permission' });
    expect(denied.body).not.toHaveProperty('id');
  });

  it('starts over once the 24 hour record has expired', async () => {
    const ada = await person(tenant.a);
    const key = newKey();
    const first = await send(
      ada,
      'services',
      key,
      bodies.services('Old'),
    ).expect(201);
    await observer.pool.query(
      "UPDATE http_idempotency_records SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' WHERE key = $1",
      [key],
    );
    const second = await send(
      ada,
      'services',
      key,
      bodies.services('New'),
    ).expect(201);
    expect(second.body.id).not.toBe(first.body.id);
    const [record] = await records(key);
    expect(record.response_body).toEqual(second.body);
  });

  it('validates the key before anything else and never stores a rejected key', async () => {
    const ada = await person(tenant.a);
    const body = bodies.services('Keyless');
    for (const key of [undefined, 'short', `${newKey()}!`, 'a'.repeat(129)]) {
      const response = await send(ada, 'services', key, body).expect(400);
      expect(response.body).toMatchObject({
        code: 'validation',
        errors: [{ path: '/Idempotency-Key' }],
      });
    }
    await api()
      .post(`/api/v1/tenants/${tenant.a}/services`)
      .set('Origin', origin)
      .send(body)
      .expect(401);
  });
});
