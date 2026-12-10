import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase, runTransaction } from '@agendoxa/database';
import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DrizzleLoginIncidentProjection,
  DrizzleLoginIncidentStore,
} from '../src/modules/identity/adapters/out/persistence/drizzle-login-incidents.js';
import { DrizzleSessionWriter } from '../src/modules/identity/adapters/out/persistence/drizzle-session-writer.js';
import { SessionStoreError } from '../src/modules/identity/adapters/out/persistence/session-store-error.js';
import { SessionLifecycle } from '../src/modules/identity/application/session-lifecycle.js';
import { IdentityModule } from '../src/modules/identity/index.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  AuditRejectedError,
  AuditStoreError,
  DrizzleInstanceAuditTrail,
  DrizzleTenantAuditTrail,
  type TenantAuditEvent,
  verifiedOperator,
} from '../src/platform/audit/index.js';
import {
  DrizzleTransactionRunner,
  transactionOf,
} from '../src/platform/transactions/drizzle-transaction-runner.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_audit_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);
const operator = verifiedOperator('ops-primary-01');
const MIN = 60_000;
const password = 'synthetic-password';

const failureOf = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('administrative audit on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const state = { ms: Date.UTC(2030, 0, 1) };
  const clock = { now: () => new Date(state.ms) };
  let created = false;
  let module: TestingModule | undefined;
  let life: SessionLifecycle;
  let runner: DrizzleTransactionRunner;
  let writer: DrizzleSessionWriter;
  const tenantTrail = new DrizzleTenantAuditTrail();
  const instanceTrail = new DrizzleInstanceAuditTrail();
  const q = <T extends object>(text: string, values: unknown[] = []) =>
    observer.pool.query<T>(text, values).then((result) => result.rows);
  const count = async (table: string, where = 'true', values: unknown[] = []) =>
    (
      await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`,
        values,
      )
    )[0].n;

  async function user(email = `${randomUUID()}@example.test`) {
    const [row] = await q<{ id: string }>(
      "INSERT INTO users (email, full_name, credential_ref) VALUES ($1, 'Synthetic person', 'synthetic-verifier') RETURNING id",
      [email],
    );
    return row.id;
  }
  async function tenant() {
    const [{ id }] = await q<{ id: string }>(
      "INSERT INTO tenants (name, slug, timezone, currency) VALUES ('Synthetic', $1, 'America/Argentina/Buenos_Aires', 'ARS') RETURNING id",
      [randomUUID()],
    );
    const [{ id: adminRole }] = await q<{ id: string }>(
      "INSERT INTO roles (tenant_id, name, system_key, is_protected) VALUES ($1, 'Admin', 'ADMIN', true) RETURNING id",
      [id],
    );
    const [{ id: deskRole }] = await q<{ id: string }>(
      "INSERT INTO roles (tenant_id, name) VALUES ($1, 'Desk') RETURNING id",
      [id],
    );
    const member = async (userId: string, role = deskRole) => {
      const [row] = await q<{ id: string }>(
        'INSERT INTO tenant_memberships (tenant_id, user_id, role_id) VALUES ($1, $2, $3) RETURNING id',
        [id, userId, role],
      );
      return row.id;
    };
    return { id, adminRole, deskRole, member };
  }
  const event = (
    tenantId: string,
    membershipId: string,
    over: Partial<TenantAuditEvent> = {},
  ): TenantAuditEvent => ({
    tenantId,
    action: 'membership.role_changed',
    actor: { kind: 'MEMBER', membershipId },
    target: { type: 'TENANT_MEMBERSHIP', id: membershipId },
    channel: 'CRM',
    ...over,
  });
  const logs = () => {
    const spies = (['warn', 'error'] as const).map((level) =>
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
    const config = {
      canonicalEmail: (value: string) => value.toLowerCase(),
      bcrypt: { concurrency: 1, queueSize: 4, waitMs: 1_000 },
      bcryptCost: 4,
      admission: { maxKeys: 8, maxInflight: 4, maxWaitMs: 1_000 },
      lockTimeoutMs: 200,
      incidents: { maxPending: 4, timeoutMs: 2_000 },
      clock,
    };
    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    module = await Test.createTestingModule({
      imports: [IdentityModule.register(config)],
    }).compile();
    life = module.get(SessionLifecycle);
    runner = new DrizzleTransactionRunner(
      observer.pool,
      new DrizzleTenantGuard(),
    );
    writer = new DrizzleSessionWriter(observer.pool, new DrizzleTenantGuard());
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    try {
      await module?.close();
      await observer.close();
      if (created) {
        await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
    } finally {
      await admin.close();
    }
  });

  describe('tenant events', () => {
    it('commits only structured tenant fields and attributes the member and operator', async () => {
      const a = await tenant();
      const membershipId = await a.member(await user());
      // Extra properties can still reach the adapter on a structurally typed object.
      const withRequestData = {
        ...event(a.id, membershipId),
        details: { password: 'SYNTHETIC_PASSWORD' },
        body: { email: 'ada@example.test' },
      };
      await runner.runInTenant(a.id, async (scope) => {
        await transactionOf(scope).execute(
          `UPDATE tenants SET name = 'Renamed' WHERE id = '${a.id}'`,
        );
        await tenantTrail.append(scope, withRequestData);
        await tenantTrail.append(
          scope,
          event(a.id, membershipId, {
            actor: { kind: 'OPERATOR', operator },
            target: { type: 'TENANT', id: a.id },
            action: 'tenant.ai_changed',
          }),
        );
      });

      const rows = await q<Record<string, unknown>>(
        'SELECT * FROM audit_events WHERE tenant_id = $1 ORDER BY action',
        [a.id],
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual({
        id: expect.any(String) as string,
        tenant_id: a.id,
        action: 'membership.role_changed',
        actor_kind: 'MEMBER',
        actor_membership_id: membershipId,
        operator_id: null,
        target_type: 'TENANT_MEMBERSHIP',
        target_id: membershipId,
        channel: 'CRM',
        occurred_at: expect.any(Date) as Date,
      });
      expect(rows[1]).toEqual({
        id: expect.any(String) as string,
        tenant_id: a.id,
        action: 'tenant.ai_changed',
        actor_kind: 'OPERATOR',
        actor_membership_id: null,
        operator_id: 'ops-primary-01',
        target_type: 'TENANT',
        target_id: a.id,
        channel: 'CRM',
        occurred_at: expect.any(Date) as Date,
      });
      expect(
        await count('tenants', "name = 'Renamed' AND id = $1", [a.id]),
      ).toBe(1);
    });

    it('rolls back both sides when the failure comes before or after the append', async () => {
      const a = await tenant();
      const membershipId = await a.member(await user());
      const change = (scope: Parameters<typeof transactionOf>[0]) =>
        transactionOf(scope).execute(
          `UPDATE tenants SET name = 'Changed' WHERE id = '${a.id}'`,
        );

      const after = await failureOf(
        runner.runInTenant(a.id, async (scope) => {
          await change(scope);
          await tenantTrail.append(scope, event(a.id, membershipId));
          throw new Error('command failed after the append');
        }),
      );
      const before = await failureOf(
        runner.runInTenant(a.id, async (scope) => {
          await change(scope);
          throw new Error('command failed before the append');
        }),
      );
      const rejected = await failureOf(
        runner.runInTenant(a.id, async (scope) => {
          await change(scope);
          await tenantTrail.append(
            scope,
            event(a.id, membershipId, { action: 'invalid action' }),
          );
        }),
      );

      expect(after).toMatchObject({
        message: 'command failed after the append',
      });
      expect(before).toMatchObject({
        message: 'command failed before the append',
      });
      expect(rejected).toBeInstanceOf(AuditRejectedError);
      expect(await count('audit_events', 'tenant_id = $1', [a.id])).toBe(0);
      expect(
        await count('tenants', "name = 'Changed' AND id = $1", [a.id]),
      ).toBe(0);
    });

    it('never accepts an actor, target or scope from another tenant', async () => {
      const a = await tenant();
      const b = await tenant();
      const own = await a.member(await user());
      const foreign = await b.member(await user());
      const [{ id: foreignService }] = await q<{ id: string }>(
        "INSERT INTO services (tenant_id, name, duration, price) VALUES ($1, 'Corte', 30, '10.00') RETURNING id",
        [b.id],
      );
      const attempts: [Partial<TenantAuditEvent>, string][] = [
        [{ target: { type: 'SERVICE', id: foreignService } }, 'target'],
        [{ actor: { kind: 'MEMBER', membershipId: foreign } }, 'actor'],
        [{ target: { type: 'TENANT_MEMBERSHIP', id: foreign } }, 'target'],
        [{ target: { type: 'ROLE', id: b.deskRole } }, 'target'],
        [{ target: { type: 'TENANT', id: b.id } }, 'target'],
        [{ target: { type: 'TENANT_MEMBERSHIP', id: 'not-a-uuid' } }, 'target'],
      ];
      for (const [over, reason] of attempts) {
        const failure = await failureOf(
          runner.runInTenant(a.id, (scope) =>
            tenantTrail.append(scope, event(a.id, own, over)),
          ),
        );
        expect(failure).toBeInstanceOf(AuditRejectedError);
        expect((failure as AuditRejectedError).reason).toBe(reason);
      }
      // A scope that guards tenant A cannot write an event of tenant B.
      const crossed = await failureOf(
        runner.runInTenant(a.id, (scope) =>
          tenantTrail.append(scope, event(b.id, foreign)),
        ),
      );
      expect(crossed).toBeInstanceOf(AuditStoreError);
      expect(
        await count('audit_events', 'tenant_id IN ($1, $2)', [a.id, b.id]),
      ).toBe(0);
    });

    it('keeps the actor historical and enforces the same-tenant foreign key', async () => {
      const a = await tenant();
      const b = await tenant();
      const member = await a.member(await user());
      await runner.runInTenant(a.id, (scope) =>
        tenantTrail.append(scope, event(a.id, member)),
      );
      await expect(
        q('DELETE FROM tenant_memberships WHERE id = $1', [member]),
      ).rejects.toMatchObject({ code: '23001' });
      await expect(
        q(
          "INSERT INTO audit_events (tenant_id, action, actor_kind, actor_membership_id, target_type, target_id) VALUES ($1, 'a.b', 'MEMBER', $2, 'TENANT', $1)",
          [b.id, member],
        ),
      ).rejects.toMatchObject({ code: '23503' });
      await expect(
        q(
          "INSERT INTO audit_events (tenant_id, action, actor_kind, target_type, target_id) VALUES ($1, 'a.b', 'MEMBER', 'TENANT', $1)",
          [b.id],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    });

    it('rejects raw inserts with a flexible payload in either audit table', async () => {
      const { id } = await tenant();
      const payload = JSON.stringify({ password: 'SYNTHETIC_PASSWORD' });
      await expect(
        q(
          "INSERT INTO audit_events (tenant_id, action, actor_kind, operator_id, target_type, target_id, details) VALUES ($1, 'tenant.ai_changed', 'OPERATOR', 'ops-primary-01', 'TENANT', $1, $2)",
          [id, payload],
        ),
      ).rejects.toMatchObject({ code: '42703' });
      await expect(
        q(
          "INSERT INTO instance_audit_events (action, operator_id, target_type, target_id, details) VALUES ('tenant.ai_changed', 'ops-primary-01', 'TENANT', $1, $2)",
          [id, payload],
        ),
      ).rejects.toMatchObject({ code: '42703' });
    });

    it('is append-only for every statement', async () => {
      const a = await tenant();
      const member = await a.member(await user());
      await runner.runInTenant(a.id, (scope) =>
        tenantTrail.append(scope, event(a.id, member)),
      );
      await writer.resetCredential({
        userId: await user(),
        credentialRef: 'synthetic-verifier-2',
        at: new Date(state.ms),
        audit: { action: 'user.credential_reset', operator },
      });
      for (const table of ['audit_events', 'instance_audit_events']) {
        for (const statement of [
          `UPDATE ${table} SET action = 'x.y'`,
          `DELETE FROM ${table}`,
          `TRUNCATE ${table}`,
        ]) {
          await expect(q(statement)).rejects.toMatchObject({ code: '23514' });
        }
      }
    });

    it('rejects an invalid event action without echoing or storing it', async () => {
      const a = await tenant();
      const member = await a.member(await user());
      const input = 'ada@example.test';
      await expect(
        runner.runInTenant(a.id, (scope) =>
          tenantTrail.append(scope, event(a.id, member, { action: input })),
        ),
      ).rejects.toThrow(new AuditRejectedError('action'));
      expect(await count('audit_events', 'tenant_id = $1', [a.id])).toBe(0);
    });
  });

  describe('instance operator records', () => {
    it('commits only structured instance fields and no tenant with the operator command', async () => {
      const userId = await user();
      const withRequestData = {
        action: 'user.credential_reset',
        operator,
        details: { password: 'SYNTHETIC_PASSWORD' },
        body: { email: 'ada@example.test' },
      };
      await expect(
        writer.resetCredential({
          userId,
          credentialRef: 'replacement-verifier',
          at: new Date(state.ms),
          audit: withRequestData,
        }),
      ).resolves.toBe('committed');
      await expect(
        writer.deactivate({
          userId,
          at: new Date(state.ms),
          audit: { action: 'user.deactivated', operator },
        }),
      ).resolves.toBe('committed');

      const rows = await q<Record<string, unknown>>(
        'SELECT * FROM instance_audit_events WHERE target_id = $1 ORDER BY action',
        [userId],
      );
      const fields = {
        id: expect.any(String) as string,
        operator_id: 'ops-primary-01',
        target_type: 'USER',
        target_id: userId,
        occurred_at: expect.any(Date) as Date,
      };
      expect(rows).toEqual([
        { ...fields, action: 'user.credential_reset' },
        { ...fields, action: 'user.deactivated' },
      ]);
      expect(
        await q('SELECT status FROM users WHERE id = $1', [userId]),
      ).toEqual([{ status: 'DISABLED' }]);
    });

    it('rolls the command back when the append fails, and writes nothing when the command is rejected', async () => {
      const userId = await user();
      const failure = await failureOf(
        writer.resetCredential({
          userId,
          credentialRef: 'must-not-persist',
          at: new Date(state.ms),
          audit: {
            action: 'invalid action',
            operator,
          },
        }),
      );
      expect(failure).toBeInstanceOf(SessionStoreError);
      expect(
        await q('SELECT credential_ref FROM users WHERE id = $1', [userId]),
      ).toEqual([{ credential_ref: 'synthetic-verifier' }]);

      await expect(
        writer.resetCredential({
          userId: randomUUID(),
          credentialRef: 'x',
          at: new Date(state.ms),
          audit: { action: 'user.credential_reset', operator },
        }),
      ).resolves.toBe('rejected');
      expect(
        await count('instance_audit_events', 'target_id = $1', [userId]),
      ).toBe(0);
    });

    it('rolls the append back when the command fails after it', async () => {
      const userId = await user();
      const failure = await failureOf(
        runTransaction(observer.pool, async (transaction) => {
          await instanceTrail.append(transaction, {
            action: 'user.deactivated',
            operator,
            target: { type: 'USER', id: userId },
          });
          throw new Error('command failed after the append');
        }),
      );
      expect(failure).toMatchObject({
        message: 'command failed after the append',
      });
      expect(
        await count('instance_audit_events', 'target_id = $1', [userId]),
      ).toBe(0);
      const missing = await failureOf(
        runTransaction(observer.pool, (transaction) =>
          instanceTrail.append(transaction, {
            action: 'user.deactivated',
            operator,
            target: { type: 'USER', id: randomUUID() },
          }),
        ),
      );
      expect(missing).toBeInstanceOf(AuditRejectedError);
    });
  });

  describe('login security incidents', () => {
    const store = () => new DrizzleLoginIncidentStore(observer.pool, 2_000);
    const episode = () => randomUUID().replaceAll('-', '');

    it('stores one row per episode, none for unknown accounts, and no email', async () => {
      const email = `${randomUUID()}@example.test`;
      const userId = await user(email);
      const first = episode();
      await store().record({ episodeId: first, canonicalEmail: email });
      await store().record({ episodeId: first, canonicalEmail: email });
      await store().record({
        episodeId: episode(),
        canonicalEmail: 'nobody@example.test',
      });
      expect(
        await count('login_security_incidents', 'user_id = $1', [userId]),
      ).toBe(1);
      expect(
        await count('login_security_incidents', 'episode_id = $1', [first]),
      ).toBe(1);
      const stored = JSON.stringify(
        await q('SELECT * FROM login_security_incidents'),
      );
      expect(stored).not.toContain('nobody@');
      expect(stored).not.toContain(email);
    });

    it('fails with a sanitized error when the store is unavailable', async () => {
      const email = `${randomUUID()}@example.test`;
      const closed = createDatabase(isolatedUrl.toString());
      await closed.close();
      const failure = await failureOf(
        new DrizzleLoginIncidentStore(closed.pool).record({
          episodeId: episode(),
          canonicalEmail: email,
        }),
      );
      expect(failure).toBeInstanceOf(SessionStoreError);
      expect(`${String(failure)} ${JSON.stringify(failure)}`).not.toContain(
        email,
      );
      expect((failure as SessionStoreError).cause).toBeUndefined();
    });

    it('projects only to an active Admin, for an affected active member', async () => {
      const t = await tenant();
      const other = await tenant();
      const [adminUser, otherAdmin, deskUser, affected, stranger] = [
        await user(),
        await user(),
        await user(),
        await user(),
        await user(),
      ];
      const adminMembership = await t.member(adminUser, t.adminRole);
      await t.member(otherAdmin, t.adminRole);
      await t.member(deskUser);
      const affectedMembership = await t.member(affected);
      await other.member(stranger, other.adminRole);
      const [{ email }] = await q<{ email: string }>(
        'SELECT email FROM users WHERE id = $1',
        [affected],
      );
      await store().record({ episodeId: episode(), canonicalEmail: email });
      const projection = new DrizzleLoginIncidentProjection(observer.db);

      const visible = await projection.visibleTo(t.id, adminUser);
      expect(visible).toEqual([
        {
          incidentId: expect.any(String) as string,
          membershipId: affectedMembership,
          occurredAt: expect.any(Date) as Date,
        },
      ]);
      expect(JSON.stringify(visible)).not.toContain(email);
      expect(await projection.visibleTo(t.id, deskUser)).toEqual([]);
      expect(await projection.visibleTo(t.id, stranger)).toEqual([]);
      expect(await projection.visibleTo(other.id, stranger)).toEqual([]);
      expect(await projection.visibleTo(t.id, randomUUID())).toEqual([]);

      const deactivate = (id: string) =>
        q(
          "UPDATE tenant_memberships SET status = 'DEACTIVATED', deactivated_at = now() WHERE id = $1",
          [id],
        );
      await deactivate(adminMembership);
      expect(await projection.visibleTo(t.id, adminUser)).toEqual([]);
      await deactivate(affectedMembership);
      expect(await projection.visibleTo(t.id, otherAdmin)).toEqual([]);
    });

    it('records an episode through the composed login without changing the answer', async () => {
      const known = `${randomUUID()}@example.test`;
      const unknown = `${randomUUID()}@example.test`;
      const knownId = await user(known);
      await q('UPDATE users SET credential_ref = $2 WHERE id = $1', [
        knownId,
        await hash(password, 4),
      ]);
      const diagnostics = logs();
      const thirty = async (email: string) => {
        const results: unknown[] = [];
        const wrongs = async (n: number) => {
          for (let i = 0; i < n; i++) {
            results.push(await life.signIn(email, 'wrong-password'));
          }
        };
        const start = state.ms;
        await wrongs(10);
        state.ms = start + 5 * MIN;
        await wrongs(10);
        state.ms += 15 * MIN;
        await wrongs(10);
        return results;
      };
      try {
        const knownResults = await thirty(known);
        state.ms += 2 * 24 * 60 * MIN;
        const unknownResults = await thirty(unknown);
        expect(knownResults).toEqual(unknownResults);
        for (let wait = 0; wait < 100; wait++) {
          if (
            (await count('login_security_incidents', 'user_id = $1', [
              knownId,
            ])) > 0
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(
          await count('login_security_incidents', 'user_id = $1', [knownId]),
        ).toBe(1);
        expect(await count('login_security_incidents')).toBeGreaterThanOrEqual(
          1,
        );
        expect(diagnostics.text()).not.toContain(known);
        expect(diagnostics.text()).not.toContain(unknown);
      } finally {
        diagnostics.restore();
      }
    }, 60_000);
  });
});
