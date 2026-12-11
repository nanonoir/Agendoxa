import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import {
  problemSchema,
  staffMembershipListSchema,
  staffMembershipSchema,
  STAFF_ACCESS_CONFLICT_REASONS,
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

const databaseName = `agendoxa_members_it_${randomUUID().replaceAll('-', '')}`;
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
  userId: string;
  membershipId: string;
  cookie: string;
  csrf: string;
}
type Json = Record<string, unknown>;
const json = (response: { body: unknown }) => response.body as Json;

describe('membership administration over HTTP on PostgreSQL (IAM-04)', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const logged: unknown[] = [];
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantC = randomUUID();
  let created = false;
  let app: INestApplication<App>;
  let passwordHash: string;
  const role = {
    adminA: '',
    staffA: '',
    catalogA: '',
    adminB: '',
    staffB: '',
    adminC: '',
    staffC: '',
  };
  let adminA: Person;
  let catalogA: Person;
  let adminB: Person;
  let outsider: Person;

  const q = <T extends object>(text: string, values: unknown[] = []) =>
    observer.pool.query<T>(text, values).then((result) => result.rows);
  const membershipAudit = (tenantId: string) =>
    q<Record<string, unknown>>(
      "SELECT action, actor_kind, actor_membership_id, target_type, target_id, channel FROM audit_events WHERE tenant_id = $1 AND action LIKE 'membership.%' ORDER BY occurred_at, action",
      [tenantId],
    );
  const row = async (id: string) =>
    (
      await q<{ role_id: string; status: string; updated_at: Date }>(
        'SELECT role_id, status, updated_at FROM tenant_memberships WHERE id = $1',
        [id],
      )
    )[0];

  const newRole = async (
    tenantId: string,
    name: string,
    systemKey: string | null,
    keys: string[] = [],
  ) => {
    const [created] = await q<{ id: string }>(
      'INSERT INTO roles (tenant_id, name, system_key, is_protected) VALUES ($1, $2, $3, $4) RETURNING id',
      [tenantId, name, systemKey, systemKey === 'ADMIN'],
    );
    for (const key of keys) {
      await q(
        'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE key = $3',
        [tenantId, created.id, key],
      );
    }
    return created.id;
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
  /** A user and a membership with no session: a target, not an actor. */
  const member = async (tenantId: string, roleId: string, name: string) => {
    const [user] = await q<{ id: string }>(
      'INSERT INTO users (email, full_name, credential_ref) VALUES ($1, $2, $3) RETURNING id',
      [`${randomUUID()}@example.test`, name, passwordHash],
    );
    const [membership] = await q<{ id: string }>(
      'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3) RETURNING id',
      [tenantId, user.id, roleId],
    );
    return { userId: user.id, membershipId: membership.id };
  };
  /** A real user, membership and session. */
  const person = async (
    tenantId: string | null,
    roleId: string | null,
    name = 'Synthetic person',
  ): Promise<Person> => {
    if (tenantId && roleId) {
      const { userId, membershipId } = await member(tenantId, roleId, name);
      const [{ email }] = await q<{ email: string }>(
        'SELECT email FROM users WHERE id = $1',
        [userId],
      );
      return { userId, membershipId, ...(await login(email)) };
    }
    const email = `${randomUUID()}@example.test`;
    const [user] = await q<{ id: string }>(
      'INSERT INTO users (email, full_name, credential_ref) VALUES ($1, $2, $3) RETURNING id',
      [email, name, passwordHash],
    );
    return { userId: user.id, membershipId: '', ...(await login(email)) };
  };

  const send = (
    who: Person | null,
    method: 'get' | 'patch',
    tenantId: string,
    suffix: string,
    body?: unknown,
    csrf = true,
  ) => {
    let call = request(app.getHttpServer())[method](
      `/api/v1/tenants/${tenantId}/memberships${suffix}`,
    );
    if (who) {
      call = call.set('Cookie', who.cookie);
      if (method !== 'get') {
        call = call.set('Origin', origin);
        if (csrf) call = call.set('X-CSRF-Token', who.csrf);
      }
    }
    return body === undefined ? call : call.send(body as object);
  };
  const patch = (
    who: Person | null,
    id: string,
    body: unknown,
    tenant = tenantA,
  ) => send(who, 'patch', tenant, `/${id}`, body);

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
    for (const [id, slug] of [
      [tenantA, 'members-a'],
      [tenantB, 'members-b'],
      [tenantC, 'members-c'],
    ]) {
      await q(
        "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, $2, $2, 'America/Argentina/Buenos_Aires', 'ARS')",
        [id, slug],
      );
    }
    // Display names are unrelated to the system keys.
    role.adminA = await newRole(tenantA, 'Owners', 'ADMIN');
    role.staffA = await newRole(tenantA, 'Operadores', 'STAFF');
    role.catalogA = await newRole(tenantA, 'Catalog', null, ['catalog.manage']);
    role.adminB = await newRole(tenantB, 'Owners', 'ADMIN');
    role.staffB = await newRole(tenantB, 'Operadores', 'STAFF');
    role.adminC = await newRole(tenantC, 'Owners', 'ADMIN');
    role.staffC = await newRole(tenantC, 'Operadores', 'STAFF');

    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    const module = await Test.createTestingModule({
      imports: [AppModule.register(readIdentityRuntimeConfig(runtimeEnv))],
    }).compile();
    app = module.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();

    adminA = await person(tenantA, role.adminA, 'Ada Admin');
    // A second Admin keeps the last-Admin rule out of the other tests.
    await member(tenantA, role.adminA, 'Beto Admin');
    catalogA = await person(tenantA, role.catalogA, 'Carla Catalog');
    adminB = await person(tenantB, role.adminB, 'Bruno Other');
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

  it('lists this business only, to an Admin only, without email or other tenants', async () => {
    const listed = await send(adminA, 'get', tenantA, '');
    expect(listed.status).toBe(200);
    expect(listed.headers['cache-control']).toBe('no-store');
    const { items } = staffMembershipListSchema.parse(listed.body);
    expect(items.map((item) => item.displayName)).toEqual([
      'Ada Admin',
      'Beto Admin',
      'Carla Catalog',
    ]);
    expect(items.find((i) => i.id === adminA.membershipId)).toEqual({
      id: adminA.membershipId,
      displayName: 'Ada Admin',
      roleId: role.adminA,
      status: 'ACTIVE',
    });
    const text = JSON.stringify(listed.body);
    expect(text).not.toContain(tenantB);
    expect(text).not.toContain('@example.test');
    expect(text).not.toContain('Bruno Other');

    // A deactivated membership is listed too.
    const gone = await member(tenantA, role.staffA, 'Zoe Baja');
    await q(
      "UPDATE tenant_memberships SET status = 'DEACTIVATED', deactivated_at = now() WHERE id = $1",
      [gone.membershipId],
    );
    const again = staffMembershipListSchema.parse(
      json(await send(adminA, 'get', tenantA, '')),
    );
    expect(again.items.find((i) => i.id === gone.membershipId)?.status).toBe(
      'DEACTIVATED',
    );

    const denied = await send(catalogA, 'get', tenantA, '');
    expect(denied.status).toBe(403);
    expect(problemSchema.parse(denied.body)).toMatchObject({
      code: 'forbidden',
      reason: 'admin_only',
    });
    expect((await send(null, 'get', tenantA, '')).status).toBe(401);
    expect((await send(outsider, 'get', tenantA, '')).status).toBe(404);
    // The other business's Admin is nobody here: the path never authorizes.
    expect((await send(adminB, 'get', tenantA, '')).status).toBe(404);
  });

  it('checks session, CSRF and Admin authority before validating the input', async () => {
    const target = await member(tenantA, role.staffA, 'Objetivo uno');
    // Origin is judged before the session; with it, no cookie is a `401`.
    const anonymous = await request(app.getHttpServer())
      .patch(`/api/v1/tenants/${tenantA}/memberships/${target.membershipId}`)
      .set('Origin', origin)
      .send({ status: 'DEACTIVATED' });
    expect(anonymous.status).toBe(401);
    expect((await patch(null, target.membershipId, {})).status).toBe(403);
    const noCsrf = await send(
      adminA,
      'patch',
      tenantA,
      `/${target.membershipId}`,
      { status: 'DEACTIVATED' },
      false,
    );
    expect(noCsrf.status).toBe(403);
    expect((await row(target.membershipId)).status).toBe('ACTIVE');

    for (const [id, body] of [
      ['not-a-uuid', { roleId: role.staffA }],
      [target.membershipId, {}],
      [target.membershipId, { roleId: 'nope' }],
      [target.membershipId, { status: 'ACTIVE' }],
    ] as const) {
      const denied = await patch(catalogA, id, body);
      expect(problemSchema.parse(denied.body)).toMatchObject({
        status: 403,
        reason: 'admin_only',
      });
      expect(json(denied)).not.toHaveProperty('errors');
    }
    expect((await patch(outsider, 'not-a-uuid', {})).status).toBe(404);
    expect(await membershipAudit(tenantA)).toEqual([]);
  });

  it('validates the body for an Admin: exactly one form, no reactivation', async () => {
    const { membershipId } = await member(tenantA, role.staffA, 'Objetivo dos');
    for (const body of [
      {},
      { roleId: role.staffA, status: 'DEACTIVATED' },
      { status: 'ACTIVE' },
      { roleId: 'nope' },
      { roleId: role.staffA, extra: true },
    ]) {
      expect((await patch(adminA, membershipId, body)).status).toBe(400);
    }
    expect((await patch(adminA, 'not-a-uuid', {})).status).toBe(400);
    expect((await row(membershipId)).role_id).toBe(role.staffA);
    expect(await membershipAudit(tenantA)).toEqual([]);
  });

  it('reassigns a role, audits it once, and keeps no-ops silent', async () => {
    const { membershipId } = await member(tenantA, role.staffA, 'Dora Rol');
    const changed = await patch(adminA, membershipId, {
      roleId: role.catalogA.toUpperCase(),
    });
    expect(changed.status).toBe(200);
    expect(changed.headers['cache-control']).toBe('no-store');
    expect(staffMembershipSchema.parse(changed.body)).toEqual({
      id: membershipId,
      displayName: 'Dora Rol',
      roleId: role.catalogA,
      status: 'ACTIVE',
    });
    expect(await membershipAudit(tenantA)).toEqual([
      {
        action: 'membership.role_changed',
        actor_kind: 'MEMBER',
        actor_membership_id: adminA.membershipId,
        target_type: 'TENANT_MEMBERSHIP',
        target_id: membershipId,
        channel: null,
      },
    ]);

    const stamp = (await row(membershipId)).updated_at;
    const same = await patch(adminA, membershipId, { roleId: role.catalogA });
    expect(same.status).toBe(200);
    expect(json(same).roleId).toBe(role.catalogA);
    expect((await row(membershipId)).updated_at).toEqual(stamp);
    expect(await membershipAudit(tenantA)).toHaveLength(1);

    // A role of another business or an unknown one: invisible, nothing written.
    for (const roleId of [role.staffB, randomUUID()]) {
      expect((await patch(adminA, membershipId, { roleId })).status).toBe(404);
    }
    // A membership of another business, with its real ID.
    const other = await member(tenantB, role.staffB, 'Otro');
    expect(
      (await patch(adminA, other.membershipId, { roleId: role.staffA })).status,
    ).toBe(404);
    expect(
      (await patch(adminA, randomUUID(), { roleId: role.staffA })).status,
    ).toBe(404);
    expect((await row(other.membershipId)).role_id).toBe(role.staffB);
    expect((await row(membershipId)).role_id).toBe(role.catalogA);
    expect(await membershipAudit(tenantA)).toHaveLength(1);
    expect(await membershipAudit(tenantB)).toEqual([]);
  });

  it('deactivates once, never reactivates, and keeps the history', async () => {
    const target = await person(tenantA, role.staffA, 'Eli Baja');
    const before = (await membershipAudit(tenantA)).length;
    const done = await patch(adminA, target.membershipId, {
      status: 'DEACTIVATED',
    });
    expect(done.status).toBe(200);
    expect(staffMembershipSchema.parse(done.body)).toMatchObject({
      id: target.membershipId,
      displayName: 'Eli Baja',
      status: 'DEACTIVATED',
    });
    const events = await membershipAudit(tenantA);
    expect(events).toHaveLength(before + 1);
    expect(events.at(-1)).toMatchObject({
      action: 'membership.deactivated',
      actor_membership_id: adminA.membershipId,
      target_id: target.membershipId,
    });

    // Idempotent: the same answer, no second event.
    const stamp = (await row(target.membershipId)).updated_at;
    const again = await patch(adminA, target.membershipId, {
      status: 'DEACTIVATED',
    });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(done.body);
    expect((await row(target.membershipId)).updated_at).toEqual(stamp);
    expect(await membershipAudit(tenantA)).toHaveLength(before + 1);

    const reassign = await patch(adminA, target.membershipId, {
      roleId: role.catalogA,
    });
    expect(reassign.status).toBe(409);
    expect(problemSchema.parse(reassign.body)).toMatchObject({
      code: 'conflict',
      reason: STAFF_ACCESS_CONFLICT_REASONS.membershipInactive,
    });
    expect((await row(target.membershipId)).role_id).toBe(role.staffA);

    // The person lost access to the business, but the row and every record
    // that names it stay, so attribution of earlier work is intact.
    expect((await send(target, 'get', tenantA, '')).status).toBe(404);
    expect((await row(target.membershipId)).status).toBe('DEACTIVATED');
    expect(
      await q('SELECT 1 FROM tenant_memberships WHERE id = $1', [
        target.membershipId,
      ]),
    ).toHaveLength(1);
    expect(
      (
        await q<{ n: number }>(
          'SELECT count(*)::int AS n FROM audit_events WHERE target_id = $1',
          [target.membershipId],
        )
      )[0].n,
    ).toBe(1);
  });

  it('refuses to remove the last active Admin, by either form, and writes nothing', async () => {
    const stamp = await row(adminB.membershipId);
    for (const body of [{ roleId: role.staffB }, { status: 'DEACTIVATED' }]) {
      const refused = await patch(adminB, adminB.membershipId, body, tenantB);
      expect(refused.status).toBe(409);
      expect(problemSchema.parse(refused.body)).toMatchObject({
        code: 'conflict',
        reason: STAFF_ACCESS_CONFLICT_REASONS.lastActiveAdmin,
      });
    }
    expect(await row(adminB.membershipId)).toEqual(stamp);
    expect(await membershipAudit(tenantB)).toEqual([]);
    // Moving to the same ADMIN role is not a removal.
    expect(
      (
        await patch(
          adminB,
          adminB.membershipId,
          { roleId: role.adminB },
          tenantB,
        )
      ).status,
    ).toBe(200);
  });

  it('keeps one eligible Admin when two Admins remove each other at once', async () => {
    const first = await person(tenantC, role.adminC, 'Primero');
    const second = await person(tenantC, role.adminC, 'Segundo');
    const results = await Promise.all([
      patch(first, second.membershipId, { status: 'DEACTIVATED' }, tenantC),
      patch(second, first.membershipId, { status: 'DEACTIVATED' }, tenantC),
    ]);
    // The loser either hits the rule (409) or already lost its membership (404).
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const result of results) {
      if (result.status !== 200) expect([404, 409]).toContain(result.status);
    }
    const [{ n }] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM tenant_memberships m JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = $1 AND m.status = 'ACTIVE' AND r.system_key = 'ADMIN' AND u.status = 'ACTIVE'`,
      [tenantC],
    );
    expect(n).toBe(1);
    expect(await membershipAudit(tenantC)).toHaveLength(1);
  }, 60_000);

  it('refuses a write whose Admin authority was lost while it waited', async () => {
    const actor = await person(tenantA, role.adminA, 'Carrera Admin');
    const target = await member(tenantA, role.staffA, 'Carrera Objetivo');
    const events = (await membershipAudit(tenantA)).length;
    const stamp = await row(target.membershipId);
    const raced = await whileGuardHeld(
      'UPDATE tenant_memberships SET role_id = $2 WHERE id = $1',
      [actor.membershipId, role.catalogA],
      () => patch(actor, target.membershipId, { status: 'DEACTIVATED' }),
    );
    expect(raced.status).toBe(403);
    expect(json(raced).reason).toBe('admin_only');
    expect(await row(target.membershipId)).toEqual(stamp);
    expect(await membershipAudit(tenantA)).toHaveLength(events);

    const gone = await person(tenantA, role.adminA, 'Carrera Baja');
    const second = await whileGuardHeld(
      "UPDATE tenant_memberships SET status = 'DEACTIVATED', deactivated_at = now() WHERE id = $1",
      [gone.membershipId],
      () => patch(gone, target.membershipId, { roleId: role.catalogA }),
    );
    expect(second.status).toBe(404);
    expect(await row(target.membershipId)).toEqual(stamp);
    expect(await membershipAudit(tenantA)).toHaveLength(events);
  }, 60_000);

  it('rolls the change back when its audit event fails', async () => {
    const target = await member(tenantA, role.staffA, 'Sin traza');
    await q(
      `CREATE FUNCTION fail_membership_audit() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN IF NEW.action LIKE 'membership.%' THEN RAISE EXCEPTION 'blocked' USING ERRCODE = 'XX000'; END IF; RETURN NEW; END $$`,
    );
    await q(
      'CREATE TRIGGER fail_membership_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_membership_audit()',
    );
    const stamp = await row(target.membershipId);
    const events = (await membershipAudit(tenantA)).length;
    try {
      expect(
        (await patch(adminA, target.membershipId, { roleId: role.catalogA }))
          .status,
      ).toBe(503);
      expect(
        (await patch(adminA, target.membershipId, { status: 'DEACTIVATED' }))
          .status,
      ).toBe(503);
    } finally {
      await q('DROP TRIGGER fail_membership_audit ON audit_events');
    }
    expect(await row(target.membershipId)).toEqual(stamp);
    expect(await membershipAudit(tenantA)).toHaveLength(events);
  });

  it('logs no secret', () => {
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
