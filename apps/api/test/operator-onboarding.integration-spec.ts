import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import { Test, type TestingModule } from '@nestjs/testing';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DrizzleLoginIncidentStore } from '../src/modules/identity/adapters/out/persistence/drizzle-login-incidents.js';
import { DrizzleOnboardingStore } from '../src/modules/identity/adapters/out/persistence/drizzle-onboarding-store.js';
import { DrizzleSessionWriter } from '../src/modules/identity/adapters/out/persistence/drizzle-session-writer.js';
import { OperatorOnboarding } from '../src/modules/identity/application/operator-onboarding.js';
import { PasswordVerifier } from '../src/modules/identity/application/password-verifier.js';
import { SessionLifecycle } from '../src/modules/identity/application/session-lifecycle.js';
import { IdentityModule } from '../src/modules/identity/index.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  AuditStoreError,
  verifiedOperator,
  type DrizzleInstanceAuditTrail,
  type TenantAuditTrail,
} from '../src/platform/audit/index.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_onboard_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);
const operator = verifiedOperator('ops-primary-01');
const password = 'synthetic-password-1';

const slug = () => `biz-${randomUUID().slice(0, 8)}`;
const business = (over: Record<string, string> = {}) => ({
  name: 'Synthetic business',
  slug: slug(),
  timezone: 'America/Argentina/Buenos_Aires',
  currency: 'ARS',
  ...over,
});
const failing: TenantAuditTrail & DrizzleInstanceAuditTrail = {
  append: () => Promise.reject(new AuditStoreError('XX000')),
};

describe('operator onboarding on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const guard = new DrizzleTenantGuard();
  let created = false;
  let module: TestingModule | undefined;
  let onboarding: OperatorOnboarding;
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
  const email = (tag = 'person') =>
    `${tag}-${randomUUID().slice(0, 8)}@Example.Test`;
  const newAdmin = (address: string, pass = password) =>
    ({
      kind: 'new',
      email: address,
      fullName: 'Synthetic Person',
      password: pass,
    }) as const;
  const brokenAudit = (tenant: boolean) =>
    new OperatorOnboarding(
      new DrizzleOnboardingStore(
        observer.pool,
        guard,
        2_000,
        tenant ? failing : undefined,
        tenant ? undefined : failing,
      ),
      passwords,
    );

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(observer.db, { migrationsFolder });
    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    module = await Test.createTestingModule({
      imports: [
        IdentityModule.register({
          bcrypt: { concurrency: 2, queueSize: 8, waitMs: 5_000 },
          bcryptCost: 4,
          admission: { maxKeys: 8, maxInflight: 4, maxWaitMs: 1_000 },
          lockTimeoutMs: 1_000,
        }),
      ],
    }).compile();
    onboarding = module.get(OperatorOnboarding);
    life = module.get(SessionLifecycle);
    passwords = module.get(PasswordVerifier);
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

  it('bootstraps the business, calendar and first Admin atomically and leaves one calendar on retry', async () => {
    const typed = email('IDA');
    const input = {
      business: business(),
      admin: newAdmin(typed),
    };
    const result = await onboarding.bootstrapBusiness(operator, input);
    expect(result).toMatchObject({ kind: 'created' });
    if (result.kind !== 'created') return;

    const calendars = () =>
      q<{
        id: string;
        scope: string;
        resource_id: string | null;
        archived_at: string | null;
      }>(
        'SELECT id, scope, resource_id, archived_at FROM availability_calendars WHERE tenant_id = $1',
        [result.tenantId],
      );
    const original = await calendars();
    expect(original).toEqual([
      {
        id: expect.any(String),
        scope: 'TENANT',
        resource_id: null,
        archived_at: null,
      },
    ]);
    expect(
      await count('availability_rules', 'tenant_id = $1', [result.tenantId]),
    ).toBe(0);
    expect(await onboarding.bootstrapBusiness(operator, input)).toEqual({
      kind: 'slug_taken',
    });
    expect(await calendars()).toEqual(original);

    const [user] = await q<{ email: string; credential_ref: string }>(
      'SELECT email, credential_ref FROM users WHERE id = $1',
      [result.userId],
    );
    expect(user.email).toBe(typed.toLowerCase());
    expect(user.credential_ref).toMatch(/^\$2[ab]\$04\$/);
    const [role] = await q<Record<string, unknown>>(
      'SELECT system_key, is_protected, is_active FROM roles WHERE tenant_id = $1',
      [result.tenantId],
    );
    expect(role).toEqual({
      system_key: 'ADMIN',
      is_protected: true,
      is_active: true,
    });
    expect(
      await count(
        'tenant_memberships',
        "id = $1 AND user_id = $2 AND status = 'ACTIVE'",
        [result.membershipId, result.userId],
      ),
    ).toBe(1);
    const tenantEvents = await q<Record<string, unknown>>(
      'SELECT action, actor_kind, operator_id, target_type, target_id FROM audit_events WHERE tenant_id = $1 ORDER BY action',
      [result.tenantId],
    );
    expect(tenantEvents).toEqual([
      {
        action: 'membership.created',
        actor_kind: 'OPERATOR',
        operator_id: 'ops-primary-01',
        target_type: 'TENANT_MEMBERSHIP',
        target_id: result.membershipId,
      },
      {
        action: 'tenant.created',
        actor_kind: 'OPERATOR',
        operator_id: 'ops-primary-01',
        target_type: 'TENANT',
        target_id: result.tenantId,
      },
    ]);
    expect(
      await count(
        'instance_audit_events',
        "action = 'user.created' AND target_id = $1 AND operator_id = 'ops-primary-01'",
        [result.userId],
      ),
    ).toBe(1);

    for (const attempt of [typed, typed.toLowerCase(), typed.toUpperCase()]) {
      const login = await life.signIn(attempt, password);
      expect(login).toMatchObject({
        kind: 'authenticated',
        userId: result.userId,
      });
    }
    expect(await life.signIn(typed, `${password}x`)).toMatchObject({
      kind: 'invalid_credentials',
    });
  });

  it('creates a standalone user with an instance audit record and a usable login', async () => {
    const typed = email('Solo');
    const result = await onboarding.createUser(operator, newAdmin(typed));
    expect(result).toMatchObject({ kind: 'created' });
    if (result.kind !== 'created') return;
    expect(
      await count(
        'instance_audit_events',
        "action = 'user.created' AND target_type = 'USER' AND target_id = $1",
        [result.userId],
      ),
    ).toBe(1);
    expect(
      await count('tenant_memberships', 'user_id = $1', [result.userId]),
    ).toBe(0);
    expect(await life.signIn(typed.toUpperCase(), password)).toMatchObject({
      kind: 'authenticated',
    });
  });

  it('rolls everything back when an audit append fails, and never reports success', async () => {
    const before = {
      users: await count('users'),
      tenants: await count('tenants'),
      calendars: await count('availability_calendars'),
      roles: await count('roles'),
      memberships: await count('tenant_memberships'),
      events: await count('audit_events'),
      instance: await count('instance_audit_events'),
    };
    const failures = await Promise.allSettled([
      brokenAudit(true).bootstrapBusiness(operator, {
        business: business(),
        admin: newAdmin(email()),
      }),
      brokenAudit(false).bootstrapBusiness(operator, {
        business: business(),
        admin: newAdmin(email()),
      }),
      brokenAudit(false).createUser(operator, newAdmin(email())),
    ]);
    for (const outcome of failures) {
      expect(outcome.status).toBe('rejected');
      expect((outcome as PromiseRejectedResult).reason).toBeInstanceOf(
        AuditStoreError,
      );
    }
    expect({
      users: await count('users'),
      tenants: await count('tenants'),
      calendars: await count('availability_calendars'),
      roles: await count('roles'),
      memberships: await count('tenant_memberships'),
      events: await count('audit_events'),
      instance: await count('instance_audit_events'),
    }).toEqual(before);
  });

  it('refuses duplicate email (any case) and duplicate slug without writes, links or credential changes', async () => {
    const typed = email('Dup');
    const first = await onboarding.createUser(operator, newAdmin(typed));
    if (first.kind !== 'created') throw new Error('setup');
    const [seed] = await q<{ credential_ref: string }>(
      'SELECT credential_ref FROM users WHERE id = $1',
      [first.userId],
    );
    const before = {
      tenants: await count('tenants'),
      users: await count('users'),
    };

    const sameEmail = await onboarding.bootstrapBusiness(operator, {
      business: business(),
      admin: newAdmin(typed.toUpperCase(), 'another-password'),
    });
    expect(sameEmail).toEqual({ kind: 'email_taken' });
    expect(
      await onboarding.createUser(operator, newAdmin(typed.toLowerCase())),
    ).toEqual({ kind: 'email_taken' });

    const taken = business();
    expect(
      await onboarding.bootstrapBusiness(operator, {
        business: taken,
        admin: newAdmin(email()),
      }),
    ).toMatchObject({ kind: 'created' });
    const users = await count('users');
    expect(
      await onboarding.bootstrapBusiness(operator, {
        business: taken,
        admin: newAdmin(email()),
      }),
    ).toEqual({ kind: 'slug_taken' });

    expect(await count('users')).toBe(users);
    expect(await count('tenants')).toBe(before.tenants + 1);
    expect(
      await count('tenant_memberships', 'user_id = $1', [first.userId]),
    ).toBe(0);
    const [after] = await q<{ credential_ref: string }>(
      'SELECT credential_ref FROM users WHERE id = $1',
      [first.userId],
    );
    expect(after.credential_ref).toBe(seed.credential_ref);
    expect(await life.signIn(typed, password)).toMatchObject({
      kind: 'authenticated',
    });
  });

  it('lets PostgreSQL pick one winner for concurrent same-email creations', async () => {
    const typed = email('Race');
    const settled = await Promise.all(
      [typed, typed.toLowerCase(), typed.toUpperCase()].map((address) =>
        onboarding.bootstrapBusiness(operator, {
          business: business(),
          admin: newAdmin(address),
        }),
      ),
    );
    expect(settled.filter((r) => r.kind === 'created')).toHaveLength(1);
    expect(settled.filter((r) => r.kind === 'email_taken')).toHaveLength(2);
    expect(
      await count('users', 'lower(email COLLATE "C") = $1', [
        typed.toLowerCase(),
      ]),
    ).toBe(1);
    // The losers' tenants rolled back with them.
    expect(
      await count(
        'tenants',
        'id IN (SELECT tenant_id FROM tenant_memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email COLLATE "C") = $1)',
        [typed.toLowerCase()],
      ),
    ).toBe(1);
  });

  it('links an existing active account only by explicit user ID, keeping credential and status', async () => {
    const typed = email('Linked');
    const account = await onboarding.createUser(operator, newAdmin(typed));
    if (account.kind !== 'created') throw new Error('setup');
    const [seed] = await q<Record<string, unknown>>(
      'SELECT credential_ref, status, updated_at FROM users WHERE id = $1',
      [account.userId],
    );
    const instanceBefore = await count('instance_audit_events');

    const result = await onboarding.bootstrapBusiness(operator, {
      business: business(),
      admin: { kind: 'existing', userId: account.userId },
    });
    expect(result).toMatchObject({ kind: 'created', userId: account.userId });
    if (result.kind !== 'created') return;
    expect(
      await count(
        'availability_calendars',
        "tenant_id = $1 AND scope = 'TENANT' AND resource_id IS NULL",
        [result.tenantId],
      ),
    ).toBe(1);
    const [after] = await q<Record<string, unknown>>(
      'SELECT credential_ref, status, updated_at FROM users WHERE id = $1',
      [account.userId],
    );
    expect(after).toEqual(seed);
    // No user change: only tenant records were added.
    expect(await count('instance_audit_events')).toBe(instanceBefore);
    expect(
      await count('audit_events', 'tenant_id = $1', [result.tenantId]),
    ).toBe(2);
    expect(await life.signIn(typed, password)).toMatchObject({
      kind: 'authenticated',
    });
  });

  it('refuses a disabled, unknown or malformed existing account without creating the business', async () => {
    const account = await onboarding.createUser(
      operator,
      newAdmin(email('Off')),
    );
    if (account.kind !== 'created') throw new Error('setup');
    await q("UPDATE users SET status = 'DISABLED' WHERE id = $1", [
      account.userId,
    ]);
    const tenants = await count('tenants');
    for (const userId of [account.userId, randomUUID()]) {
      expect(
        await onboarding.bootstrapBusiness(operator, {
          business: business(),
          admin: { kind: 'existing', userId },
        }),
      ).toEqual({ kind: 'user_unavailable' });
    }
    expect(
      await onboarding.bootstrapBusiness(operator, {
        business: business(),
        admin: { kind: 'existing', userId: 'not-a-uuid' },
      }),
    ).toEqual({ kind: 'invalid', field: 'userId' });
    expect(await count('tenants')).toBe(tenants);
  });

  it('serializes an existing-user link behind a concurrent deactivation', async () => {
    const account = await onboarding.createUser(
      operator,
      newAdmin(email('Race2')),
    );
    if (account.kind !== 'created') throw new Error('setup');
    const holder = await observer.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [
        account.userId,
      ]);
      const link = onboarding.bootstrapBusiness(operator, {
        business: business(),
        admin: { kind: 'existing', userId: account.userId },
      });
      await holder.query("UPDATE users SET status = 'DISABLED' WHERE id = $1", [
        account.userId,
      ]);
      await holder.query('COMMIT');
      // The link waited for the user lock, then saw the committed state.
      expect(await link).toEqual({ kind: 'user_unavailable' });
    } finally {
      holder.release();
    }
    expect(
      await count('tenant_memberships', 'user_id = $1', [account.userId]),
    ).toBe(0);
  });

  it('validates input before any write and never alters the password', async () => {
    const users = await count('users');
    const bad = (admin: ReturnType<typeof newAdmin>, over = {}) =>
      onboarding.bootstrapBusiness(operator, {
        business: business(over),
        admin,
      });
    expect(await bad(newAdmin('not-an-email'))).toEqual({
      kind: 'invalid',
      field: 'email',
    });
    expect(await bad(newAdmin(`${'a'.repeat(250)}@x.co`))).toEqual({
      kind: 'invalid',
      field: 'email',
    });
    expect(await bad(newAdmin(email(), 'é'.repeat(37)))).toEqual({
      kind: 'invalid',
      field: 'password',
    });
    expect(await bad(newAdmin(email(), ''))).toEqual({
      kind: 'invalid',
      field: 'password',
    });
    expect(await bad(newAdmin(email()), { slug: 'Bad Slug' })).toEqual({
      kind: 'invalid',
      field: 'slug',
    });
    expect(await bad(newAdmin(email()), { currency: 'ars' })).toEqual({
      kind: 'invalid',
      field: 'currency',
    });
    expect(await bad(newAdmin(email()), { timezone: 'Mars/Base' })).toEqual({
      kind: 'invalid',
      field: 'timezone',
    });
    expect(await count('users')).toBe(users);
    // Surrounding spaces are part of the password: it is not trimmed.
    const typed = email('Spaces');
    const padded = await onboarding.createUser(
      operator,
      newAdmin(typed, ' pad word '),
    );
    expect(padded).toMatchObject({ kind: 'created' });
    expect(await life.signIn(typed, 'pad word')).toMatchObject({
      kind: 'invalid_credentials',
    });
    expect(await life.signIn(typed, ' pad word ')).toMatchObject({
      kind: 'authenticated',
    });
  });

  it('uses the same ASCII fold for legacy login, incident attribution and alias collisions without rewriting the row', async () => {
    const legacy = `Legacy-I-${randomUUID().slice(0, 8)}@Example.Test`;
    const canonicalEmail = legacy.toLowerCase();
    const verifier = await passwords.hash('legacy-password');
    if (!verifier.ok) throw new Error('setup');
    const [{ id }] = await q<{ id: string }>(
      "INSERT INTO users (email, full_name, credential_ref) VALUES ($1, 'Legacy', $2) RETURNING id",
      [legacy, verifier.verifier],
    );
    // Lookup, login and the stored text of the legacy row.
    expect(await life.signIn(canonicalEmail, 'legacy-password')).toMatchObject({
      kind: 'authenticated',
      userId: id,
    });
    expect(await q('SELECT email FROM users WHERE id = $1', [id])).toEqual([
      { email: legacy },
    ]);
    const episodeId = randomUUID().replaceAll('-', '');
    await new DrizzleLoginIncidentStore(observer.pool).record({
      canonicalEmail,
      episodeId,
    });
    expect(
      await q(
        'SELECT user_id FROM login_security_incidents WHERE episode_id = $1',
        [episodeId],
      ),
    ).toEqual([{ user_id: id }]);
    // No writer, canonical or raw, may add an alias.
    expect(
      await onboarding.createUser(operator, newAdmin(canonicalEmail)),
    ).toEqual({ kind: 'email_taken' });
    await expect(
      q("INSERT INTO users (email, full_name) VALUES ($1, 'Alias')", [
        canonicalEmail,
      ]),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'users_email_lower_key',
    });
    // A sessions writer that deactivates the legacy user keeps its text.
    const writer = new DrizzleSessionWriter(observer.pool, guard);
    await writer.deactivate({ userId: id, at: new Date() });
    expect(await q('SELECT email FROM users WHERE id = $1', [id])).toEqual([
      { email: legacy },
    ]);
  });

  it('stops the email migration on existing collisions without naming or rewriting anything', async () => {
    const sql = readFileSync(
      `${migrationsFolder}/0013_users-email-case-insensitive.sql`,
      'utf8',
    )
      .split('--> statement-breakpoint')
      .map((part) => part.trim());
    const tag = randomUUID().slice(0, 8);
    const canonicalEmail = `clash-i-${tag}@example.test`;
    await q('DROP INDEX users_email_lower_key');
    await q(
      "INSERT INTO users (email, full_name) VALUES ($1, 'A'), ($2, 'B')",
      [`Clash-I-${tag}@Example.Test`, canonicalEmail],
    );
    const failure = await q(sql[0]).then(
      () => undefined,
      (error: unknown) => error as { code?: string; message: string },
    );
    expect(failure?.code).toBe('23505');
    expect(failure?.message).not.toContain(tag);
    expect(
      await count('users', 'lower(email COLLATE "C") = $1', [canonicalEmail]),
    ).toBe(2);
    // Once the operator resolves it by hand, the migration completes.
    await q('DELETE FROM users WHERE email = $1', [canonicalEmail]);
    for (const statement of sql) await q(statement);
    await expect(
      q("INSERT INTO users (email, full_name) VALUES ($1, 'C')", [
        canonicalEmail.toUpperCase(),
      ]),
    ).rejects.toMatchObject({ code: '23505' });
  });
});
