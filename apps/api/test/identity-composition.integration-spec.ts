import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@agendoxa/database';
import { type ArgumentsHost, Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  SessionStoreError,
  storeFailure,
} from '../src/modules/identity/adapters/out/persistence/session-store-error.js';
import {
  SESSION_VIEW_READER,
  type SessionViewReader,
} from '../src/modules/identity/application/ports.js';
import { SessionLifecycle } from '../src/modules/identity/application/session-lifecycle.js';
import { IdentityModule } from '../src/modules/identity/index.js';
import { ProblemDetailsFilter } from '../src/platform/http/problem-details.filter.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_composition_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrationsFolder = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);
const email = 'synthetic@example.test';
const password = 'synthetic-password';

describe('composed identity module on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  const observer = createDatabase(isolatedUrl.toString());
  const userId = randomUUID();
  const state = { ms: Date.UTC(2030, 0, 1) };
  let created = false;
  let module: TestingModule | undefined;
  let life: SessionLifecycle;
  const config = {
    canonicalEmail: (value: string) => value.toLowerCase(),
    bcrypt: { concurrency: 1, queueSize: 4, waitMs: 1_000 },
    bcryptCost: 4,
    admission: { maxKeys: 8, maxInflight: 4, maxWaitMs: 1_000 },
    lockTimeoutMs: 200,
    clock: { now: () => new Date(state.ms) },
  };

  const signIn = async () => {
    // Upper case proves the injected canonicalizer is the one used.
    const result = await life.signIn(email.toUpperCase(), password);
    if (result.kind !== 'authenticated') throw new Error(result.kind);
    return result;
  };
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
    await observer.pool.query(
      "INSERT INTO users (id, email, full_name, credential_ref) VALUES ($1, $2, 'Synthetic person', $3)",
      [userId, email, await hash(password, 4)],
    );
    vi.stubEnv('DATABASE_URL', isolatedUrl.toString());
    module = await Test.createTestingModule({
      imports: [IdentityModule.register(config)],
    }).compile();
    life = module.get(SessionLifecycle);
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

  it('signs in, shows and ends sessions, with the tenant ports bound', async () => {
    const tenantId = randomUUID();
    await observer.pool.query(
      "INSERT INTO tenants (id, name, slug, timezone, currency) VALUES ($1, 'Synthetic', 'synthetic', 'America/Argentina/Buenos_Aires', 'ARS')",
      [tenantId],
    );
    await observer.pool.query(
      `WITH role AS (INSERT INTO roles (tenant_id, name) VALUES ($1, 'Desk') RETURNING id)
       INSERT INTO tenant_memberships (tenant_id, user_id, role_id) SELECT $1, $2, id FROM role`,
      [tenantId, userId],
    );
    const session = await signIn();

    await expect(life.resolve(session.token)).resolves.toMatchObject({
      kind: 'active',
      userId,
    });
    const view = module!.get<SessionViewReader>(SESSION_VIEW_READER);
    await expect(view.findActive(userId)).resolves.toMatchObject({
      memberships: [{ tenantId, tenantName: 'Synthetic' }],
    });
    await expect(life.signOut(session.token)).resolves.toEqual({
      kind: 'revoked',
    });
    // Takes the injected tenant guard.
    await expect(life.deactivate(userId)).resolves.toEqual({
      kind: 'deactivated',
    });
    await observer.pool.query("UPDATE users SET status = 'ACTIVE'");
  });

  it('reports contention and failed reads without SQL or session data', async () => {
    const session = await signIn();
    const log = logs();
    const holder = await observer.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM users FOR UPDATE');
      await expect(life.signIn(email, password)).resolves.toEqual({
        kind: 'unavailable',
      });
      await holder.query('ROLLBACK');

      await holder.query('ALTER TABLE user_sessions RENAME TO hidden');
      await expect(life.resolve(session.token)).resolves.toEqual({
        kind: 'unavailable',
      });
      await holder.query('ALTER TABLE hidden RENAME TO user_sessions');

      await holder.query('ALTER TABLE tenant_memberships RENAME TO hidden');
      const view = module!.get<SessionViewReader>(SESSION_VIEW_READER);
      const failure = await view.findActive(userId).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(SessionStoreError);
      expect((failure as Error).cause).toBeUndefined();
      const response = {
        status: vi.fn().mockReturnThis(),
        setHeader: vi.fn().mockReturnThis(),
        type: vi.fn().mockReturnThis(),
        send: vi.fn(),
      };
      new ProblemDetailsFilter().catch(failure, {
        switchToHttp: () => ({
          getRequest: () => ({ header: () => undefined }),
          getResponse: () => response,
        }),
      } as unknown as ArgumentsHost);
      expect(response.status).toHaveBeenCalledWith(503);
      await holder.query('ALTER TABLE hidden RENAME TO tenant_memberships');

      expect(log.text()).toContain('contention in issue (SQLSTATE 55P03)');
      expect(log.text()).toContain('in findByDigest (SQLSTATE 42P01)');
      expect(log.text()).toContain('in findActive (SQLSTATE 42P01)');
      for (const secret of [email, userId, session.token, 'select', '$2']) {
        expect(log.text()).not.toContain(secret);
      }
    } finally {
      holder.release(true);
      log.restore();
    }
    // A SQLSTATE needs both `severity` and five characters.
    for (const fields of [
      { code: 'EPIPE' },
      { code: 'EPERM' },
      { code: 'ECONNRESET', severity: 'ERROR' },
    ]) {
      const failure = storeFailure(Object.assign(new Error('write'), fields));
      expect(failure.sqlState).toBeNull();
    }
  });

  it('refuses limits that would not bound anything', () => {
    const register = (bcrypt: object, admission: object = {}) =>
      IdentityModule.register({
        ...config,
        bcrypt: { ...config.bcrypt, ...bcrypt },
        admission: { ...config.admission, ...admission },
      });
    for (const value of [Number.NaN, Infinity, -1, 1.5, 2 ** 53]) {
      for (const key of Object.keys(config.bcrypt)) {
        expect(() => register({ [key]: value })).toThrow(key);
      }
      for (const key of Object.keys(config.admission)) {
        expect(() => register({}, { [key]: value })).toThrow(key);
      }
    }
    // Zero is only a choice for the queue.
    expect(() => register({ queueSize: 0 })).not.toThrow();
    for (const key of ['concurrency', 'waitMs']) {
      expect(() => register({ [key]: 0 })).toThrow(key);
    }
    for (const key of Object.keys(config.admission)) {
      expect(() => register({}, { [key]: 0 })).toThrow(key);
    }
    expect(() => register({ waitMs: 2 ** 31 })).toThrow('waitMs');
    expect(() => register({}, { maxWaitMs: 2 ** 31 })).toThrow('maxWaitMs');
  });

  it('checks the PostgreSQL lock timeout range at registration', () => {
    const register = (lockTimeoutMs: number) =>
      IdentityModule.register({ ...config, lockTimeoutMs });

    expect(() => register(2_147_483_647)).not.toThrow();
    expect(() => register(2_147_483_648)).toThrow('lockTimeoutMs');
    expect(() => register(0)).toThrow('lockTimeoutMs');
  });

  it('keeps login and reauthentication apart and records no incident', async () => {
    const session = await signIn();
    const actor = { userId, sessionToken: session.token };
    const log = logs();
    const fail = async () => {
      for (let index = 0; index < 10; index += 1) {
        await life.signIn(email, 'wrong');
      }
    };
    try {
      await fail();
      await expect(life.signIn(email, password)).resolves.toEqual({
        kind: 'throttled',
        retryAfterSeconds: 300,
      });
      await expect(life.closeOthers(actor, password)).resolves.toEqual({
        kind: 'closed',
      });
      state.ms += 5 * 60_000;
      await fail();
      state.ms += 15 * 60_000;
      expect(log.text()).toBe('');
      await fail();
      expect(log.text()).toBe('Login security incident was not recorded');
    } finally {
      log.restore();
    }
  });
});
