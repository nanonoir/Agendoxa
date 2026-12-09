import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SESSION_ABSOLUTE_LIFETIME_SECONDS } from '@agendoxa/shared';
import { AdmissionLimiter } from './admission-limiter.js';
import { AuthenticationCore } from './authentication-core.js';
import { createPasswordVerifier } from './password-verifier.js';
import type {
  Account,
  BcryptWorkloadLimits,
  Clock,
  PasswordHasher,
  SessionInsert,
  SessionLifecycleStore,
  StoredSession,
  UserDirectory,
} from './ports.js';
import {
  commitAllowsInitiator,
  commitAllowsIssue,
  selfServiceRejection,
  SessionLifecycle,
  type AuthenticatedActor,
  type SignInSessionResult,
} from './session-lifecycle.js';

type In<K extends keyof SessionLifecycleStore> = Parameters<
  SessionLifecycleStore[K]
>[0];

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
  readonly compares: string[] = [];
  readonly hashed: string[] = [];
  readonly matches = new Map<string, string>([
    [REAL, 'secret'],
    [OTHER, 'secret'],
  ]);
  hold = false;
  failHash = false;
  entered: (() => void) | null = null;
  private resume: (() => void) | null = null;
  private n = 0;
  hash(password: string, cost: number) {
    this.hashed.push(password);
    if (this.failHash) throw new Error('hash failed');
    this.n += 1;
    const body = `${String(this.n).padStart(22, '0')}${'a'.repeat(31)}`;
    const verifier = `$2b$${String(cost).padStart(2, '0')}$${body}`;
    this.matches.set(verifier, password);
    return Promise.resolve(verifier);
  }
  compare(password: string, hash: string) {
    this.compares.push(hash);
    const answer = this.matches.get(hash) === password;
    if (!this.hold) return Promise.resolve(answer);
    this.hold = false;
    return new Promise<boolean>((resolve) => {
      this.entered?.();
      this.resume = () => resolve(answer);
    });
  }
  release() {
    this.resume?.();
  }
}

class MemorySessions implements SessionLifecycleStore {
  readonly sessions: StoredSession[] = [];
  readonly attempts: string[] = [];
  readonly snapshots: string[] = [];
  fault = false;
  failDuringOperatorRevoke = false;
  readonly memberships = new Map<
    string,
    Readonly<Record<string, 'admin' | 'member'>>
  >();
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

  changePassword(input: In<'changePassword'>) {
    return this.run(input.userId, 'changePassword', () => {
      const at = input.clock.now();
      const stored = this.accept(
        input.userId,
        input.verifiedSnapshot,
        input.initiatingDigest,
        at,
      );
      if (!stored) return 'rejected' as const;
      return this.commit(() => {
        stored.credentialRef = input.replacementCredential;
        this.revoke(input.userId, at);
        this.add(input.userId, input.replacement);
      });
    });
  }

  closeOthers(input: In<'closeOthers'>) {
    return this.run(input.userId, 'closeOthers', () => {
      const at = input.clock.now();
      const rejection = selfServiceRejection(
        this.seen(input.userId),
        this.byDigest(input.initiatingDigest),
        input.verifiedSnapshot,
        at.getTime(),
      );
      if (rejection) return rejection;
      return this.commit(() => {
        this.revoke(input.userId, at, input.initiatingDigest);
      });
    });
  }

  resetCredential(input: In<'resetCredential'>) {
    return this.run(input.userId, 'resetCredential', () => {
      const user = this.accept(input.userId, null);
      if (!user) return 'rejected';
      return this.operatorWrite(user, input.at, () => {
        user.credentialRef = input.credentialRef;
      });
    });
  }

  deactivate(input: In<'deactivate'>) {
    const guarded = this.businessesFor(input.userId);
    return this.withBusinessLocks(guarded, () =>
      this.run(input.userId, 'deactivate', async () => {
        const user = this.accept(input.userId, null);
        const affected = this.businessesFor(input.userId);
        if (affected.some((id) => !guarded.includes(id))) return 'rejected';
        const protectsAdmins = affected.every((id) => {
          const members = this.memberships.get(id);
          return (
            members?.[input.userId] !== 'admin' ||
            this.accounts.some(
              (other) =>
                other.userId !== input.userId &&
                other.active &&
                members[other.userId] === 'admin',
            )
          );
        });
        if (!user || !protectsAdmins) return 'rejected';
        // Model the gap between reading eligibility and writing in a store.
        await Promise.resolve();
        return this.operatorWrite(user, input.at, () => {
          user.active = false;
        });
      }),
    );
  }

  private businessesFor(userId: string) {
    return [...this.memberships]
      .filter(([, members]) => Object.hasOwn(members, userId))
      .map(([id]) => id)
      .sort();
  }

  private withBusinessLocks<T>(
    ids: readonly string[],
    work: () => Promise<T>,
  ): Promise<T> {
    const [next, ...rest] = ids;
    return next === undefined
      ? work()
      : this.lock(`tenant\0${next}`, () => this.withBusinessLocks(rest, work));
  }

  private operatorWrite(user: Account, at: Date, mutate: () => void) {
    const previous = { ...user };
    const sessions = this.sessions
      .filter((row) => row.userId === user.userId)
      .map((row) => ({ row, revokedAt: row.revokedAt }));
    return this.commit(() => {
      try {
        mutate();
        const fail = this.failDuringOperatorRevoke;
        this.failDuringOperatorRevoke = false;
        this.revoke(user.userId, at, undefined, fail);
      } catch (error) {
        Object.assign(user, previous);
        for (const { row, revokedAt } of sessions) row.revokedAt = revokedAt;
        throw error;
      }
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

  private run<T>(userId: string, kind: string, apply: () => T | Promise<T>) {
    return this.lock(userId, async () => {
      this.attempts.push(kind);
      await this.barrier();
      return apply();
    });
  }

  private commit(mutate: () => void): 'committed' {
    if (this.fault) {
      this.fault = false;
      throw new Error('rollback');
    }
    mutate();
    return 'committed';
  }

  private async barrier() {
    if (!this.pause) return;
    this.pause = false;
    await new Promise<void>((resolve) => {
      this.resume = resolve;
      this.entered?.();
    });
  }

  private accept(
    userId: string,
    snapshot: string | null,
    digest?: string,
    at?: Date,
  ) {
    const stored = this.accounts.find((row) => row.userId === userId) ?? null;
    if (!stored) return null;
    const seen = this.seen(userId);
    if (snapshot !== null && !commitAllowsIssue(seen, snapshot)) return null;
    if (
      digest !== undefined &&
      !commitAllowsInitiator(this.byDigest(digest), userId, at?.getTime() ?? 0)
    ) {
      return null;
    }
    return stored;
  }

  private seen(userId: string) {
    const stored = this.accounts.find((row) => row.userId === userId) ?? null;
    return stored && this.drift?.userId === userId
      ? { ...stored, ...this.drift }
      : stored;
  }

  private revoke(userId: string, at: Date, except?: string, fail = false) {
    for (const row of this.sessions) {
      if (
        row.userId === userId &&
        !row.revokedAt &&
        row.tokenDigest !== except
      ) {
        row.revokedAt = at;
        if (fail) throw new Error('rollback after partial revocation');
      }
    }
  }

  private add(userId: string, session: SessionInsert) {
    this.sessions.push({ ...session, userId, revokedAt: null });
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

async function open(
  bytes?: (size: number) => Buffer,
  limits: BcryptWorkloadLimits = {
    concurrency: 4,
    queueSize: 4,
    waitMs: 50,
  },
) {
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
  const hasher = new Hasher();
  const passwords = await createPasswordVerifier(hasher, limits);
  const state = { ms: Date.UTC(2026, 0, 1) };
  const clock = { now: () => new Date(state.ms) };
  const drawn: number[] = [];
  const life = new SessionLifecycle({
    auth: new AuthenticationCore({
      users,
      passwords,
      admission: new AdmissionLimiter(clock, 8, 8, 1_000),
      incidents: { record() {} },
      log: { securityIncidentFailed() {} },
      canonicalEmail: (email) => email.trim().toLowerCase(),
      maxIncidents: 1,
    }),
    users,
    passwords,
    sessions: store,
    clock,
    bytes:
      bytes ??
      ((size) => {
        drawn.push(size);
        return Buffer.alloc(size, drawn.length);
      }),
  });
  return { accounts, users, store, hasher, state, life, drawn };
}

type Env = Awaited<ReturnType<typeof open>>;
const shot = (env: Env) =>
  JSON.stringify({ accounts: env.accounts, sessions: env.store.sessions });
const digestOf = (token: string) =>
  createHash('sha256').update(Buffer.from(token, 'base64url')).digest('hex');
const named = (env: Env, kind: string) =>
  env.store.attempts.filter((call) => call === kind);
const live = (env: Env, userId: string) =>
  env.store.sessions.filter((row) => row.userId === userId && !row.revokedAt);
const view = async (env: Env, token: string) =>
  (await env.life.resolve(token)).kind;

function actor(sessionToken: string, userId = 'user-1'): AuthenticatedActor {
  return { userId, sessionToken };
}

async function raced<L, F>(
  env: Env,
  lead: () => Promise<L>,
  follow: () => Promise<F>,
) {
  env.store.pause = true;
  const ready = new Promise<void>((resolve) => {
    env.store.entered = resolve;
  });
  const leader = lead();
  await ready;
  const follower = follow();
  const outside = await within(env.life.signIn('bea@example.com', 'secret'));
  env.store.release();
  return { leader: await leader, follower: await follower, outside };
}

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

function expireAtTurn(env: Env, at: number) {
  env.store.pause = true;
  env.store.entered = () => {
    env.state.ms = at;
    env.store.release();
  };
}

describe('current session lifecycle', () => {
  it('resets the login count on verification even when issuance fails', async () => {
    for (const failure of ['stale', 'storage'] as const) {
      const env = await open();
      const wrong = () => env.life.signIn('ada@example.com', 'wrong');
      for (let index = 0; index < 9; index += 1) await wrong();
      if (failure === 'storage') env.store.fault = true;
      else env.store.drift = { userId: 'user-1', credentialRef: 'changed' };
      // The directory still verifies the old credential.
      expect(await env.life.signIn('ada@example.com', 'secret')).toEqual(
        failure === 'storage' ? DOWN : { kind: 'rejected' },
      );
      // Ten more failures fit: neither the nine nor the issuance counted.
      for (let index = 0; index < 10; index += 1) {
        expect(await wrong()).toEqual(BAD);
      }
      expect(await wrong()).toMatchObject({ kind: 'throttled' });
    }
  });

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

  it('closes other sessions after reauthentication and keeps the current one', async () => {
    const env = await open();
    const kept = await issued(env);
    const prior = await issued(env);
    const bea = await issued(env, 'bea@example.com');
    const quiet: Array<[string, string, { kind: string; cause?: string }]> = [
      ['wrong', kept.token, { kind: 'invalid_credentials' }],
      ['x'.repeat(73), kept.token, { kind: 'validation' }],
      [
        'secret',
        'not-a-session',
        { kind: 'rejected', cause: 'initiator_invalid' },
      ],
    ];
    for (const [password, token, want] of quiet) {
      await holds(
        env,
        () => env.life.closeOthers(actor(token), password),
        want,
      );
    }
    expect(env.store.attempts).toEqual(['issue', 'issue', 'issue']);
    const gone = { kind: 'rejected', cause: 'initiator_invalid' };
    for (const [drift, want] of [
      [null, gone],
      [
        { userId: 'user-1', credentialRef: 'changed' },
        { kind: 'rejected', cause: 'proof_stale' },
      ],
      [{ userId: 'user-1', active: false }, gone],
    ] as const) {
      env.store.drift = drift;
      await holds(
        env,
        () =>
          env.life.closeOthers(
            actor(drift === null ? bea.token : kept.token),
            'secret',
          ),
        want,
      );
    }
    env.store.drift = null;
    const expiry = row(env, kept.token).expiresAt.getTime();
    expireAtTurn(env, expiry);
    await holds(
      env,
      () => env.life.closeOthers(actor(kept.token), 'secret'),
      gone,
    );
    env.state.ms = expiry - DAY;
    const dropped = await issued(env);
    expect(await env.life.signOut(dropped.token)).toEqual({ kind: 'revoked' });
    await holds(
      env,
      () => env.life.closeOthers(actor(dropped.token), 'secret'),
      gone,
    );
    env.store.fault = true;
    await holds(env, () => env.life.closeOthers(actor(kept.token), 'secret'), {
      kind: 'unavailable',
    });
    const writes = named(env, 'closeOthers').length;
    const compares = env.hasher.compares.length;
    for (let index = 0; index < 5; index += 1) {
      expect(await env.life.closeOthers(actor(kept.token), 'wrong')).toEqual({
        kind: 'invalid_credentials',
      });
    }
    expect(
      await env.life.closeOthers(actor(kept.token), 'secret'),
    ).toMatchObject({ kind: 'throttled', retryAfterSeconds: 300 });
    expect(env.hasher.compares).toHaveLength(compares + 5);
    expect(named(env, 'closeOthers')).toHaveLength(writes);
    expect(row(env, prior.token).revokedAt).toBeNull();
    expect(row(env, kept.token).csrfToken).toBe(kept.csrfToken);
    expect(env.accounts[0]?.credentialRef).toBe(REAL);
    expect(await view(env, bea.token)).toBe('active');

    const tight = await open(undefined, {
      concurrency: 1,
      queueSize: 0,
      waitMs: 50,
    });
    const current = await issued(tight);
    const extra = await issued(tight);
    const other = await issued(tight, 'bea@example.com');
    tight.hasher.hold = true;
    const entered = new Promise<void>((resolve) => {
      tight.hasher.entered = resolve;
    });
    const firstClose = tight.life.closeOthers(actor(current.token), 'secret');
    await entered;
    const before = shot(tight);
    expect(
      await tight.life.closeOthers(actor(other.token, 'user-2'), 'secret'),
    ).toEqual({ kind: 'unavailable' });
    expect(shot(tight)).toBe(before);
    expect(named(tight, 'closeOthers')).toEqual([]);
    tight.hasher.release();
    expect(await firstClose).toEqual({ kind: 'closed' });
    expect(row(tight, extra.token).revokedAt).not.toBeNull();
    expect(row(tight, current.token)).toMatchObject({
      revokedAt: null,
      csrfToken: current.csrfToken,
      expiresAt: current.expiresAt,
    });
    expect(row(tight, other.token).revokedAt).toBeNull();
    expect(tight.accounts[0]?.credentialRef).toBe(REAL);
    expect(JSON.stringify(tight.store.sessions)).not.toContain(REAL);

    for (const first of ['issue', 'closeOthers'] as const) {
      const race = await open();
      const anchor = await issued(race);
      const older = await issued(race);
      const foreign = await issued(race, 'bea@example.com');
      const anchorRow = row(race, anchor.token);
      const anchorExpiry = anchorRow.expiresAt.getTime();
      const anchorCsrf = anchorRow.csrfToken;
      race.state.ms += DAY;
      const login = () => race.life.signIn('ada@example.com', 'secret');
      const close = () => race.life.closeOthers(actor(anchor.token), 'secret');
      const outcome =
        first === 'issue'
          ? await raced(race, login, close)
          : await raced(race, close, login);
      const signed = first === 'issue' ? outcome.leader : outcome.follower;
      const closed = first === 'issue' ? outcome.follower : outcome.leader;
      expect(closed).toEqual({ kind: 'closed' });
      expect(outcome.outside.kind).toBe('authenticated');
      if (signed.kind !== 'authenticated') throw new Error(signed.kind);
      expect(await view(race, older.token)).toBe('invalid');
      expect(await view(race, signed.token)).toBe(
        first === 'issue' ? 'invalid' : 'active',
      );
      expect(await view(race, anchor.token)).toBe('active');
      expect(await view(race, foreign.token)).toBe('active');
      expect(row(race, anchor.token)).toMatchObject({
        revokedAt: null,
        csrfToken: anchorCsrf,
      });
      expect(row(race, anchor.token).expiresAt.getTime()).toBe(anchorExpiry);
      expect(race.accounts[0]?.credentialRef).toBe(REAL);
      if (first === 'closeOthers') {
        expect(signed.expiresAt.getTime() - race.state.ms).toBe(LIFE);
      }
    }
  });

  it('leaves credentials and sessions intact when the new password hash throws', async () => {
    const env = await open();
    const current = await issued(env);
    await issued(env);
    const draws = env.drawn.length;
    env.hasher.failHash = true;
    await holds(
      env,
      () => env.life.changeOwnPassword(actor(current.token), 'secret', 'fresh'),
      { kind: 'unavailable' },
    );
    expect(env.hasher.hashed.at(-1)).toBe('fresh');
    expect(named(env, 'changePassword')).toEqual([]);
    expect(env.drawn).toHaveLength(draws);
  });

  it('commits credential changes once or rolls them back', async () => {
    const changed = await open();
    const current = await issued(changed);
    const bea = await issued(changed, 'bea@example.com');
    const started = changed.state.ms;
    const hashes = changed.hasher.hashed.length;
    await holds(
      changed,
      () =>
        changed.life.changeOwnPassword(actor(current.token), 'wrong', 'fresh'),
      { kind: 'invalid_credentials' },
    );
    const compares = changed.hasher.compares.length;
    const invalid = () =>
      changed.life.changeOwnPassword(actor(current.token), 'wrong', '');
    await holds(changed, invalid, { kind: 'validation' });
    expect(changed.hasher.compares).toHaveLength(compares);
    expect(changed.hasher.hashed).toHaveLength(hashes);
    expect(named(changed, 'changePassword')).toEqual([]);
    for (const drift of [
      { credentialRef: 'changed' },
      { active: false },
    ] as const) {
      changed.store.drift = { userId: 'user-1', ...drift };
      await holds(
        changed,
        () =>
          changed.life.changeOwnPassword(
            actor(current.token),
            'secret',
            'fresh',
          ),
        { kind: 'rejected' },
      );
    }
    changed.store.drift = null;
    const expiry = row(changed, current.token).expiresAt.getTime();
    expireAtTurn(changed, expiry);
    await holds(
      changed,
      () =>
        changed.life.changeOwnPassword(actor(current.token), 'secret', 'fresh'),
      { kind: 'rejected' },
    );
    changed.state.ms = started;
    const hashedBeforeFault = changed.hasher.hashed.length;
    changed.store.fault = true;
    await holds(
      changed,
      () =>
        changed.life.changeOwnPassword(actor(current.token), 'secret', 'fresh'),
      { kind: 'unavailable' },
    );
    expect(changed.hasher.hashed).toHaveLength(hashedBeforeFault + 1);
    expect(changed.accounts[0]?.credentialRef).toBe(REAL);
    changed.state.ms += DAY;
    const replaced = await changed.life.changeOwnPassword(
      actor(current.token),
      'secret',
      'fresh',
    );
    if (replaced.kind !== 'replaced') throw new Error(replaced.kind);
    expect(replaced.token).not.toBe(current.token);
    expect(replaced.csrfToken).not.toBe(current.csrfToken);
    expect(replaced.expiresAt.getTime() - changed.state.ms).toBe(LIFE);
    expect(row(changed, current.token).revokedAt).not.toBeNull();
    expect(row(changed, current.token).csrfToken).toBe(current.csrfToken);
    expect(row(changed, current.token).expiresAt.getTime() - started).toBe(
      LIFE,
    );
    expect(await view(changed, replaced.token)).toBe('active');
    expect(await view(changed, bea.token)).toBe('active');
    expect(
      changed.hasher.matches.get(changed.accounts[0]?.credentialRef ?? ''),
    ).toBe('fresh');
    const packed = JSON.stringify(changed.store.sessions);
    expect(packed).not.toContain('fresh');
    expect(packed).not.toContain(changed.accounts[0]?.credentialRef);
    expect(named(changed, 'changePassword')).toHaveLength(5);
    expect(live(changed, 'user-1')).toHaveLength(1);

    const loginFirst = await open();
    const older = await issued(loginFirst);
    const foreign = await issued(loginFirst, 'bea@example.com');
    loginFirst.state.ms += DAY;
    const issuedFirst = await raced(
      loginFirst,
      () => loginFirst.life.signIn('ada@example.com', 'secret'),
      () =>
        loginFirst.life.changeOwnPassword(
          actor(older.token),
          'secret',
          'fresh',
        ),
    );
    expect(issuedFirst.outside.kind).toBe('authenticated');
    if (issuedFirst.leader.kind !== 'authenticated') throw new Error('issue');
    if (issuedFirst.follower.kind !== 'replaced') throw new Error('change');
    expect(await view(loginFirst, issuedFirst.leader.token)).toBe('invalid');
    expect(await view(loginFirst, issuedFirst.follower.token)).toBe('active');
    expect(await view(loginFirst, older.token)).toBe('invalid');
    expect(await view(loginFirst, foreign.token)).toBe('active');
    expect(live(loginFirst, 'user-1')).toHaveLength(1);
    expect(JSON.stringify(loginFirst.store.sessions)).not.toContain('fresh');

    const changeFirst = await open();
    const anchor = await issued(changeFirst);
    await issued(changeFirst, 'bea@example.com');
    changeFirst.state.ms += DAY;
    const changedFirst = await raced(
      changeFirst,
      () =>
        changeFirst.life.changeOwnPassword(
          actor(anchor.token),
          'secret',
          'fresh',
        ),
      () => changeFirst.life.signIn('ada@example.com', 'secret'),
    );
    expect(changedFirst.outside.kind).toBe('authenticated');
    expect(changedFirst.follower).toEqual({ kind: 'rejected' });
    if (changedFirst.leader.kind !== 'replaced') throw new Error('change');
    expect(await view(changeFirst, changedFirst.leader.token)).toBe('active');
    expect(await view(changeFirst, anchor.token)).toBe('invalid');
    expect(live(changeFirst, 'user-1')).toHaveLength(1);
  });
});

describe('operator session revocation boundary', () => {
  const actions: ReadonlyArray<{
    name: 'resetCredential' | 'deactivate';
    success: { kind: string };
    run: (env: Env, userId: string) => Promise<{ kind: string }>;
  }> = [
    {
      name: 'resetCredential',
      success: { kind: 'reset' },
      run: (env: Env, userId: string) =>
        env.life.resetCredential(userId, 'fresh'),
    },
    {
      name: 'deactivate',
      success: { kind: 'deactivated' },
      run: (env: Env, userId: string) => env.life.deactivate(userId),
    },
  ];

  it.each(actions)(
    '$name commits under the issuance lock or changes nothing',
    async ({ name, success, run }) => {
      const first = await open();
      const old = await issued(first);
      const foreign = await issued(first, 'bea@example.com');
      await holds(first, () => run(first, 'missing'), { kind: 'rejected' });
      first.store.fault = true;
      await holds(first, () => run(first, 'user-1'), { kind: 'unavailable' });
      expect(await view(first, old.token)).toBe('active');
      expect(await view(first, foreign.token)).toBe('active');

      const partial = await open();
      await issued(partial);
      await issued(partial);
      await issued(partial, 'bea@example.com');
      partial.store.failDuringOperatorRevoke = true;
      await holds(partial, () => run(partial, 'user-1'), DOWN);
      expect(partial.store.failDuringOperatorRevoke).toBe(false);

      const issueFirst = await raced(
        first,
        () => first.life.signIn('ada@example.com', 'secret'),
        () => run(first, 'user-1'),
      );
      expect(issueFirst.follower).toEqual(success);
      expect(issueFirst.outside.kind).toBe('authenticated');
      if (issueFirst.leader.kind !== 'authenticated') throw new Error('issue');
      expect(await view(first, issueFirst.leader.token)).toBe('invalid');
      expect(await view(first, old.token)).toBe('invalid');
      expect(await view(first, foreign.token)).toBe('active');
      expect(live(first, 'user-1')).toHaveLength(0);
      expect(
        first.store.sessions.filter(({ userId }) => userId === 'user-1'),
      ).toHaveLength(2);

      const mutationFirst = await open();
      const earlier = await issued(mutationFirst);
      const reverse = await raced(
        mutationFirst,
        () => run(mutationFirst, 'user-1'),
        () => mutationFirst.life.signIn('ada@example.com', 'secret'),
      );
      expect(reverse.leader).toEqual(success);
      expect(reverse.follower).toEqual({ kind: 'rejected' });
      expect(reverse.outside.kind).toBe('authenticated');
      expect(await view(mutationFirst, earlier.token)).toBe('invalid');
      expect(live(mutationFirst, 'user-1')).toHaveLength(0);
      expect(
        mutationFirst.store.sessions.filter(
          ({ userId }) => userId === 'user-1',
        ),
      ).toHaveLength(1);
      expect(named(mutationFirst, name)).toHaveLength(1);
      const user = mutationFirst.accounts[0];
      if (name === 'resetCredential') {
        expect(user?.active).toBe(true);
        expect(
          mutationFirst.hasher.matches.get(user?.credentialRef ?? ''),
        ).toBe('fresh');
        expect(
          await mutationFirst.life.signIn('ada@example.com', 'secret'),
        ).toEqual(BAD);
        expect(
          (await mutationFirst.life.signIn('ada@example.com', 'fresh')).kind,
        ).toBe('authenticated');
      } else {
        expect(user).toMatchObject({ active: false, credentialRef: REAL });
        expect(
          await mutationFirst.life.signIn('ada@example.com', 'secret'),
        ).toEqual(BAD);
      }
    },
  );

  it('keeps an active Admin in every affected business under concurrent deactivation', async () => {
    const env = await open();
    const ada = await issued(env);
    const bea = await issued(env, 'bea@example.com');
    const both = { 'user-1': 'admin', 'user-2': 'admin' } as const;
    env.store.memberships.set('tenant-b', both);
    env.store.memberships.set('tenant-a', { 'user-1': 'admin', off: 'admin' });
    await holds(env, () => env.life.deactivate('user-1'), { kind: 'rejected' });
    env.store.memberships.set('tenant-a', both);
    expect(
      await Promise.all([
        env.life.deactivate('user-1'),
        env.life.deactivate('user-2'),
      ]),
    ).toEqual([{ kind: 'deactivated' }, { kind: 'rejected' }]);
    expect(env.accounts[1]).toMatchObject({
      active: true,
      credentialRef: OTHER,
    });
    expect(row(env, ada.token).revokedAt).not.toBeNull();
    expect(row(env, bea.token).revokedAt).toBeNull();
  });

  it('rejects if a new business appears outside the acquired guards', async () => {
    const env = await open();
    await issued(env);
    env.store.pause = true;
    env.store.entered = () => {
      env.store.memberships.set('new-business', { 'user-1': 'member' });
      env.store.release();
    };
    await holds(env, () => env.life.deactivate('user-1'), { kind: 'rejected' });
  });

  it('never writes a reset when the new password is invalid or bcrypt is unavailable', async () => {
    const env = await open(undefined, {
      concurrency: 1,
      queueSize: 0,
      waitMs: 50,
    });
    await issued(env);
    await holds(env, () => env.life.resetCredential('user-1', 'é'.repeat(37)), {
      kind: 'validation',
    });
    env.hasher.failHash = true;
    await holds(env, () => env.life.resetCredential('user-1', 'fresh'), {
      kind: 'unavailable',
    });
    env.hasher.failHash = false;
    env.hasher.hold = true;
    const ready = new Promise<void>((resolve) => {
      env.hasher.entered = resolve;
    });
    const login = env.life.signIn('bea@example.com', 'secret');
    await ready;
    try {
      await holds(env, () => env.life.resetCredential('user-1', 'fresh'), {
        kind: 'unavailable',
      });
      expect(named(env, 'resetCredential')).toEqual([]);
      expect(env.drawn).toHaveLength(2);
    } finally {
      env.hasher.release();
      await login;
    }
  });
});
