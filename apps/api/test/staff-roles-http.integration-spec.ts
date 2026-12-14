import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import {
  problemSchema,
  sessionViewSchema,
  staffRoleSchema,
  STAFF_ACCESS_CONFLICT_REASONS,
  type StaffRole,
} from '@agendoxa/shared';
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

const databaseName = `agendoxa_roles_it_${randomUUID().replaceAll('-', '')}`;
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
const unknownKey = 'secret.unknown.key';
const probeKey = 'staff.admin_only_probe';

interface Person {
  userId: string;
  membershipId: string;
  cookie: string;
  csrf: string;
}
type Json = Record<string, unknown>;
const json = (response: { body: unknown }) => response.body as Json;

describe('role administration over HTTP on PostgreSQL (IAM-04)', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const logged: unknown[] = [];
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let created = false;
  let app: INestApplication<App>;
  let passwordHash: string;
  const role = {
    adminA: '',
    staffA: '',
    catalogA: '',
    adminB: '',
    caja: '',
  };
  let adminA: Person;
  let adminB: Person;
  let catalogA: Person;
  let outsider: Person;

  const q = <T extends object>(text: string, values: unknown[] = []) =>
    observer.pool.query<T>(text, values).then((result) => result.rows);
  const count = async (table: string, where: string, values: unknown[]) =>
    (
      await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`,
        values,
      )
    )[0].n;
  const roleAudit = (tenantId: string) =>
    q<Record<string, unknown>>(
      "SELECT action, actor_kind, actor_membership_id, target_type, target_id, channel FROM audit_events WHERE tenant_id = $1 AND action LIKE 'role.%' ORDER BY occurred_at, action",
      [tenantId],
    );
  const roleRow = async (id: string) =>
    (
      await q<{ name: string; updated_at: Date }>(
        'SELECT name, updated_at FROM roles WHERE id = $1',
        [id],
      )
    )[0];
  const grants = async (roleId: string) =>
    (
      await q<{ key: string }>(
        'SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1 ORDER BY p.key',
        [roleId],
      )
    ).map((row) => row.key);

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
  /** A real user, a real membership of `roleId`, and a real session. */
  const person = async (
    tenantId: string | null,
    roleId: string | null,
  ): Promise<Person> => {
    const email = `${randomUUID()}@example.test`;
    const [user] = await q<{ id: string }>(
      "INSERT INTO users (email, full_name, credential_ref) VALUES ($1, 'Synthetic person', $2) RETURNING id",
      [email, passwordHash],
    );
    let membershipId = '';
    if (tenantId && roleId) {
      [{ id: membershipId }] = await q<{ id: string }>(
        'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3) RETURNING id',
        [tenantId, user.id, roleId],
      );
    }
    return { userId: user.id, membershipId, ...(await login(email)) };
  };

  const send = (
    who: Person | null,
    method: 'get' | 'post' | 'patch' | 'put',
    path: string,
    body?: unknown,
    key?: string,
  ) => {
    let call = request(app.getHttpServer())[method](`/api/v1/tenants${path}`);
    if (who) {
      call = call.set('Cookie', who.cookie);
      if (method !== 'get') {
        call = call.set({ Origin: origin, 'X-CSRF-Token': who.csrf });
      }
    }
    if (key) call = call.set('Idempotency-Key', key);
    return body === undefined ? call : call.send(body as object);
  };
  const A = (suffix: string) => `/${tenantA}${suffix}`;

  /** Holds the tenant guard and an uncommitted change until a writer queues. */
  async function whileGuardHeld(
    change: string,
    values: unknown[],
    start: () => Promise<{ status: number; body: unknown }>,
  ) {
    const holder = await observer.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        'SELECT 1 FROM tenants WHERE id = $1 FOR NO KEY UPDATE',
        [tenantA],
      );
      await holder.query(change, values);
      const pending = start();
      for (let waited = 0; waited < 4_000; waited += 50) {
        const [{ n }] = await q<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%no key update%'",
        );
        if (n > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await holder.query('COMMIT');
      return await pending;
    } finally {
      holder.release();
    }
  }

  beforeAll(async () => {
    for (const level of ['warn', 'error', 'log'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
        logged.push(...args);
      });
    }
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder });
    passwordHash = await hash(password, 12);
    await q(
      "INSERT INTO permissions (key, description, is_delegable) VALUES ($1, 'Probe', false)",
      [probeKey],
    );
    for (const [id, slug] of [
      [tenantA, 'roles-a'],
      [tenantB, 'roles-b'],
    ]) {
      await q(
        "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'America/Argentina/Buenos_Aires', 'ARS')",
        [id, slug],
      );
    }
    // The display names are unrelated to the system keys.
    role.adminA = await newRole(tenantA, 'Owners', 'ADMIN');
    role.staffA = await newRole(tenantA, 'Operadores', 'STAFF');
    role.catalogA = await newRole(tenantA, 'Catalog', null, [
      'schedule.view',
      'catalog.manage',
    ]);
    role.adminB = await newRole(tenantB, 'Owners', 'ADMIN');
    role.caja = await newRole(tenantB, 'Caja', null, ['schedule.view']);

    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    const module = await Test.createTestingModule({
      imports: [AppModule.register(readIdentityRuntimeConfig(runtimeEnv))],
    }).compile();
    app = module.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();

    adminA = await person(tenantA, role.adminA);
    // A second Admin keeps the last-Admin rule out of the race tests.
    await person(tenantA, role.adminA);
    adminB = await person(tenantB, role.adminB);
    catalogA = await person(tenantA, role.catalogA);
    outsider = await person(null, null);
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

  it('lists the catalog and the roles for an Admin only, by system key', async () => {
    const delegableKeys = [
      'availability.manage',
      'bookings.cancel',
      'bookings.correct_outcome',
      'bookings.create',
      'bookings.record_outcome',
      'bookings.reschedule',
      'catalog.manage',
      'customers.manage',
      'customers.restrict',
      'messaging.connections.read',
      'messaging.conversations.handoff',
      'messaging.conversations.read',
      'messaging.conversations.reply',
      'policies.manage',
      'schedule.view',
      'tenant.manage',
    ];
    // Admin-only catalog keys (migration 0028), besides the probe.
    const adminOnlyKeys = [
      'messaging.ai.manage',
      'messaging.connections.manage',
    ];
    const permissions = await send(adminA, 'get', A('/permissions'));
    expect(permissions.status).toBe(200);
    expect(permissions.headers['cache-control']).toBe('no-store');
    // A non-delegable key is not grantable: it is not offered.
    expect(
      (json(permissions).items as { key: string }[]).map((item) => item.key),
    ).toEqual(delegableKeys);

    const roles = await send(adminA, 'get', A('/roles'));
    expect(roles.status).toBe(200);
    expect(roles.headers['cache-control']).toBe('no-store');
    const items = json(roles).items as StaffRole[];
    const byName = (name: string) => items.find((r) => r.name === name)!;
    expect(items).toHaveLength(3);
    // ADMIN holds every catalog key, including the non-delegable one.
    expect(byName('Owners')).toMatchObject({
      systemKey: 'ADMIN',
      isProtected: true,
      permissions: [...delegableKeys, ...adminOnlyKeys, probeKey].sort(),
    });
    expect(byName('Catalog')).toMatchObject({
      systemKey: null,
      isProtected: false,
      permissions: ['catalog.manage', 'schedule.view'],
    });
    expect(JSON.stringify(json(roles))).not.toContain(tenantB);

    // `catalog.manage` is not enough: Admin is not a permission key.
    for (const call of [
      () => send(catalogA, 'get', A('/permissions')),
      () => send(catalogA, 'get', A('/roles')),
      () => send(catalogA, 'post', A('/roles'), { name: 'X' }, randomUUID()),
      () => send(catalogA, 'patch', A(`/roles/${role.caja}`), { name: 'X' }),
      () =>
        send(catalogA, 'put', A(`/roles/${role.catalogA}/permissions`), {
          permissions: [],
        }),
    ]) {
      const denied = await call();
      expect(denied.status).toBe(403);
      expect(problemSchema.parse(denied.body)).toMatchObject({
        code: 'forbidden',
        reason: 'admin_only',
      });
    }
  });

  it('refuses without a session, a membership or the tenant', async () => {
    expect((await send(null, 'get', A('/roles'))).status).toBe(401);
    expect((await send(outsider, 'get', A('/roles'))).status).toBe(404);
    // The other business's Admin is nobody here, and the path never authorizes.
    expect((await send(adminB, 'get', A('/roles'))).status).toBe(404);
    expect(
      (
        await send(adminB, 'patch', A(`/roles/${role.catalogA}`), {
          name: 'Hijack',
        })
      ).status,
    ).toBe(404);
    expect((await roleRow(role.catalogA)).name).toBe('Catalog');
    // Writes still need Origin and CSRF.
    const noCsrf = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${tenantA}/roles`)
      .set({
        Cookie: adminA.cookie,
        Origin: origin,
        'Idempotency-Key': randomUUID(),
      })
      .send({ name: 'No csrf' });
    expect(noCsrf.status).toBe(403);
    expect(await count('roles', 'name = $1', ['No csrf'])).toBe(0);
  });

  it('rejects the prior session CSRF token if the cookie changes after the session read', async () => {
    const prior = await request(app.getHttpServer())
      .get('/api/v1/session')
      .set('Cookie', adminA.cookie);
    expect(prior.status).toBe(200);
    const key = randomUUID();
    const name = 'Stale session role';
    const denied = await send(
      { ...adminB, csrf: sessionViewSchema.parse(prior.body).csrfToken },
      'post',
      `/${tenantB}/roles`,
      { name },
      key,
    );
    expect(denied.status).toBe(403);
    expect(problemSchema.parse(denied.body)).toMatchObject({
      status: 403,
      reason: 'csrf_token_invalid',
    });
    expect(await count('roles', 'name = $1', [name])).toBe(0);
    expect(await count('http_idempotency_records', 'key = $1', [key])).toBe(0);
  });

  it('checks Admin authority before validating mutation inputs', async () => {
    const key = randomUUID();
    for (const call of [
      () => send(catalogA, 'post', A('/roles'), { name: 'Valid' }),
      () => send(catalogA, 'post', A('/roles'), { name: 'Valid' }, 'short'),
      () => send(catalogA, 'post', A('/roles'), {}, key),
      () => send(catalogA, 'patch', A('/roles/not-a-uuid'), { name: 'Valid' }),
      () => send(catalogA, 'patch', A(`/roles/${role.catalogA}`), {}),
      () =>
        send(catalogA, 'put', A('/roles/not-a-uuid/permissions'), {
          permissions: [],
        }),
      () => send(catalogA, 'put', A(`/roles/${role.catalogA}/permissions`), {}),
    ]) {
      const denied = await call();
      expect(problemSchema.parse(denied.body)).toMatchObject({
        status: 403,
        code: 'forbidden',
        reason: 'admin_only',
      });
      expect(json(denied)).not.toHaveProperty('errors');
    }
    expect(await count('http_idempotency_records', 'key = $1', [key])).toBe(0);
  });

  it('creates once per key, audits it, and answers conflicts with stable reasons', async () => {
    const key = randomUUID();
    const first = await send(
      adminA,
      'post',
      A('/roles'),
      { name: ' Caja ' },
      key,
    );
    expect(first.status).toBe(201);
    expect(first.headers['cache-control']).toBe('no-store');
    const createdRole = staffRoleSchema.parse(first.body);
    expect(createdRole).toMatchObject({
      name: 'Caja',
      systemKey: null,
      isProtected: false,
      permissions: [],
    });
    // The same name in another business is a different role.
    expect(await count('roles', 'name = $1', ['Caja'])).toBe(2);

    const replay = await send(
      adminA,
      'post',
      A('/roles'),
      { name: ' Caja ' },
      key,
    );
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);
    expect(
      await count('roles', 'tenant_id = $1 AND name = $2', [tenantA, 'Caja']),
    ).toBe(1);
    expect(await roleAudit(tenantA)).toEqual([
      {
        action: 'role.created',
        actor_kind: 'MEMBER',
        actor_membership_id: adminA.membershipId,
        target_type: 'ROLE',
        target_id: createdRole.id,
        channel: 'CRM',
      },
    ]);

    const reused = await send(
      adminA,
      'post',
      A('/roles'),
      { name: 'Otra' },
      key,
    );
    expect(reused.status).toBe(409);
    expect(json(reused).reason).toBe('idempotency_key_reused');

    for (const name of ['caja', 'CAJA', 'Owners']) {
      const taken = await send(
        adminA,
        'post',
        A('/roles'),
        { name },
        randomUUID(),
      );
      expect(taken.status).toBe(409);
      expect(problemSchema.parse(taken.body)).toMatchObject({
        code: 'conflict',
        reason: STAFF_ACCESS_CONFLICT_REASONS.roleNameTaken,
      });
    }
    // Spanish case folding, as in the CFG-05 mock.
    await send(
      adminA,
      'post',
      A('/roles'),
      { name: 'Recepción' },
      randomUUID(),
    );
    const folded = await send(
      adminA,
      'post',
      A('/roles'),
      { name: 'RECEPCIÓN' },
      randomUUID(),
    );
    expect(json(folded).reason).toBe('role_name_taken');

    for (const body of [
      { name: '   ' },
      { name: 'X', systemKey: 'ADMIN' },
      {},
    ]) {
      expect(
        (await send(adminA, 'post', A('/roles'), body, randomUUID())).status,
      ).toBe(400);
    }
    expect(
      (await send(adminA, 'post', A('/roles'), { name: 'Z' })).status,
    ).toBe(400);
    // Only the two real creations were audited.
    expect(await roleAudit(tenantA)).toHaveLength(2);
  });

  it('renames a custom role, refuses the protected one and audits only real changes', async () => {
    const id = (
      json(
        await send(
          adminA,
          'post',
          A('/roles'),
          { name: 'Turno' },
          randomUUID(),
        ),
      ) as unknown as StaffRole
    ).id;
    const before = (await roleAudit(tenantA)).length;

    const renamed = await send(adminA, 'patch', A(`/roles/${id}`), {
      name: 'Turno noche',
    });
    expect(renamed.status).toBe(200);
    expect(json(renamed)).toMatchObject({
      id,
      name: 'Turno noche',
      isProtected: false,
    });
    expect(await roleAudit(tenantA)).toHaveLength(before + 1);

    const stamp = (await roleRow(id)).updated_at;
    const same = await send(adminA, 'patch', A(`/roles/${id}`), {
      name: ' Turno noche ',
    });
    expect(same.status).toBe(200);
    expect((await roleRow(id)).updated_at).toEqual(stamp);
    expect(await roleAudit(tenantA)).toHaveLength(before + 1);

    // Only the case changes: not a conflict with itself.
    expect(
      (await send(adminA, 'patch', A(`/roles/${id}`), { name: 'TURNO NOCHE' }))
        .status,
    ).toBe(200);
    expect(await roleAudit(tenantA)).toHaveLength(before + 2);

    const taken = await send(adminA, 'patch', A(`/roles/${id}`), {
      name: 'caja',
    });
    expect(taken.status).toBe(409);
    expect(json(taken).reason).toBe('role_name_taken');
    expect((await roleRow(id)).name).toBe('TURNO NOCHE');

    const protectedRole = await send(
      adminA,
      'patch',
      A(`/roles/${role.adminA}`),
      { name: 'Jefes' },
    );
    expect(protectedRole.status).toBe(409);
    expect(json(protectedRole).reason).toBe('protected_role');
    expect((await roleRow(role.adminA)).name).toBe('Owners');

    expect(
      (await send(adminA, 'patch', A(`/roles/${randomUUID()}`), { name: 'Q' }))
        .status,
    ).toBe(404);
    // Another business's role is not visible, even with its real ID.
    expect(
      (await send(adminA, 'patch', A(`/roles/${role.caja}`), { name: 'Q' }))
        .status,
    ).toBe(404);
    expect(
      (await send(adminA, 'patch', A('/roles/not-a-uuid'), { name: 'Q' }))
        .status,
    ).toBe(400);
    expect(
      (await send(adminA, 'patch', A(`/roles/${id}`), { name: '' })).status,
    ).toBe(400);
    expect(await roleAudit(tenantA)).toHaveLength(before + 2);
  });

  it('replays a recorded name conflict even after the name is freed', async () => {
    const name = 'Nombre ocupado';
    const takenRole = await newRole(tenantA, name, null);
    const key = randomUUID();
    const create = (name: string) =>
      send(adminA, 'post', A('/roles'), { name }, key);
    const reason = STAFF_ACCESS_CONFLICT_REASONS.roleNameTaken;

    const taken = await create(name);
    expect(taken.status).toBe(409);
    expect(json(taken)).toMatchObject({ code: 'conflict', reason });
    expect(
      await q(
        'SELECT response_status, response_body FROM http_idempotency_records WHERE key = $1',
        [key],
      ),
    ).toEqual([{ response_status: 409, response_body: { reason } }]);

    expect(
      (await send(adminA, 'patch', A(`/roles/${takenRole}`), { name: 'Libre' }))
        .status,
    ).toBe(200);
    const events = await roleAudit(tenantA);

    const replay = await create(name);
    expect(replay.status).toBe(409);
    expect(json(replay)).toMatchObject({ code: 'conflict', reason });

    const mismatch = await create('Otro intento');
    expect(mismatch.status).toBe(409);
    expect(json(mismatch).reason).toBe('idempotency_key_reused');
    expect(
      await count('roles', 'tenant_id = $1 AND name IN ($2, $3)', [
        tenantA,
        name,
        'Otro intento',
      ]),
    ).toBe(0);
    expect(await roleAudit(tenantA)).toEqual(events);
  });

  it('replaces the permission set of a custom role, safely and idempotently', async () => {
    const id = role.catalogA;
    const put = (permissions: unknown, target = id) =>
      send(adminA, 'put', A(`/roles/${target}/permissions`), { permissions });
    const before = (await roleAudit(tenantA)).length;

    const changed = await put(['bookings.create', 'schedule.view']);
    expect(changed.status).toBe(200);
    expect(staffRoleSchema.parse(changed.body)).toMatchObject({
      permissions: ['bookings.create', 'schedule.view'],
    });
    expect(await grants(id)).toEqual(['bookings.create', 'schedule.view']);
    expect(await roleAudit(tenantA)).toHaveLength(before + 1);
    expect((await roleAudit(tenantA)).at(-1)).toMatchObject({
      action: 'role.permissions_changed',
      target_id: id,
      actor_membership_id: adminA.membershipId,
    });

    // The same set in another order: no write, no event.
    expect((await put(['schedule.view', 'bookings.create'])).status).toBe(200);
    expect(await roleAudit(tenantA)).toHaveLength(before + 1);

    // Unknown, non-delegable and repeated keys: validation, nothing written,
    // and the offending value is never echoed.
    for (const keys of [
      ['schedule.view', unknownKey],
      [probeKey],
      ['schedule.view', 'schedule.view'],
    ]) {
      const bad = await put(keys);
      expect(bad.status).toBe(400);
      expect(JSON.stringify(bad.body)).not.toContain(unknownKey);
      expect(JSON.stringify(bad.body)).not.toContain(probeKey);
    }
    expect(json(await put(['schedule.view', unknownKey])).errors).toEqual([
      {
        path: '/permissions/1',
        message: 'Unknown or non-delegable permission key',
      },
    ]);
    expect(await grants(id)).toEqual(['bookings.create', 'schedule.view']);

    const protectedRole = await put(['schedule.view'], role.adminA);
    expect(protectedRole.status).toBe(409);
    expect(json(protectedRole).reason).toBe('protected_role');
    expect(await grants(role.adminA)).toEqual([]);
    // Another business's role: invisible.
    expect((await put([], role.caja)).status).toBe(404);
    expect(await grants(role.caja)).toEqual(['schedule.view']);

    expect((await put([])).status).toBe(200);
    expect(await grants(id)).toEqual([]);
    expect(await roleAudit(tenantA)).toHaveLength(before + 2);
    await put(['schedule.view', 'catalog.manage']);
  });

  it('rolls the change back with its audit event, for a keyed create and for writes', async () => {
    await q(
      `CREATE FUNCTION fail_role_audit() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN IF NEW.action LIKE 'role.%' THEN RAISE EXCEPTION 'blocked' USING ERRCODE = 'XX000'; END IF; RETURN NEW; END $$`,
    );
    await q(
      'CREATE TRIGGER fail_role_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_role_audit()',
    );
    const key = randomUUID();
    const events = (await roleAudit(tenantA)).length;
    const stamp = await roleRow(role.catalogA);
    try {
      const create = await send(
        adminA,
        'post',
        A('/roles'),
        { name: 'Sin traza' },
        key,
      );
      expect(create.status).toBe(503);
      expect(await count('roles', 'name = $1', ['Sin traza'])).toBe(0);
      expect(await count('http_idempotency_records', 'key = $1', [key])).toBe(
        0,
      );

      expect(
        (
          await send(adminA, 'patch', A(`/roles/${role.catalogA}`), {
            name: 'Sin traza',
          })
        ).status,
      ).toBe(503);
      expect(
        (
          await send(adminA, 'put', A(`/roles/${role.catalogA}/permissions`), {
            permissions: ['bookings.create'],
          })
        ).status,
      ).toBe(503);
      expect(await roleRow(role.catalogA)).toEqual(stamp);
      expect(await grants(role.catalogA)).toEqual([
        'catalog.manage',
        'schedule.view',
      ]);
    } finally {
      await q('DROP TRIGGER fail_role_audit ON audit_events');
    }
    expect(await roleAudit(tenantA)).toHaveLength(events);
    // The same key is not poisoned: the retry has exactly one effect and event.
    const retry = await send(
      adminA,
      'post',
      A('/roles'),
      { name: 'Sin traza' },
      key,
    );
    expect(retry.status).toBe(201);
    expect(await count('roles', 'name = $1', ['Sin traza'])).toBe(1);
    expect(await roleAudit(tenantA)).toHaveLength(events + 1);
  });

  it('gives one effect and one event to concurrent requests with one key', async () => {
    const key = randomUUID();
    const events = (await roleAudit(tenantA)).length;
    const results = await Promise.all(
      [0, 1, 2].map(() =>
        send(adminA, 'post', A('/roles'), { name: 'Concurrente' }, key),
      ),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses).toContain(201);
    for (const result of results) {
      if (result.status === 409) {
        expect(json(result).reason).toBe('idempotency_request_in_progress');
      } else {
        expect(result.status).toBe(201);
      }
    }
    expect(
      await count('roles', 'tenant_id = $1 AND name = $2', [
        tenantA,
        'Concurrente',
      ]),
    ).toBe(1);
    expect(await roleAudit(tenantA)).toHaveLength(events + 1);
  });

  it('refuses a write whose Admin authority was revoked or demoted while it waited', async () => {
    const cases = [
      {
        label: 'membership deactivated',
        change:
          "UPDATE tenant_memberships SET status = 'DEACTIVATED', deactivated_at = now() WHERE id = $1",
        values: (who: Person) => [who.membershipId],
        status: 404,
      },
      {
        label: 'demoted to a custom role',
        change: 'UPDATE tenant_memberships SET role_id = $2 WHERE id = $1',
        values: (who: Person) => [who.membershipId, role.catalogA],
        status: 403,
      },
      {
        // The session read waits on the user row, so this one ends at 401.
        label: 'user disabled',
        change: "UPDATE users SET status = 'DISABLED' WHERE id = $1",
        values: (who: Person) => [who.userId],
        status: 401,
      },
    ];
    const stamp = await roleRow(role.catalogA);
    const events = (await roleAudit(tenantA)).length;
    for (const { label, change, values, status } of cases) {
      // One fresh Admin per write: each one passes the session and the first
      // authority check, then queues on the guard that the change holds.
      const race = async (
        write: (who: Person) => Promise<{ status: number; body: unknown }>,
      ) => {
        const actor = await person(tenantA, role.adminA);
        return whileGuardHeld(change, values(actor), () => write(actor));
      };
      const name = `Carrera ${label}`;
      const key = randomUUID();

      const post = await race((who) =>
        send(who, 'post', A('/roles'), { name }, key),
      );
      expect(post.status, label).toBe(status);
      expect(await count('roles', 'name = $1', [name]), label).toBe(0);
      expect(
        await count('http_idempotency_records', 'key = $1', [key]),
        label,
      ).toBe(0);

      const put = await race((who) =>
        send(who, 'put', A(`/roles/${role.catalogA}/permissions`), {
          permissions: ['bookings.create'],
        }),
      );
      expect(put.status, label).toBe(status);
      const patch = await race((who) =>
        send(who, 'patch', A(`/roles/${role.catalogA}`), { name }),
      );
      expect(patch.status, label).toBe(status);
      if (status === 403) {
        expect(json(patch).reason).toBe('admin_only');
        expect(json(put).reason).toBe('admin_only');
        expect(json(post).reason).toBe('admin_only');
      }
      expect(await roleRow(role.catalogA), label).toEqual(stamp);
      expect(await grants(role.catalogA), label).toEqual([
        'catalog.manage',
        'schedule.view',
      ]);
      expect(await roleAudit(tenantA), label).toHaveLength(events);
    }
    // Nine real logins at bcrypt cost 12.
  }, 120_000);

  it('leaves the ADMIN role and the other business untouched and logs no secret', async () => {
    expect(await grants(role.adminA)).toEqual([]);
    expect((await roleRow(role.adminA)).name).toBe('Owners');
    expect(await grants(role.caja)).toEqual(['schedule.view']);
    expect((await roleRow(role.caja)).name).toBe('Caja');
    expect(await roleAudit(tenantB)).toEqual([]);

    const output = JSON.stringify(logged);
    for (const secret of [
      password,
      adminA.cookie,
      adminA.csrf,
      isolatedUrl.password,
    ]) {
      if (secret) expect(output).not.toContain(secret);
    }
  });
});
