import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OperatorCliModule } from '../src/modules/identity/adapters/in/cli/operator-cli.module.js';
import { SessionController } from '../src/modules/identity/adapters/in/http/session.controller.js';
import { DrizzleSessionWriter } from '../src/modules/identity/adapters/out/persistence/drizzle-session-writer.js';
import { MembershipCommands } from '../src/modules/identity/application/membership-commands.js';
import { OperatorCommands } from '../src/modules/identity/application/operator-commands.js';
import { OperatorOnboarding } from '../src/modules/identity/application/operator-onboarding.js';
import { PasswordVerifier } from '../src/modules/identity/application/password-verifier.js';
import { SessionLifecycle } from '../src/modules/identity/application/session-lifecycle.js';
import { IdentityModule } from '../src/modules/identity/index.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  AuditStoreError,
  verifiedOperator,
  type DrizzleInstanceAuditTrail,
} from '../src/platform/audit/index.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_opcmd_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);
const operator = verifiedOperator('ops-primary-01');
const password = 'synthetic-password-1';
const config = {
  bcrypt: { concurrency: 2, queueSize: 8, waitMs: 5_000 },
  bcryptCost: 4,
  admission: { maxKeys: 8, maxInflight: 4, maxWaitMs: 1_000 },
  lockTimeoutMs: 2_000,
};

describe('operator credential and session commands on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const guard = new DrizzleTenantGuard();
  let created = false;
  let module: TestingModule | undefined;
  let cliModule: TestingModule | undefined;
  let commands: OperatorCommands;
  let onboarding: OperatorOnboarding;
  let memberships: MembershipCommands;
  let life: SessionLifecycle;
  let passwords: PasswordVerifier;

  const q = <T extends object>(text: string, values: unknown[] = []) =>
    observer.pool.query<T>(text, values).then((result) => result.rows);
  const count = async (table: string, where = 'true', values: unknown[] = []) =>
    (
      await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`,
        values,
      )
    )[0].n;
  const audits = (action: string, id: string) =>
    count(
      'instance_audit_events',
      'action = $1 AND target_id = $2 AND operator_id = $3',
      [action, id, operator.operatorId],
    );
  const live = (id: string) =>
    count('user_sessions', 'user_id = $1 AND revoked_at IS NULL', [id]);
  const row = async (id: string) =>
    (
      await q<{ status: string; credential_ref: string }>(
        'SELECT status, credential_ref FROM users WHERE id = $1',
        [id],
      )
    )[0];
  const email = () => `person-${randomUUID().slice(0, 8)}@example.test`;

  /** One business, its Admin (new account) and one live session. */
  async function business(admin?: { userId: string; email: string }) {
    const address = admin?.email ?? email();
    const result = await onboarding.bootstrapBusiness(operator, {
      business: {
        name: 'Synthetic business',
        slug: `biz-${randomUUID().slice(0, 8)}`,
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      },
      admin: admin
        ? { kind: 'existing', userId: admin.userId }
        : { kind: 'new', email: address, fullName: 'Person', password },
    });
    if (result.kind !== 'created') throw new Error(result.kind);
    return { tenantId: result.tenantId, userId: result.userId, email: address };
  }
  async function session(address: string) {
    const result = await life.signIn(address, password);
    if (result.kind !== 'authenticated') throw new Error(result.kind);
    return result;
  }
  async function newAdmin(tenantId: string) {
    const address = email();
    const created = await onboarding.createUser(operator, {
      email: address,
      fullName: 'Second admin',
      password,
    });
    if (created.kind !== 'created') throw new Error(created.kind);
    const [role] = await q<{ id: string }>(
      "SELECT id FROM roles WHERE tenant_id = $1 AND system_key = 'ADMIN'",
      [tenantId],
    );
    const attached = await memberships.attach(operator, {
      tenantId,
      userId: created.userId,
      roleId: role.id,
    });
    if (attached.kind !== 'attached') throw new Error(attached.kind);
    return { userId: created.userId, email: address };
  }
  const logs = () => {
    const spies = (['log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
    return {
      text: () => spies.flatMap((spy) => spy.mock.calls).join('\n'),
      restore: () => spies.forEach((spy) => spy.mockRestore()),
    };
  };

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder });
    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    module = await Test.createTestingModule({
      imports: [IdentityModule.register(config)],
    }).compile();
    commands = module.get(OperatorCommands);
    onboarding = module.get(OperatorOnboarding);
    memberships = module.get(MembershipCommands);
    life = module.get(SessionLifecycle);
    passwords = module.get(PasswordVerifier);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    try {
      await cliModule?.close();
      await module?.close();
      await observer.close();
      if (created) {
        await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
    } finally {
      await admin.close();
    }
  });

  it('composes the console context without any HTTP controller', async () => {
    cliModule = await Test.createTestingModule({
      imports: [OperatorCliModule],
    }).compile();
    expect(cliModule.get(OperatorCommands, { strict: false })).toBeInstanceOf(
      OperatorCommands,
    );
    expect(() =>
      cliModule!.get(SessionController, { strict: false }),
    ).toThrow();
  });

  it('resets the credential, closes every session, issues none and audits it', async () => {
    const a = await business();
    const other = await business();
    await session(a.email);
    await session(a.email);
    const unrelated = await session(other.email);
    const before = await row(a.userId);
    const sessionsBefore = await count('user_sessions', 'user_id = $1', [
      a.userId,
    ]);
    const log = logs();
    try {
      expect(
        await commands.resetCredential(operator, a.userId, 'brand-new-pass'),
      ).toEqual({
        kind: 'reset',
      });
      expect(log.text()).not.toMatch(/brand-new-pass|\$2[ab]\$/);
    } finally {
      log.restore();
    }
    const after = await row(a.userId);
    expect(after.credential_ref).not.toBe(before.credential_ref);
    expect(after.credential_ref).toMatch(/^\$2[ab]\$04\$/);
    expect(after.credential_ref).not.toContain('brand-new-pass');
    expect(after.status).toBe('ACTIVE');
    expect(await live(a.userId)).toBe(0);
    expect(await count('user_sessions', 'user_id = $1', [a.userId])).toBe(
      sessionsBefore,
    );
    expect(await audits('user.credential_reset', a.userId)).toBe(1);
    expect((await life.signIn(a.email, password)).kind).not.toBe(
      'authenticated',
    );
    expect((await life.signIn(a.email, 'brand-new-pass')).kind).toBe(
      'authenticated',
    );
    await expect(life.resolve(unrelated.token)).resolves.toMatchObject({
      kind: 'active',
    });

    // The audit row holds identifiers only.
    const stored = JSON.stringify(
      await q('SELECT * FROM instance_audit_events WHERE target_id = $1', [
        a.userId,
      ]),
    );
    expect(stored).not.toMatch(/brand-new-pass|\$2[ab]\$|@example/);
  });

  it('keeps a disabled user disabled and rejects unknown users without a record', async () => {
    const a = await business();
    const b = await newAdmin(a.tenantId);
    expect(await commands.disableUser(operator, b.userId)).toEqual({
      kind: 'disabled',
    });
    expect(
      await commands.resetCredential(operator, b.userId, 'another-pass'),
    ).toEqual({
      kind: 'reset',
    });
    expect((await row(b.userId)).status).toBe('DISABLED');
    const missing = randomUUID();
    const total = await count('instance_audit_events');
    expect(
      await commands.resetCredential(operator, missing, 'another-pass'),
    ).toEqual({
      kind: 'user_not_found',
    });
    expect(await commands.revokeSessions(operator, missing)).toEqual({
      kind: 'user_not_found',
    });
    expect(await commands.disableUser(operator, missing)).toEqual({
      kind: 'user_not_found',
    });
    expect(await count('instance_audit_events')).toBe(total);
  });

  it('revokes every session without touching the password or status', async () => {
    const a = await business();
    const other = await business();
    const first = await session(a.email);
    const otherSession = await session(other.email);
    await q(
      "UPDATE user_sessions SET revoked_at = '2020-01-01T00:00:00Z' WHERE token_digest = (SELECT token_digest FROM user_sessions WHERE user_id = $1 ORDER BY issued_at LIMIT 1)",
      [a.userId],
    );
    await session(a.email);
    const before = await row(a.userId);
    expect(await commands.revokeSessions(operator, a.userId)).toEqual({
      kind: 'revoked',
    });
    expect(await row(a.userId)).toEqual(before);
    expect(await live(a.userId)).toBe(0);
    // An earlier revocation instant is kept as it was.
    expect(
      await count(
        'user_sessions',
        "user_id = $1 AND revoked_at = '2020-01-01T00:00:00Z'",
        [a.userId],
      ),
    ).toBe(1);
    expect(await audits('user.sessions_revoked', a.userId)).toBe(1);
    await expect(life.resolve(first.token)).resolves.toEqual({
      kind: 'invalid',
    });
    await expect(life.resolve(otherSession.token)).resolves.toMatchObject({
      kind: 'active',
    });
    // Not a reset: the same password still signs in.
    expect((await life.signIn(a.email, password)).kind).toBe('authenticated');
  });

  it('disables globally with the same transaction, keeping memberships', async () => {
    const a = await business();
    const second = await newAdmin(a.tenantId);
    await session(a.email);
    const memberRows = await count('tenant_memberships', 'user_id = $1', [
      a.userId,
    ]);
    expect(await commands.disableUser(operator, a.userId)).toEqual({
      kind: 'disabled',
    });
    expect((await row(a.userId)).status).toBe('DISABLED');
    expect(await live(a.userId)).toBe(0);
    expect(await count('tenant_memberships', 'user_id = $1', [a.userId])).toBe(
      memberRows,
    );
    expect(await audits('user.disabled', a.userId)).toBe(1);
    // The remaining Admin is now the last one.
    expect(await commands.disableUser(operator, second.userId)).toEqual({
      kind: 'last_admin',
    });
    expect((await row(second.userId)).status).toBe('ACTIVE');
  });

  it('refuses when any of two businesses would lose its last active Admin', async () => {
    // The shared person is an Admin of both; each business has one peer.
    const one = await business();
    const peerOne = await newAdmin(one.tenantId);
    const two = await business();
    await memberships.attach(operator, {
      tenantId: two.tenantId,
      userId: one.userId,
      roleId: (
        await q<{ id: string }>(
          "SELECT id FROM roles WHERE tenant_id = $1 AND system_key = 'ADMIN'",
          [two.tenantId],
        )
      )[0].id,
    });
    await session(one.email);
    const total = await count('instance_audit_events');
    const setStatus = (id: string, status: string) =>
      q('UPDATE users SET status = $2 WHERE id = $1', [id, status]);

    // A disabled peer does not count, in either business.
    for (const peer of [peerOne.userId, two.userId]) {
      await setStatus(peer, 'DISABLED');
      expect(await commands.disableUser(operator, one.userId)).toEqual({
        kind: 'last_admin',
      });
      expect((await row(one.userId)).status).toBe('ACTIVE');
      expect(await live(one.userId)).toBe(1);
      expect(await count('instance_audit_events')).toBe(total);
      await setStatus(peer, 'ACTIVE');
    }
    expect(await commands.disableUser(operator, one.userId)).toEqual({
      kind: 'disabled',
    });
    expect(await live(one.userId)).toBe(0);
  });

  it('lets exactly one of two Admins of two shared businesses be disabled concurrently', async () => {
    const one = await business();
    const peer = await newAdmin(one.tenantId);
    const two = await business({ userId: one.userId, email: one.email });
    const roleTwo = (
      await q<{ id: string }>(
        "SELECT id FROM roles WHERE tenant_id = $1 AND system_key = 'ADMIN'",
        [two.tenantId],
      )
    )[0].id;
    expect(
      await memberships.attach(operator, {
        tenantId: two.tenantId,
        userId: peer.userId,
        roleId: roleTwo,
      }),
    ).toMatchObject({ kind: 'attached' });
    for (let round = 0; round < 3; round += 1) {
      const outcomes = await Promise.all([
        commands.disableUser(operator, one.userId),
        commands.disableUser(operator, peer.userId),
      ]);
      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual([
        'disabled',
        'last_admin',
      ]);
      await q("UPDATE users SET status = 'ACTIVE' WHERE id = ANY($1)", [
        [one.userId, peer.userId],
      ]);
    }
    expect(
      await count('instance_audit_events', "action = 'user.disabled'"),
    ).toBeGreaterThanOrEqual(3);
  });

  it('rolls back the change when the audit append fails', async () => {
    const a = await business();
    const peer = await newAdmin(a.tenantId);
    await session(a.email);
    const failing: DrizzleInstanceAuditTrail = {
      append: () => Promise.reject(new AuditStoreError('XX000')),
    };
    const broken = new OperatorCommands(
      new DrizzleSessionWriter(observer.pool, guard, 2_000, failing),
      passwords,
      { now: () => new Date() },
    );
    const before = await row(a.userId);
    const total = await count('instance_audit_events');
    const log = logs();
    try {
      for (const result of [
        await broken.resetCredential(operator, a.userId, 'never-stored'),
        await broken.revokeSessions(operator, a.userId),
        await broken.disableUser(operator, a.userId),
      ]) {
        expect(result).toEqual({ kind: 'unavailable' });
      }
      expect(log.text()).not.toMatch(/never-stored/);
    } finally {
      log.restore();
    }
    expect(await row(a.userId)).toEqual(before);
    expect(await live(a.userId)).toBe(1);
    expect(await count('instance_audit_events')).toBe(total);
    expect((await row(peer.userId)).status).toBe('ACTIVE');
  });

  it('never leaves a live session from a login that raced a reset or revoke', async () => {
    for (const reset of [true, false]) {
      for (let round = 0; round < 4; round += 1) {
        const a = await business();
        await Promise.all([
          life.signIn(a.email, password),
          reset
            ? commands.resetCredential(operator, a.userId, 'racing-pass')
            : commands.revokeSessions(operator, a.userId),
        ]);
        if (reset) {
          expect(await live(a.userId)).toBe(0);
        } else {
          // Revocation does not change the password: a later login is valid.
          expect(await live(a.userId)).toBeLessThanOrEqual(1);
          await commands.revokeSessions(operator, a.userId);
          expect(await live(a.userId)).toBe(0);
        }
      }
    }
  });

  it('reports a lock timeout as unavailable, with no change', async () => {
    const a = await business();
    const holder = await observer.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [
        a.userId,
      ]);
      const tight = new OperatorCommands(
        new DrizzleSessionWriter(observer.pool, guard, 200),
        passwords,
        { now: () => new Date() },
      );
      expect(await tight.revokeSessions(operator, a.userId)).toEqual({
        kind: 'unavailable',
      });
      await holder.query('ROLLBACK');
    } finally {
      holder.release(true);
    }
    expect(await audits('user.sessions_revoked', a.userId)).toBe(0);
  });
});
