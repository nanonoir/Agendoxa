import { describe, expect, it, vi } from 'vitest';
import { AdmissionLimiter } from './admission-limiter.js';
import { AuthenticationCore, type LoginResult } from './authentication-core.js';
import { createPasswordVerifier } from './password-verifier.js';
import type {
  Account,
  BcryptWorkloadLimits,
  LoginIncidentSignal,
  PasswordHasher,
  UserDirectory,
} from './ports.js';

const REAL = `$2b$12$${'r'.repeat(22)}${'h'.repeat(31)}`;
const ODD = `$2b$04$${'q'.repeat(53)}`;
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const BAD = { kind: 'invalid_credentials' as const };
const DOWN = { kind: 'unavailable' as const };
const FORM = { kind: 'validation' as const };
const PROOF = { kind: 'verified' as const, credentialSnapshot: REAL };

class Directory implements UserDirectory {
  fail = false;
  readonly emails: string[] = [];
  constructor(private readonly rows: Account[]) {}
  findByCanonicalEmail(email: string) {
    this.emails.push(email);
    return this.one((row) => row.canonicalEmail === email);
  }
  findById(userId: string) {
    return this.one((row) => row.userId === userId);
  }
  private one(match: (row: Account) => boolean) {
    if (this.fail) return Promise.reject(new Error('read'));
    return Promise.resolve(this.rows.find(match) ?? null);
  }
}

class Hasher implements PasswordHasher {
  readonly compares: string[] = [];
  hold = false;
  failNext = false;
  entered: (() => void) | null = null;
  private resume: (() => void) | null = null;
  private n = 0;
  hash(_password: string, cost: number) {
    this.n += 1;
    const body = `${String(this.n).padStart(22, '0')}${'a'.repeat(31)}`;
    return Promise.resolve(`$2b$${String(cost).padStart(2, '0')}$${body}`);
  }
  compare(password: string, hash: string) {
    this.compares.push(hash);
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('compare'));
    }
    const match = hash === REAL && password === 'secret';
    if (!this.hold) return Promise.resolve(match);
    this.hold = false;
    return new Promise<boolean>((resolve) => {
      this.entered?.();
      this.resume = () => resolve(match);
    });
  }
  release() {
    this.resume?.();
  }
}

function row(patch: Partial<Account> = {}): Account {
  return {
    userId: 'user-1',
    canonicalEmail: 'ada@example.com',
    active: true,
    credentialRef: REAL,
    ...patch,
  };
}

async function many(count: number, run: () => Promise<unknown>, want: unknown) {
  for (let index = 0; index < count; index += 1) {
    expect(await run()).toEqual(want);
  }
}

async function open(options?: {
  accounts?: Account[];
  maxIncidents?: number;
  limits?: BcryptWorkloadLimits;
}) {
  const users = new Directory(options?.accounts ?? [row()]);
  const hasher = new Hasher();
  const state = { ms: Date.UTC(2026, 0, 1) };
  const signals: LoginIncidentSignal[] = [];
  const logs: string[] = [];
  const sink = {
    hang: undefined as Promise<void> | undefined,
    fail: false,
    record(signal: LoginIncidentSignal) {
      signals.push(signal);
      if (sink.fail) throw new Error('sink');
      return sink.hang;
    },
  };
  const admission = new AdmissionLimiter(
    { now: () => new Date(state.ms) },
    8,
    8,
    1_000,
  );
  const core = new AuthenticationCore({
    users,
    passwords: await createPasswordVerifier(
      hasher,
      options?.limits ?? { concurrency: 4, queueSize: 4, waitMs: 50 },
    ),
    admission,
    incidents: sink,
    log: {
      securityIncidentFailed: (...args: unknown[]) => {
        logs.push(JSON.stringify(args));
      },
    },
    canonicalEmail: (email) => email.trim().toLowerCase(),
    maxIncidents: options?.maxIncidents ?? 4,
  });
  const login = (email: string, password = 'wrong') =>
    core.signIn(email, password);
  const reauth = (id: string, password = 'wrong') =>
    core.reauthenticate(id, password);
  return {
    users,
    hasher,
    state,
    signals,
    sink,
    logs,
    login,
    reauth,
    admission,
  };
}

type Env = Awaited<ReturnType<typeof open>>;
const wrongs = (env: Env, email: string, count: number) =>
  many(count, () => env.login(email), BAD);

/** Crosses the 10- and 20-failure blocks so the next failure is the 30th. */
async function reach29(env: Env, email: string) {
  const start = env.state.ms;
  await wrongs(env, email, 10);
  env.state.ms = start + 5 * MIN;
  await wrongs(env, email, 10);
  env.state.ms += 15 * MIN;
  await wrongs(env, email, 9);
}

const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('credential admission', () => {
  it('validates before admission or directory access, even during an outage', async () => {
    const env = await open();
    env.users.fail = true;
    const admission = vi.spyOn(env.admission, 'run');
    const byId = vi.spyOn(env.users, 'findById');
    for (const invalid of ['', 'é'.repeat(37)]) {
      expect(await env.login('ada@example.com', invalid)).toEqual(FORM);
      expect(await env.reauth('user-1', invalid)).toEqual(FORM);
    }
    expect(admission).not.toHaveBeenCalled();
    expect(byId).not.toHaveBeenCalled();
    expect(env.users.emails).toEqual([]);
    expect(env.hasher.compares).toEqual([]);
  });

  it('matches known, unknown and unusable logins without counting other failures', async () => {
    const emails = [
      'missing@example.com',
      'off@example.com',
      'none@example.com',
      'odd@example.com',
      'ada@example.com',
    ];
    const env = await open({
      accounts: [
        row(),
        row({
          userId: 'off',
          canonicalEmail: 'off@example.com',
          active: false,
        }),
        row({
          userId: 'none',
          canonicalEmail: 'none@example.com',
          credentialRef: null,
        }),
        row({
          userId: 'odd',
          canonicalEmail: 'odd@example.com',
          credentialRef: ODD,
        }),
      ],
    });
    for (const email of emails) expect(await env.login(email)).toEqual(BAD);
    const decoy = env.hasher.compares[0];
    expect(decoy).toBeDefined();
    expect(decoy).not.toBe(REAL);
    expect(decoy).not.toBe(ODD);
    expect(env.hasher.compares.slice(0, 4)).toEqual([
      decoy,
      decoy,
      decoy,
      decoy,
    ]);
    expect(env.hasher.compares[4]).toBe(REAL);

    const before = env.hasher.compares.length;
    expect(await env.login('ada@example.com', 'a'.repeat(73))).toEqual(FORM);
    expect(await env.login('missing@example.com', '')).toEqual(FORM);
    expect(env.hasher.compares).toHaveLength(before);
    env.users.fail = true;
    expect(await env.login('ada@example.com')).toEqual(DOWN);
    expect(await env.login('missing@example.com')).toEqual(DOWN);
    expect(await env.reauth('user-1')).toEqual(DOWN);
    expect(env.hasher.compares).toHaveLength(before);
    env.users.fail = false;
    env.hasher.failNext = true;
    expect(await env.login('ada@example.com')).toEqual(DOWN);

    for (const email of emails) await wrongs(env, email, 8);
    for (const email of emails) expect(await env.login(email)).toEqual(BAD);
    const seen = env.hasher.compares.length;
    const blocked: LoginResult[] = [];
    for (const email of emails) blocked.push(await env.login(email));
    expect(blocked[0]).toMatchObject({ kind: 'throttled' });
    expect(blocked).toEqual(emails.map(() => blocked[0]));
    expect(env.hasher.compares).toHaveLength(seen);
    env.users.fail = true;
    expect(await env.login('ada@example.com')).toEqual(blocked[0]);
    expect(await env.login('missing@example.com')).toEqual(blocked[0]);
    expect(env.hasher.compares).toHaveLength(seen);

    const tight = await open({
      accounts: [row(), row({ userId: 'b', canonicalEmail: 'b@example.com' })],
      limits: { concurrency: 1, queueSize: 0, waitMs: 5_000 },
    });
    tight.hasher.hold = true;
    const entered = new Promise<void>((resolve) => {
      tight.hasher.entered = resolve;
    });
    const first = tight.login('ada@example.com');
    await entered;
    const began = Date.now();
    expect(await tight.login('b@example.com')).toEqual(DOWN);
    expect(await tight.login('missing@example.com')).toEqual(DOWN);
    expect(Date.now() - began).toBeLessThan(200);
    tight.hasher.release();
    expect(await first).toEqual(BAD);
    await wrongs(tight, 'b@example.com', 10);
    expect((await tight.login('b@example.com')).kind).toBe('throttled');
  });

  it('routes login by canonical email and reauthentication by userId', async () => {
    const env = await open({
      accounts: [
        row(),
        row({
          userId: 'off',
          canonicalEmail: 'off@example.com',
          active: false,
        }),
        row({ userId: 'other', canonicalEmail: 'other@example.com' }),
      ],
    });
    expect(await env.login(' Ada@Example.com ')).toEqual(BAD);
    expect(env.users.emails).toEqual(['ada@example.com']);
    expect(env.hasher.compares.at(-1)).toBe(REAL);
    await wrongs(env, 'ADA@EXAMPLE.COM', 9);
    expect((await env.login('ada@example.com')).kind).toBe('throttled');
    expect(await env.reauth('user-1', 'secret')).toEqual(PROOF);
    env.users.fail = true;
    expect(await env.reauth('user-1')).toEqual(DOWN);
    env.users.fail = false;
    await many(5, () => env.reauth('user-1'), BAD);
    const seen = env.hasher.compares.length;
    expect((await env.reauth('user-1')).kind).toBe('throttled');
    expect(env.hasher.compares).toHaveLength(seen);
    await many(6, () => env.reauth('off'), BAD);
    await many(6, () => env.reauth('missing'), BAD);
    expect(await env.login('other@example.com', 'secret')).toEqual({
      kind: 'authenticated',
      userId: 'other',
      credentialSnapshot: REAL,
    });
    expect((await env.login('ada@example.com')).kind).toBe('throttled');
    expect(env.signals).toEqual([]);
  });

  it('returns before a hung, failed or capacity-limited incident write', async () => {
    const hung = await open({ maxIncidents: 1 });
    let release!: () => void;
    hung.sink.hang = new Promise<void>((resolve) => {
      release = resolve;
    });
    await reach29(hung, 'ada@example.com');
    expect(hung.signals).toEqual([]);
    expect(await hung.login(' Ada@Example.com ')).toEqual(BAD);
    expect(hung.signals).toEqual([]);
    expect((await hung.login('ada@example.com')).kind).toBe('throttled');
    hung.state.ms += DAY;
    await reach29(hung, 'ada@example.com');
    expect(await hung.login('ada@example.com')).toEqual(BAD);
    expect(hung.signals).toEqual([]);
    expect(hung.logs).toEqual(['[]']);
    await drain();
    expect(hung.signals.map((signal) => signal.canonicalEmail)).toEqual([
      'ada@example.com',
    ]);
    expect(hung.signals[0]?.episodeId).toMatch(/^[0-9a-f]{32}$/);
    expect(hung.logs).toEqual(['[]']);
    expect((await hung.login('ada@example.com')).kind).toBe('throttled');
    expect(hung.signals).toHaveLength(1);
    hung.state.ms += DAY;
    await reach29(hung, 'ada@example.com');
    expect(await hung.login('ada@example.com')).toEqual(BAD);
    expect(hung.signals).toHaveLength(1);
    expect(hung.logs).toEqual(['[]', '[]']);
    expect(JSON.stringify(hung.logs)).not.toContain('ada');
    release();
    await drain();
    hung.state.ms += DAY;
    await reach29(hung, 'ada@example.com');
    expect(await hung.login('ada@example.com')).toEqual(BAD);
    await drain();
    expect(hung.signals).toHaveLength(2);

    const broken = await open({ maxIncidents: 1 });
    broken.sink.fail = true;
    await reach29(broken, 'missing@example.com');
    expect(broken.signals).toEqual([]);
    expect(await broken.login('missing@example.com')).toEqual(BAD);
    await drain();
    expect(broken.logs).toEqual(['[]']);
    expect(JSON.stringify(broken.logs)).not.toContain('missing');
    const first = broken.signals[0]?.episodeId;
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect((await broken.login('missing@example.com')).kind).toBe('throttled');
    broken.state.ms += DAY;
    await reach29(broken, 'missing@example.com');
    expect(await broken.login('missing@example.com')).toEqual(BAD);
    await drain();
    expect(broken.signals).toHaveLength(2);
    expect(broken.signals[1]?.episodeId).not.toBe(first);
    expect(broken.logs).toEqual(['[]', '[]']);
    expect(JSON.stringify(broken.logs)).not.toContain('missing');
  });
});
