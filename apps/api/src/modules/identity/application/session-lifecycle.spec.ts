import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SESSION_ABSOLUTE_LIFETIME_SECONDS } from '@agendoxa/shared';
import { AdmissionLimiter } from './admission-limiter.js';
import { AuthenticationCore } from './authentication-core.js';
import { createPasswordVerifier } from './password-verifier.js';
import type {
  Account,
  Clock,
  PasswordHasher,
  SessionInsert,
  SessionLifecycleStore,
  StoredSession,
  UserDirectory,
} from './ports.js';
import {
  commitAllowsIssue,
  SessionLifecycle,
  type SignInSessionResult,
} from './session-lifecycle.js';

const REAL = `$2b$12$${'r'.repeat(22)}${'h'.repeat(31)}`;
const OTHER = `$2b$12$${'b'.repeat(22)}${'h'.repeat(31)}`;
const LIFE = SESSION_ABSOLUTE_LIFETIME_SECONDS * 1000;
const DAY = 86_400_000;
const BAD = { kind: 'invalid_credentials' as const };
const DOWN = { kind: 'unavailable' };
const INVALID = { kind: 'invalid' };

function account(patch: Partial<Account> = {}): Account {
  return {
    userId: 'user-1',
    canonicalEmail: 'ada@example.com',
    active: true,
    credentialRef: REAL,
    ...patch,
  };
}

class Directory implements UserDirectory {
  fail = false;
  readonly ids: string[] = [];
  constructor(private readonly accounts: Account[]) {}
  findByCanonicalEmail(email: string) {
    return this.one((row) => row.canonicalEmail === email);
  }
  findById(userId: string) {
    this.ids.push(userId);
    return this.one((row) => row.userId === userId);
  }
  private one(match: (row: Account) => boolean) {
    if (this.fail) return Promise.reject(new Error('read'));
    return Promise.resolve(this.accounts.find(match) ?? null);
  }
}

class Hasher implements PasswordHasher {
  readonly matches = new Map<string, string>([
    [REAL, 'secret'],
    [OTHER, 'secret'],
  ]);
  private n = 0;
  hash(password: string, cost: number) {
    this.n += 1;
    const body = `${String(this.n).padStart(22, '0')}${'a'.repeat(31)}`;
    const verifier = `$2b$${String(cost).padStart(2, '0')}$${body}`;
    this.matches.set(verifier, password);
    return Promise.resolve(verifier);
  }
  compare(password: string, hash: string) {
    return Promise.resolve(this.matches.get(hash) === password);
  }
}

class MemorySessions implements SessionLifecycleStore {
  readonly sessions: StoredSession[] = [];
  readonly attempts: string[] = [];
  readonly snapshots: string[] = [];
  fault = false;
  pause = false;
  drift: (Partial<Account> & { userId: string }) | null = null;
  failRead = false;
  failRevoke = false;
  entered: (() => void) | null = null;
  private resume: (() => void) | null = null;
  private tails = new Map<string, Promise<void>>();
  constructor(private readonly accounts: Account[]) {}

  issue(input: {
    userId: string;
    verifiedSnapshot: string;
    session: SessionInsert;
  }) {
    return this.lock(input.userId, async () => {
      this.attempts.push('issue');
      if (this.pause) {
        this.pause = false;
        await new Promise<void>((resolve) => {
          this.resume = resolve;
          this.entered?.();
        });
      }
      this.snapshots.push(input.verifiedSnapshot);
      const stored = this.accounts.find((row) => row.userId === input.userId);
      const seen =
        stored && this.drift?.userId === input.userId
          ? { ...stored, ...this.drift }
          : (stored ?? null);
      if (!commitAllowsIssue(seen, input.verifiedSnapshot)) {
        return 'rejected' as const;
      }
      if (this.fault) {
        this.fault = false;
        throw new Error('rollback');
      }
      this.sessions.push({
        ...input.session,
        userId: input.userId,
        revokedAt: null,
      });
      return 'committed' as const;
    });
  }

  findByDigest(tokenDigest: string) {
    if (this.failRead) return Promise.reject(new Error('read'));
    return Promise.resolve(this.byDigest(tokenDigest));
  }

  revokePresented(tokenDigest: string, clock: Clock) {
    const row = this.byDigest(tokenDigest);
    if (!row) return Promise.resolve(false);
    return this.lock(row.userId, async () => {
      if (this.failRevoke) {
        this.failRevoke = false;
        throw new Error('revoke');
      }
      const current = this.byDigest(tokenDigest);
      const at = clock.now();
      if (!current || current.revokedAt || current.expiresAt <= at)
        return false;
      current.revokedAt = at;
      return true;
    });
  }

  release() {
    this.resume?.();
  }

  private byDigest(digest: string) {
    return this.sessions.find((row) => row.tokenDigest === digest) ?? null;
  }

  private lock<T>(userId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(userId) ?? Promise.resolve();
    const run = previous.then(work, work);
    this.tails.set(
      userId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }
}

function within<T>(promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('user lock was global')),
      200,
    );
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function open(bytes?: (size: number) => Buffer) {
  const accounts = [
    account(),
    account({
      userId: 'user-2',
      canonicalEmail: 'bea@example.com',
      credentialRef: OTHER,
    }),
    account({
      userId: 'off',
      canonicalEmail: 'off@example.com',
      active: false,
    }),
  ];
  const users = new Directory(accounts);
  const store = new MemorySessions(accounts);
  const state = { ms: Date.UTC(2026, 0, 1) };
  const clock = { now: () => new Date(state.ms) };
  const drawn: number[] = [];
  const limits = { concurrency: 4, queueSize: 4, waitMs: 50 };
  const life = new SessionLifecycle({
    auth: new AuthenticationCore({
      users,
      passwords: await createPasswordVerifier(new Hasher(), limits),
      admission: new AdmissionLimiter(clock, 8, 8, 1_000),
      incidents: { record() {} },
      log: { securityIncidentFailed() {} },
      canonicalEmail: (email) => email.trim().toLowerCase(),
      maxIncidents: 1,
    }),
    users,
    sessions: store,
    clock,
    bytes:
      bytes ??
      ((size) => {
        drawn.push(size);
        return Buffer.alloc(size, drawn.length);
      }),
  });
  return { accounts, users, store, state, life, drawn };
}

type Env = Awaited<ReturnType<typeof open>>;
const shot = (env: Env) =>
  JSON.stringify({ accounts: env.accounts, sessions: env.store.sessions });
const digestOf = (token: string) =>
  createHash('sha256').update(Buffer.from(token, 'base64url')).digest('hex');
const live = (env: Env, userId: string) =>
  env.store.sessions.filter((row) => row.userId === userId && !row.revokedAt);

async function issued(env: Env, email = 'ada@example.com') {
  const result = await env.life.signIn(email, 'secret');
  if (result.kind !== 'authenticated') throw new Error(result.kind);
  return result;
}

function row(env: Env, token: string) {
  const found = env.store.sessions.find(
    (item) => item.tokenDigest === digestOf(token),
  );
  if (!found) throw new Error('missing session');
  return found;
}

async function holds(env: Env, run: () => Promise<unknown>, want: unknown) {
  const before = shot(env);
  expect(await run()).toEqual(want);
  expect(shot(env)).toBe(before);
}

describe('current session lifecycle', () => {
  it('issues one digest after admission, or rolls the insert back', async () => {
    const denied = await open();
    const rows: Array<[string, string, SignInSessionResult]> = [
      ['ada@example.com', 'wrong', BAD],
      ['off@example.com', 'secret', BAD],
      ['missing@example.com', 'secret', BAD],
      ['ada@example.com', 'x'.repeat(73), { kind: 'validation' }],
    ];
    for (const [email, password, want] of rows) {
      expect(await denied.life.signIn(email, password)).toEqual(want);
    }
    denied.users.fail = true;
    expect(await denied.life.signIn('ada@example.com', 'secret')).toEqual(DOWN);
    denied.users.fail = false;
    for (let index = 0; index < 9; index += 1) {
      expect(await denied.life.signIn('ada@example.com', 'wrong')).toEqual(BAD);
    }
    expect(await denied.life.signIn('ada@example.com', 'secret')).toMatchObject(
      {
        kind: 'throttled',
        retryAfterSeconds: 300,
      },
    );
    expect(denied.store.attempts).toEqual([]);
    expect(denied.store.sessions).toHaveLength(0);
    expect(denied.users.ids).toEqual([]);

    const env = await open();
    const first = await issued(env, ' Ada@Example.com ');
    expect(env.drawn).toEqual([32, 32]);
    expect(first.token).toBe(Buffer.alloc(32, 1).toString('base64url'));
    expect(first.csrfToken).toBe(Buffer.alloc(32, 2).toString('base64url'));
    expect(first.userId).toBe('user-1');
    expect(first.csrfToken).not.toBe(first.token);
    const stored = env.store.sessions[0];
    expect(stored?.userId).toBe('user-1');
    expect(stored?.tokenDigest).toBe(digestOf(first.token));
    expect(stored?.csrfToken).toBe(first.csrfToken);
    expect(Object.keys(stored ?? {}).sort()).toEqual([
      'csrfToken',
      'expiresAt',
      'issuedAt',
      'revokedAt',
      'tokenDigest',
      'userId',
    ]);
    const packed = JSON.stringify(env.store.sessions);
    expect(packed).not.toContain(first.token);
    expect(packed).not.toContain(REAL);
    expect(
      (stored?.expiresAt.getTime() ?? 0) - (stored?.issuedAt.getTime() ?? 0),
    ).toBe(LIFE);
    const second = await issued(env);
    expect(env.drawn).toEqual([32, 32, 32, 32]);
    expect(second.token).not.toBe(first.token);
    expect(second.csrfToken).not.toBe(first.csrfToken);
    expect(live(env, 'user-1')).toHaveLength(2);
    for (const drift of [
      { credentialRef: 'changed' },
      { active: false },
    ] as const) {
      env.store.drift = { userId: 'user-1', ...drift };
      await holds(env, () => env.life.signIn('ada@example.com', 'secret'), {
        kind: 'rejected',
      });
    }
    env.store.drift = null;
    env.store.fault = true;
    await holds(env, () => env.life.signIn('ada@example.com', 'secret'), DOWN);
    expect(env.store.attempts).toEqual(Array(5).fill('issue'));
    expect(env.store.snapshots).toEqual(Array(5).fill(REAL));
    expect(env.store.sessions).toHaveLength(2);
    expect(env.users.ids).toEqual([]);

    const short = await open(() => Buffer.alloc(16));
    await holds(
      short,
      () => short.life.signIn('ada@example.com', 'secret'),
      DOWN,
    );
    expect(short.store.attempts).toEqual([]);
    expect(short.users.ids).toEqual([]);
  });

  it('keeps the 30-day deadline and revokes only the presented session', async () => {
    const env = await open();
    const first = await issued(env);
    const second = await issued(env);
    const bea = await issued(env, 'bea@example.com');
    const kept = row(env, first.token);
    const expiry = kept.expiresAt.getTime();
    env.state.ms += DAY;
    expect(await env.life.resolve(first.token)).toMatchObject({
      kind: 'active',
      userId: 'user-1',
      csrfToken: first.csrfToken,
      expiresAt: kept.expiresAt,
    });
    expect(kept.expiresAt.getTime() - kept.issuedAt.getTime()).toBe(LIFE);
    env.state.ms = expiry - 1;
    expect((await env.life.resolve(first.token)).kind).toBe('active');
    env.state.ms = expiry;
    await holds(env, () => env.life.resolve(first.token), INVALID);
    env.state.ms = expiry - 1;
    const ada = env.accounts[0];
    if (!ada) throw new Error('missing account');
    ada.active = false;
    await holds(env, () => env.life.resolve(first.token), INVALID);
    ada.active = true;
    vi.spyOn(env.users, 'findById').mockImplementationOnce(async () => {
      env.state.ms = expiry;
      return ada;
    });
    await holds(env, () => env.life.resolve(first.token), INVALID);
    env.state.ms = expiry - 1;
    env.store.failRead = true;
    await holds(env, () => env.life.resolve(first.token), DOWN);
    env.store.failRead = false;
    env.users.fail = true;
    await holds(env, () => env.life.resolve(first.token), DOWN);
    env.users.fail = false;
    expect((await env.life.resolve(first.token)).kind).toBe('active');
    await holds(env, () => env.life.resolve('nope'), INVALID);
    await holds(env, () => env.life.signOut('nope'), INVALID);
    env.store.failRevoke = true;
    await holds(env, () => env.life.signOut(first.token), DOWN);
    expect(await env.life.signOut(first.token)).toEqual({ kind: 'revoked' });
    await holds(env, () => env.life.signOut(first.token), INVALID);
    await holds(env, () => env.life.resolve(first.token), INVALID);
    expect((await env.life.resolve(second.token)).kind).toBe('active');
    expect((await env.life.resolve(bea.token)).kind).toBe('active');
    await holds(
      env,
      () => env.life.signOut(Buffer.alloc(32, 255).toString('base64url')),
      INVALID,
    );
    expect(env.store.attempts).toEqual(['issue', 'issue', 'issue']);

    const race = await open();
    const old = await issued(race);
    race.store.pause = true;
    const ready = new Promise<void>((resolve) => {
      race.store.entered = resolve;
    });
    const leader = race.life.signIn('ada@example.com', 'secret');
    await ready;
    const outside = await within(race.life.signIn('bea@example.com', 'secret'));
    const logout = race.life.signOut(old.token);
    race.state.ms = old.expiresAt.getTime();
    race.store.release();
    expect(await logout).toEqual(INVALID);
    expect(row(race, old.token).revokedAt).toBeNull();
    expect((await leader).kind).toBe('authenticated');
    expect(outside.kind).toBe('authenticated');
    expect(live(race, 'user-1')).toHaveLength(2);
    expect(live(race, 'user-2')).toHaveLength(1);
  });
});
