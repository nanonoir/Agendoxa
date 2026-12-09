import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createDatabase,
  resources,
  services,
  type DatabaseConnection,
} from '@agendoxa/database';
import { sessionViewSchema } from '@agendoxa/shared';
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../src/database/database.module.js';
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
import {
  AdminOnlyError,
  PERMISSION_CHECKER,
  PermissionDeniedError,
  type PermissionChecker,
} from '../src/platform/context/tenant-context.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import { httpIdempotencyProvider } from '../src/platform/http/idempotency/index.js';
import { memberContext } from './doubles/tenant-context.double.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}
const databaseName = `agendoxa_authority_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrations = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);

const origin = 'http://crm.example.test';
const password = 'synthetic-password';
type Session = { cookie: string; csrf: string };
type Person = {
  userId: string;
  tenantId: string;
  membershipId: string;
  roleId: string;
  session: Session;
};

describe('tenant authority over the private catalog (IAM-02)', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const logged: unknown[] = [];
  let created = false;
  let app: INestApplication<App>;
  let connection: DatabaseConnection;
  let checker: PermissionChecker;
  const tenant = { a: randomUUID(), b: randomUUID() };
  const roleIds = {} as Record<string, string>;
  const item = {} as Record<string, string>;
  const api = () => request(app.getHttpServer());
  const base = (tenantId: string) => `/api/v1/tenants/${tenantId}`;
  const reads = (s: Session) => ({ Cookie: s.cookie });
  const writes = (s: Session) => ({
    Cookie: s.cookie,
    Origin: origin,
    'X-CSRF-Token': s.csrf,
  });

  async function role(
    tenantId: string,
    name: string,
    systemKey: 'ADMIN' | null,
    permissionKeys: string[] = [],
  ) {
    const {
      rows: [row],
    } = await observer.pool.query<{ id: string }>(
      'INSERT INTO roles (tenant_id, name, system_key, is_protected) VALUES ($1, $2, $3, $4) RETURNING id',
      [tenantId, name, systemKey, systemKey === 'ADMIN'],
    );
    await observer.pool.query(
      'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = ANY($3)',
      [tenantId, row.id, permissionKeys],
    );
    return row.id;
  }

  async function person(tenantId: string, roleId: string): Promise<Person> {
    const userId = randomUUID();
    const email = `${userId}@example.test`;
    await observer.pool.query(
      "INSERT INTO users (id, email, full_name, credential_ref) VALUES ($1, $2, 'Synthetic person', $3)",
      [userId, email, await hash(password, 4)],
    );
    const {
      rows: [membership],
    } = await observer.pool.query<{ id: string }>(
      'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3) RETURNING id',
      [tenantId, userId, roleId],
    );
    const response = await api()
      .post('/api/v1/session')
      .set('Origin', origin)
      .send({ email, password })
      .expect(200);
    const [cookie] = response.headers['set-cookie'] as unknown as string[];
    return {
      userId,
      tenantId,
      roleId,
      membershipId: membership.id,
      session: {
        cookie: cookie.split(';')[0],
        csrf: sessionViewSchema.parse(response.body).csrfToken,
      },
    };
  }

  const patch = (who: Person, tenantId: string, id: string, body: object) =>
    api()
      .patch(`${base(tenantId)}/services/${id}`)
      .set(writes(who.session))
      .send(body);
  const nameOf = async (id: string) =>
    (
      await observer.pool.query<{ name: string }>(
        'SELECT name FROM services WHERE id = $1',
        [id],
      )
    ).rows[0].name;

  beforeAll(async () => {
    for (const level of ['warn', 'error'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
        logged.push(...args);
      });
    }
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder: migrations });
    for (const [id, slug] of [
      [tenant.a, 'authority-a'],
      [tenant.b, 'authority-b'],
    ]) {
      await observer.pool.query(
        "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'UTC', 'ARS')",
        [id, slug],
      );
    }
    // A non-delegable key no consumer uses yet, to exercise BR-IAM-04.
    await observer.pool.query(
      "INSERT INTO permissions (key, description, is_delegable) VALUES ('fixture.admin_only', 'Fixture', false)",
    );
    roleIds.adminA = await role(tenant.a, 'Admin', 'ADMIN');
    roleIds.managerA = await role(tenant.a, 'Manager', null, [
      'schedule.view',
      'catalog.manage',
      'bookings.create',
      'fixture.admin_only',
    ]);
    roleIds.viewerA = await role(tenant.a, 'Viewer', null, ['schedule.view']);
    // The name says Admin; only `system_key` can make a role Admin.
    roleIds.ownerB = await role(tenant.b, 'Owner', 'ADMIN');
    roleIds.impostorB = await role(tenant.b, 'Admin', null);
    for (const [key, tenantId] of [
      ['a', tenant.a],
      ['b', tenant.b],
    ] as const) {
      const [service] = await observer.db
        .insert(services)
        .values({ tenantId, name: `Service ${key}`, duration: 30, price: '10' })
        .returning({ id: services.id });
      const [resource] = await observer.db
        .insert(resources)
        .values({ tenantId, name: `Resource ${key}`, kind: 'PHYSICAL' })
        .returning({ id: resources.id });
      item[`service${key}`] = service.id;
      item[`resource${key}`] = resource.id;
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
    connection = app.get<DatabaseConnection>(DATABASE_CONNECTION);
    checker = app.get<PermissionChecker>(PERMISSION_CHECKER);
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

  it('reads and writes inside the user tenant through a real session, never across tenants', async () => {
    const [ada, bea, vic] = await Promise.all([
      person(tenant.a, roleIds.adminA),
      person(tenant.b, roleIds.ownerB),
      person(tenant.a, roleIds.viewerA),
    ]);
    const listA = await api()
      .get(`${base(tenant.a)}/services`)
      .set(reads(vic.session))
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(listA.body).toEqual({
      items: [expect.objectContaining({ id: item.servicea })],
    });
    const listB = await api()
      .get(`${base(tenant.b)}/services`)
      .set(reads(bea.session))
      .expect(200);
    expect(listB.body).toEqual({
      items: [expect.objectContaining({ id: item.serviceb })],
    });

    await patch(ada, tenant.a, item.servicea, { name: 'Renamed by A' }).expect(
      200,
    );
    expect(await nameOf(item.servicea)).toBe('Renamed by A');

    // Another tenant's path or record is indistinguishable from nothing.
    for (const denied of [
      () =>
        api()
          .get(`${base(tenant.b)}/services`)
          .set(reads(ada.session)),
      () =>
        api()
          .get(`${base(tenant.b)}/services/${item.serviceb}`)
          .set(reads(ada.session)),
      () => patch(ada, tenant.b, item.serviceb, { name: 'Forged path' }),
      () => patch(ada, tenant.a, item.serviceb, { name: 'Forged target' }),
      () =>
        api()
          .put(
            `${base(tenant.a)}/services/${item.servicea}/resources/${item.resourceb}`,
          )
          .set(writes(ada.session)),
    ]) {
      const response = await denied().expect(404);
      expect(response.body).toMatchObject({ code: 'not_found' });
      expect(response.body).not.toHaveProperty('reason');
    }
    expect(await nameOf(item.serviceb)).toBe('Service b');

    // The body never carries authority: unknown fields are refused outright.
    for (const forged of [
      { name: 'x', tenantId: tenant.b },
      { name: 'x', role: 'ADMIN', permissions: ['catalog.manage'] },
    ]) {
      await patch(vic, tenant.a, item.servicea, forged).expect(400);
    }
    await patch(vic, tenant.a, item.servicea, { name: 'Viewer write' }).expect(
      403,
    );
    expect(await nameOf(item.servicea)).toBe('Renamed by A');
  });

  it('answers 401 without a session and checks Origin and CSRF on cookie mutations', async () => {
    const ada = await person(tenant.a, roleIds.adminA);
    const url = `${base(tenant.a)}/services/${item.servicea}`;
    const unauthenticated = await api().get(`${base(tenant.a)}/services`);
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body).toMatchObject({
      code: 'unauthorized',
      reason: 'session_required',
    });
    await api()
      .get(`${base(tenant.a)}/services`)
      .set('Cookie', 'agendoxa_session=not-a-session')
      .expect(401);
    const csrf = await api()
      .patch(url)
      .set({ Cookie: ada.session.cookie, Origin: origin })
      .send({ name: 'No CSRF' })
      .expect(403);
    expect(csrf.body).toMatchObject({ reason: 'csrf_token_invalid' });
    const wrongOrigin = await api()
      .patch(url)
      .set({ ...writes(ada.session), Origin: 'http://evil.example.test' })
      .send({ name: 'Wrong origin' })
      .expect(403);
    expect(wrongOrigin.body).toMatchObject({ reason: 'origin_not_allowed' });
    await api()
      .put(`${url}/resources/${item.resourcea}`)
      .set({ Cookie: ada.session.cookie })
      .expect(403);
    expect(await nameOf(item.servicea)).not.toMatch(/CSRF|origin/i);
    // A plain read needs neither header.
    await api().get(url).set(reads(ada.session)).expect(200);
  });

  it('applies a change of authority on the next request', async () => {
    const cy = await person(tenant.a, roleIds.managerA);
    const url = `${base(tenant.a)}/services/${item.servicea}`;
    await patch(cy, tenant.a, item.servicea, { name: 'Cy 1' }).expect(200);

    await observer.pool.query(
      "DELETE FROM role_permissions WHERE role_id = $1 AND permission_id = (SELECT id FROM permissions WHERE key = 'catalog.manage')",
      [cy.roleId],
    );
    const denied = await patch(cy, tenant.a, item.servicea, {
      name: 'Cy 2',
    }).expect(403);
    expect(denied.body).toMatchObject({ reason: 'missing_permission' });
    await api().get(url).set(reads(cy.session)).expect(200);
    await observer.pool.query(
      "INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = 'catalog.manage'",
      [tenant.a, cy.roleId],
    );
    await patch(cy, tenant.a, item.servicea, { name: 'Cy 3' }).expect(200);

    // Role, membership and user each end access without touching the session.
    const changes = [
      {
        id: cy.roleId,
        change: 'UPDATE roles SET is_active = false WHERE id = $1',
        restore: 'UPDATE roles SET is_active = true WHERE id = $1',
        status: 404,
      },
      {
        id: cy.membershipId,
        change:
          "UPDATE tenant_memberships SET status = 'DEACTIVATED', deactivated_at = now() WHERE id = $1",
        restore:
          "UPDATE tenant_memberships SET status = 'ACTIVE', deactivated_at = NULL WHERE id = $1",
        status: 404,
      },
      {
        id: cy.userId,
        change: "UPDATE users SET status = 'DISABLED' WHERE id = $1",
        restore: "UPDATE users SET status = 'ACTIVE' WHERE id = $1",
        status: 401,
      },
    ];
    for (const { id, change, restore, status } of changes) {
      await observer.pool.query(change, [id]);
      await api().get(url).set(reads(cy.session)).expect(status);
      await patch(cy, tenant.a, item.servicea, { name: 'Revoked' }).expect(
        status,
      );
      await observer.pool.query(restore, [id]);
      await api().get(url).set(reads(cy.session)).expect(200);
    }
    expect(await nameOf(item.servicea)).toBe('Cy 3');
  });

  it('rechecks authority under the tenant guard and loses the race with a revocation', async () => {
    const cases = [
      {
        revoke: (who: Person) =>
          observer.pool.query(
            "UPDATE tenant_memberships SET status = 'DEACTIVATED', deactivated_at = now() WHERE id = $1",
            [who.membershipId],
          ),
        status: 404,
      },
      {
        revoke: (who: Person) =>
          observer.pool.query(
            "DELETE FROM role_permissions WHERE role_id = $1 AND permission_id = (SELECT id FROM permissions WHERE key = 'catalog.manage')",
            [who.roleId],
          ),
        status: 403,
      },
    ];
    for (const { revoke, status } of cases) {
      const roleId = await role(tenant.a, `Race ${randomUUID()}`, null, [
        'schedule.view',
        'catalog.manage',
      ]);
      const racer = await person(tenant.a, roleId);
      const holder = await connection.pool.connect();
      let pending: Promise<unknown> | undefined;
      try {
        await holder.query('BEGIN');
        const {
          rows: [{ pid }],
        } = await holder.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        );
        await holder.query(
          'SELECT id FROM tenants WHERE id = $1 FOR NO KEY UPDATE',
          [tenant.a],
        );
        // It passed the first check and now waits for the guard.
        const response = patch(racer, tenant.a, item.servicea, {
          name: 'Raced',
        })
          .timeout({ deadline: 8_000 })
          .then((value) => value);
        pending = response.catch(() => undefined);
        await expect
          .poll(
            async () =>
              (
                await observer.pool.query<{ waiting: boolean }>(
                  "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND $1::int = ANY(pg_blocking_pids(pid))) AS waiting",
                  [pid],
                )
              ).rows[0].waiting,
            { interval: 20, timeout: 3_000 },
          )
          .toBe(true);
        await revoke(racer);
        await holder.query('COMMIT');
        expect((await response).status).toBe(status);
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        holder.release();
        await pending;
      }
      expect(await nameOf(item.servicea)).not.toBe('Raced');
    }
  }, 30_000);

  it('answers 409 when the permission recheck times out under the tenant guard', async () => {
    const ada = await person(tenant.a, roleIds.adminA);
    const before = await nameOf(item.servicea);
    const holder = await observer.pool.connect();
    const requireInScope = checker.requireInScope.bind(checker);
    const spy = vi
      .spyOn(checker, 'requireInScope')
      .mockImplementationOnce(async (...args) => {
        // Block the authority SELECT only after the first check and guard.
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE permissions IN ACCESS EXCLUSIVE MODE');
        return requireInScope(...args);
      });
    try {
      const response = await patch(ada, tenant.a, item.servicea, {
        name: 'Timed out',
      }).expect(409);
      expect(response.body).toMatchObject({
        code: 'conflict',
        reason: 'resource_busy',
      });
      expect(await nameOf(item.servicea)).toBe(before);
    } finally {
      spy.mockRestore();
      await holder.query('ROLLBACK').finally(() => holder.release());
    }
  }, 10_000);

  it('derives Admin from system_key and keeps non-delegable keys Admin-only', async () => {
    const [ada, owner, impostor, cy] = await Promise.all([
      person(tenant.a, roleIds.adminA),
      person(tenant.b, roleIds.ownerB),
      person(tenant.b, roleIds.impostorB),
      person(tenant.a, roleIds.managerA),
    ]);
    // A renamed Admin keeps every catalog key; a role named Admin has none.
    await api()
      .get(`${base(tenant.b)}/services`)
      .set(reads(owner.session))
      .expect(200);
    const named = await api()
      .get(`${base(tenant.b)}/services`)
      .set(reads(impostor.session))
      .expect(403);
    expect(named.body).toMatchObject({ reason: 'missing_permission' });

    const context = (who: Person) =>
      memberContext({
        tenantId: who.tenantId,
        userId: who.userId,
        membershipId: who.membershipId,
      });
    await expect(
      checker.require(context(ada), 'fixture.admin_only'),
    ).resolves.toBeUndefined();
    // Even a stray grant to a custom role cannot delegate it.
    await expect(
      checker.require(context(cy), 'fixture.admin_only'),
    ).rejects.toBeInstanceOf(AdminOnlyError);
    await expect(
      checker.require(context(cy), 'catalog.manage'),
    ).resolves.toBeUndefined();
    await expect(
      checker.require(context(cy), 'bookings.create'),
    ).resolves.toBeUndefined();
    // Outside the catalog nobody holds a key, Admin included.
    for (const who of [ada, cy]) {
      const denied = await checker
        .require(context(who), 'unknown.key')
        .catch((error: unknown) => error);
      expect(denied).toBeInstanceOf(PermissionDeniedError);
      expect(denied).not.toBeInstanceOf(AdminOnlyError);
    }
    // A context for another user's membership does not borrow its authority.
    await expect(
      checker.require(
        memberContext({
          tenantId: ada.tenantId,
          userId: cy.userId,
          membershipId: ada.membershipId,
        }),
        'schedule.view',
      ),
    ).rejects.toThrow('The membership is not active');
  });

  it('answers 503, not 401 or 404, when authority cannot be read, without leaking the session', async () => {
    const ada = await person(tenant.a, roleIds.adminA);
    const real = connection.db.select.bind(connection.db);
    let calls = 0;
    // Reads 1 and 2 confirm the session; the third is the membership.
    const spy = vi.spyOn(connection.db, 'select').mockImplementation(((
      ...args: Parameters<typeof real>
    ) => {
      if (++calls === 3) {
        throw Object.assign(new Error('terminating connection'), {
          severity: 'FATAL',
          code: '57P01',
        });
      }
      return real(...args);
    }) as typeof real);
    try {
      const response = await api()
        .get(`${base(tenant.a)}/services`)
        .set(reads(ada.session))
        .expect(503);
      expect(response.body).toMatchObject({ code: 'external_dependency' });
      expect(response.body).not.toHaveProperty('reason');
    } finally {
      spy.mockRestore();
    }
    const text = JSON.stringify(logged);
    expect(text).toContain('findActiveMembership');
    expect(text).not.toContain(ada.session.csrf);
    expect(text).not.toContain(ada.session.cookie.split('=')[1]);
    await api()
      .get(`${base(tenant.a)}/services`)
      .set(reads(ada.session))
      .expect(200);
  });
});
