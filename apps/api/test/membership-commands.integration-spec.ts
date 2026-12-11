import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DrizzleMembershipStore } from '../src/modules/identity/adapters/out/persistence/drizzle-membership-store.js';
import { DrizzleSessionWriter } from '../src/modules/identity/adapters/out/persistence/drizzle-session-writer.js';
import { MembershipCommands } from '../src/modules/identity/application/membership-commands.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  AuditStoreError,
  verifiedOperator,
  type TenantAuditTrail,
} from '../src/platform/audit/index.js';
import { verifiedTenantContext } from '../src/platform/context/tenant-context.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_member_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);
const operator = verifiedOperator('ops-primary-01');
const failing: TenantAuditTrail = {
  append: () => Promise.reject(new AuditStoreError('XX000')),
};

interface Business {
  tenantId: string;
  adminRole: string;
  staffRole: string;
}

describe('protected membership commands on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const guard = new DrizzleTenantGuard();
  const commands = new MembershipCommands(
    new DrizzleMembershipStore(observer.pool, guard, 10_000),
  );
  const writer = new DrizzleSessionWriter(observer.pool, guard, 10_000);
  let created = false;

  const q = <T extends object>(text: string, values: unknown[] = []) =>
    observer.pool.query<T>(text, values).then((result) => result.rows);
  const count = async (table: string, where = 'true', values: unknown[] = []) =>
    (
      await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`,
        values,
      )
    )[0].n;

  async function business(): Promise<Business> {
    const [{ id: tenantId }] = await q<{ id: string }>(
      "INSERT INTO tenants (name, slug, timezone, currency) VALUES ('Biz', $1, 'UTC', 'ARS') RETURNING id",
      [`biz-${randomUUID().slice(0, 8)}`],
    );
    const role = async (name: string, key: string | null, active = true) =>
      (
        await q<{ id: string }>(
          'INSERT INTO roles (tenant_id, name, system_key, is_protected, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [tenantId, name, key, key === 'ADMIN', active],
        )
      )[0].id;
    return {
      tenantId,
      // The display name is deliberately unrelated to the system key.
      adminRole: await role('Owners', 'ADMIN'),
      staffRole: await role('Admin', 'STAFF'),
    };
  }
  async function person(status = 'ACTIVE'): Promise<string> {
    return (
      await q<{ id: string }>(
        "INSERT INTO users (email, full_name, status) VALUES ($1, 'Synthetic', $2) RETURNING id",
        [`u-${randomUUID()}@example.test`, status],
      )
    )[0].id;
  }
  async function member(
    biz: Business,
    userId: string,
    roleId: string,
    status = 'ACTIVE',
  ): Promise<string> {
    return (
      await q<{ id: string }>(
        "INSERT INTO tenant_memberships (tenant_id, user_id, role_id, status, deactivated_at) VALUES ($1, $2, $3, $4::membership_status, CASE WHEN $4::text = 'ACTIVE' THEN NULL ELSE now() END) RETURNING id",
        [biz.tenantId, userId, roleId, status],
      )
    )[0].id;
  }
  const ctx = (biz: Business, userId: string, membershipId: string) =>
    verifiedTenantContext({
      tenantId: biz.tenantId,
      actor: { kind: 'member', userId, membershipId },
    });
  /** A business with two eligible Admins and one STAFF member. */
  async function pair() {
    const biz = await business();
    const a = { userId: await person(), membershipId: '' };
    const b = { userId: await person(), membershipId: '' };
    const s = { userId: await person(), membershipId: '' };
    a.membershipId = await member(biz, a.userId, biz.adminRole);
    b.membershipId = await member(biz, b.userId, biz.adminRole);
    s.membershipId = await member(biz, s.userId, biz.staffRole);
    return { biz, a, b, s };
  }
  const eligibleAdmins = async (tenantId: string) =>
    count(
      'tenant_memberships m JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id JOIN users u ON u.id = m.user_id',
      "m.tenant_id = $1 AND m.status = 'ACTIVE' AND r.system_key = 'ADMIN' AND u.status = 'ACTIVE'",
      [tenantId],
    );
  const events = (tenantId: string) =>
    q<Record<string, unknown>>(
      'SELECT action, actor_kind, actor_membership_id, operator_id, target_type, target_id FROM audit_events WHERE tenant_id = $1 ORDER BY occurred_at, action',
      [tenantId],
    );

  /** Holds the tenant guard until every command waits on it, then releases. */
  async function simultaneously<T>(
    tenantId: string,
    starts: (() => Promise<T>)[],
    /** Commands expected to block on the guard (a global one may not). */
    waiters = starts.length,
  ): Promise<T[]> {
    const holder = await observer.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM tenants WHERE id = $1 FOR UPDATE', [
        tenantId,
      ]);
      const running = starts.map((start) => start());
      for (let i = 0; i < 200; i += 1) {
        const [{ n }] = await q<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        if (n >= waiters) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await holder.query('COMMIT');
      const settled = await Promise.allSettled(running);
      return settled.map((outcome) => {
        if (outcome.status === 'rejected') throw outcome.reason;
        return outcome.value;
      });
    } finally {
      holder.release();
    }
  }

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder });
  }, 60_000);

  afterAll(async () => {
    try {
      await observer.close();
      if (created) {
        await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
    } finally {
      await admin.close();
    }
  });

  it('attaches an existing active user by explicit IDs with operator attribution only', async () => {
    const biz = await business();
    const userId = await person();
    const result = await commands.attach(operator, {
      tenantId: biz.tenantId,
      userId,
      roleId: biz.staffRole,
    });
    expect(result).toMatchObject({ kind: 'attached' });
    if (result.kind !== 'attached') return;
    expect(
      await count(
        'tenant_memberships',
        "id = $1 AND user_id = $2 AND role_id = $3 AND status = 'ACTIVE'",
        [result.membershipId, userId, biz.staffRole],
      ),
    ).toBe(1);
    expect(await events(biz.tenantId)).toEqual([
      {
        action: 'membership.created',
        actor_kind: 'OPERATOR',
        actor_membership_id: null,
        operator_id: 'ops-primary-01',
        target_type: 'TENANT_MEMBERSHIP',
        target_id: result.membershipId,
      },
    ]);
  });

  it('refuses attach to a disabled, unknown, duplicate or deactivated member and to foreign or inactive roles without writes', async () => {
    const biz = await business();
    const other = await business();
    const inactiveRole = (
      await q<{ id: string }>(
        "INSERT INTO roles (tenant_id, name, is_active) VALUES ($1, 'Off', false) RETURNING id",
        [biz.tenantId],
      )
    )[0].id;
    const disabled = await person('DISABLED');
    const active = await person();
    const former = await person();
    const formerMembership = await member(
      biz,
      former,
      biz.staffRole,
      'DEACTIVATED',
    );
    await member(biz, active, biz.staffRole);

    const attach = (userId: string, roleId: string, tenantId = biz.tenantId) =>
      commands.attach(operator, { tenantId, userId, roleId });
    expect(await attach(disabled, biz.staffRole)).toEqual({
      kind: 'user_unavailable',
    });
    expect(await attach(randomUUID(), biz.staffRole)).toEqual({
      kind: 'user_unavailable',
    });
    expect(await attach(await person(), other.staffRole)).toEqual({
      kind: 'role_unavailable',
    });
    expect(await attach(await person(), inactiveRole)).toEqual({
      kind: 'role_unavailable',
    });
    expect(await attach(active, biz.staffRole)).toEqual({
      kind: 'already_member',
    });
    // Reactivation is not part of attach: the old membership stays as it was.
    expect(await attach(former, biz.staffRole)).toEqual({
      kind: 'already_member',
    });
    expect(await attach(await person(), biz.staffRole, randomUUID())).toEqual({
      kind: 'tenant_not_found',
    });
    expect(
      await commands.attach(operator, {
        tenantId: biz.tenantId,
        userId: 'nope',
        roleId: biz.staffRole,
      }),
    ).toEqual({ kind: 'invalid', field: 'userId' });
    expect(await events(biz.tenantId)).toEqual([]);
    expect(
      await count('tenant_memberships', "id = $1 AND status = 'DEACTIVATED'", [
        formerMembership,
      ]),
    ).toBe(1);
  });

  it('reassigns a role and deactivates with member attribution, keeping the membership ID and history', async () => {
    const { biz, a, s } = await pair();
    const actor = ctx(biz, a.userId, a.membershipId);
    const [before] = await q<{ created_at: Date; user_id: string }>(
      'SELECT created_at, user_id FROM tenant_memberships WHERE id = $1',
      [s.membershipId],
    );

    expect(
      await commands.reassignRole(actor, {
        membershipId: s.membershipId,
        roleId: biz.adminRole,
      }),
    ).toEqual({
      kind: 'reassigned',
      membershipId: s.membershipId,
      roleId: biz.adminRole,
    });
    expect(
      await commands.deactivate(actor, { membershipId: s.membershipId }),
    ).toEqual({ kind: 'deactivated', membershipId: s.membershipId });

    const [after] = await q<Record<string, unknown>>(
      'SELECT created_at, user_id, role_id, status, deactivated_at FROM tenant_memberships WHERE id = $1',
      [s.membershipId],
    );
    expect(after).toMatchObject({
      created_at: before.created_at,
      user_id: before.user_id,
      role_id: biz.adminRole,
      status: 'DEACTIVATED',
    });
    expect(after.deactivated_at).not.toBeNull();
    expect(await events(biz.tenantId)).toEqual([
      expect.objectContaining({
        action: 'membership.role_changed',
        actor_kind: 'MEMBER',
        actor_membership_id: a.membershipId,
        operator_id: null,
        target_id: s.membershipId,
      }),
      expect.objectContaining({
        action: 'membership.deactivated',
        actor_kind: 'MEMBER',
        actor_membership_id: a.membershipId,
        target_id: s.membershipId,
      }),
    ]);
  });

  it('treats no-ops and inactive targets as refusals without events', async () => {
    const { biz, a, s } = await pair();
    const actor = ctx(biz, a.userId, a.membershipId);
    expect(
      await commands.reassignRole(actor, {
        membershipId: s.membershipId,
        roleId: biz.staffRole,
      }),
    ).toEqual({ kind: 'unchanged' });
    await commands.deactivate(actor, { membershipId: s.membershipId });
    const written = (await events(biz.tenantId)).length;
    expect(
      await commands.deactivate(actor, { membershipId: s.membershipId }),
    ).toEqual({ kind: 'already_inactive' });
    expect(
      await commands.reassignRole(actor, {
        membershipId: s.membershipId,
        roleId: biz.adminRole,
      }),
    ).toEqual({ kind: 'membership_inactive' });
    expect((await events(biz.tenantId)).length).toBe(written);
  });

  it('rejects actors that are not an active Admin of the context tenant and resources of another tenant', async () => {
    const { biz, a, s } = await pair();
    const foreign = await pair();
    const staffActor = ctx(biz, s.userId, s.membershipId);
    // Only the system key counts: a STAFF role named "Admin" gives no authority.
    expect(
      await commands.deactivate(staffActor, { membershipId: a.membershipId }),
    ).toEqual({ kind: 'actor_not_admin' });
    expect(
      await commands.reassignRole(staffActor, {
        membershipId: a.membershipId,
        roleId: biz.staffRole,
      }),
    ).toEqual({ kind: 'actor_not_admin' });

    // An Admin of another tenant, presented with this tenant's context.
    const outsider = ctx(biz, foreign.a.userId, foreign.a.membershipId);
    expect(
      await commands.deactivate(outsider, { membershipId: s.membershipId }),
    ).toEqual({ kind: 'actor_inactive' });

    const actor = ctx(biz, a.userId, a.membershipId);
    expect(
      await commands.deactivate(actor, {
        membershipId: foreign.s.membershipId,
      }),
    ).toEqual({ kind: 'membership_not_found' });
    expect(
      await commands.reassignRole(actor, {
        membershipId: s.membershipId,
        roleId: foreign.biz.adminRole,
      }),
    ).toEqual({ kind: 'role_unavailable' });

    // A deactivated actor and a disabled actor lose the authority at once.
    await q("UPDATE users SET status = 'DISABLED' WHERE id = $1", [
      foreign.b.userId,
    ]);
    expect(
      await commands.deactivate(
        ctx(foreign.biz, foreign.b.userId, foreign.b.membershipId),
        { membershipId: foreign.s.membershipId },
      ),
    ).toEqual({ kind: 'actor_inactive' });
    expect(await events(biz.tenantId)).toEqual([]);
    expect(await events(foreign.biz.tenantId)).toEqual([]);
  });

  it('keeps the last eligible Admin; a disabled user does not count even with an active membership', async () => {
    const biz = await business();
    const soloUser = await person();
    const solo = await member(biz, soloUser, biz.adminRole);
    const actor = ctx(biz, soloUser, solo);
    expect(await commands.deactivate(actor, { membershipId: solo })).toEqual({
      kind: 'last_admin',
    });
    expect(
      await commands.reassignRole(actor, {
        membershipId: solo,
        roleId: biz.staffRole,
      }),
    ).toEqual({ kind: 'last_admin' });
    // Promoting within ADMIN is not a demotion: it is a no-op.
    expect(
      await commands.reassignRole(actor, {
        membershipId: solo,
        roleId: biz.adminRole,
      }),
    ).toEqual({ kind: 'unchanged' });

    // A second Admin whose account is disabled does not make the first one removable.
    const ghost = await person('DISABLED');
    await member(biz, ghost, biz.adminRole);
    expect(await commands.deactivate(actor, { membershipId: solo })).toEqual({
      kind: 'last_admin',
    });
    expect(await eligibleAdmins(biz.tenantId)).toBe(1);

    // A second eligible Admin makes it possible, and then the other is protected.
    const peerUser = await person();
    const peer = await member(biz, peerUser, biz.adminRole);
    expect(await commands.deactivate(actor, { membershipId: solo })).toEqual({
      kind: 'deactivated',
      membershipId: solo,
    });
    expect(
      await commands.deactivate(ctx(biz, peerUser, peer), {
        membershipId: peer,
      }),
    ).toEqual({ kind: 'last_admin' });
    expect(await events(biz.tenantId)).toHaveLength(1);
  });

  it('lets exactly one of the last two Admins leave when both try on independent connections', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { biz, a, b } = await pair();
      const outcomes = await simultaneously(biz.tenantId, [
        () =>
          commands.deactivate(ctx(biz, a.userId, a.membershipId), {
            membershipId: a.membershipId,
          }),
        () =>
          commands.deactivate(ctx(biz, b.userId, b.membershipId), {
            membershipId: b.membershipId,
          }),
      ]);
      expect(outcomes.map((o) => o.kind).sort()).toEqual([
        'deactivated',
        'last_admin',
      ]);
      expect(await eligibleAdmins(biz.tenantId)).toBe(1);
      expect(
        await count(
          'audit_events',
          "action = 'membership.deactivated' AND tenant_id = $1",
          [biz.tenantId],
        ),
      ).toBe(1);
    }
  });

  it('serializes a demotion race between the last two Admins', async () => {
    const { biz, a, b } = await pair();
    const outcomes = await simultaneously(biz.tenantId, [
      () =>
        commands.reassignRole(ctx(biz, a.userId, a.membershipId), {
          membershipId: b.membershipId,
          roleId: biz.staffRole,
        }),
      () =>
        commands.reassignRole(ctx(biz, b.userId, b.membershipId), {
          membershipId: a.membershipId,
          roleId: biz.staffRole,
        }),
    ]);
    // The loser either lost its authority or would have removed the last Admin.
    const kinds = outcomes.map((o) => o.kind).sort();
    expect(kinds[1]).toBe('reassigned');
    expect(['actor_not_admin', 'last_admin']).toContain(kinds[0]);
    expect(await eligibleAdmins(biz.tenantId)).toBe(1);
  });

  it('serializes global deactivation of an Admin against removal of the other Admin', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { biz, a, b } = await pair();
      const [removal, global] = await simultaneously<string>(biz.tenantId, [
        () =>
          commands
            .deactivate(ctx(biz, b.userId, b.membershipId), {
              membershipId: b.membershipId,
            })
            .then((o) => o.kind),
        () =>
          writer
            .deactivate({ userId: a.userId, at: new Date() })
            .then((o) => o),
      ]);
      // Never both: that would leave the business without an eligible Admin.
      expect(
        (removal === 'deactivated' ? 1 : 0) + (global === 'committed' ? 1 : 0),
      ).toBe(1);
      expect(removal === 'deactivated' ? 'rejected' : 'last_admin').toBe(
        removal === 'deactivated' ? global : removal,
      );
      expect(await eligibleAdmins(biz.tenantId)).toBe(1);
    }
  });

  it('serializes an attach against global deactivation of the same user', async () => {
    const biz = await business();
    const userId = await person();
    const [attached, global] = await simultaneously<string>(
      biz.tenantId,
      [
        () =>
          commands
            .attach(operator, {
              tenantId: biz.tenantId,
              userId,
              roleId: biz.staffRole,
            })
            .then((o) => o.kind),
        () => writer.deactivate({ userId, at: new Date() }).then((o) => o),
      ],
      1,
    );
    // The user lock decides: attach first (the user then has a business, and the
    // global command re-reads the set), or the user is disabled and refused.
    const memberships = await count('tenant_memberships', 'user_id = $1', [
      userId,
    ]);
    expect(
      attached === 'attached' ? memberships === 1 : memberships === 0,
    ).toBe(true);
    expect(attached === 'attached' || attached === 'user_unavailable').toBe(
      true,
    );
    expect(global === 'committed' || global === 'rejected').toBe(true);
    if (attached === 'user_unavailable') expect(global).toBe('committed');
  });

  it('rolls everything back when the audit append fails, and never reports success', async () => {
    const { biz, a, s } = await pair();
    const broken = new MembershipCommands(
      new DrizzleMembershipStore(observer.pool, guard, 5_000, failing),
    );
    const actor = ctx(biz, a.userId, a.membershipId);
    const user = await person();
    const snapshot = async () => ({
      memberships: await q(
        'SELECT id, role_id, status, deactivated_at, updated_at FROM tenant_memberships WHERE tenant_id = $1 ORDER BY id',
        [biz.tenantId],
      ),
      events: await count('audit_events'),
    });
    const before = await snapshot();
    const outcomes = await Promise.allSettled([
      broken.attach(operator, {
        tenantId: biz.tenantId,
        userId: user,
        roleId: biz.staffRole,
      }),
      broken.reassignRole(actor, {
        membershipId: s.membershipId,
        roleId: biz.adminRole,
      }),
      broken.deactivate(actor, { membershipId: s.membershipId }),
    ]);
    for (const outcome of outcomes) {
      expect(outcome.status).toBe('rejected');
      expect((outcome as PromiseRejectedResult).reason).toBeInstanceOf(
        AuditStoreError,
      );
    }
    expect(await snapshot()).toEqual(before);
  });

  it('validates identifiers before any database access', async () => {
    const { biz, a } = await pair();
    const actor = ctx(biz, a.userId, a.membershipId);
    expect(await commands.deactivate(actor, { membershipId: 'x' })).toEqual({
      kind: 'invalid',
      field: 'membershipId',
    });
    expect(
      await commands.reassignRole(actor, {
        membershipId: a.membershipId,
        roleId: '1',
      }),
    ).toEqual({ kind: 'invalid', field: 'roleId' });
  });
});
