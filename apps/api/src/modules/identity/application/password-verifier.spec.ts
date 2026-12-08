import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import { BcryptPasswordHasher } from '../adapters/out/bcrypt-password-hasher.js';
import {
  createPasswordVerifier,
  usableBcryptVerifier,
  type PasswordVerifier,
} from './password-verifier.js';
import type { BcryptWorkloadLimits, PasswordHasher } from './ports.js';

const REAL = `$2b$12$${'r'.repeat(22)}${'h'.repeat(31)}`;

class ScriptedHasher implements PasswordHasher {
  readonly compares: Array<{ password: string; hash: string }> = [];
  readonly hashes: Array<{ password: string; cost: number }> = [];
  readonly produced: string[] = [];
  private sequence = 0;
  private blockNext = 0;
  private readonly entries: Array<() => void> = [];
  private readonly releases: Array<() => void> = [];
  failNext = false;
  forceMatch = false;
  private readonly passwords = new Map<string, string>();

  remember(hash: string, password: string): void {
    this.passwords.set(hash, password);
  }

  block(count: number): void {
    this.blockNext += count;
  }

  nextEntry(): Promise<void> {
    return new Promise((resolve) => {
      this.entries.push(resolve);
    });
  }

  release(): void {
    const resume = this.releases.shift();
    if (!resume) throw new Error('no blocked bcrypt operation');
    resume();
  }

  async hash(password: string, cost: number): Promise<string> {
    this.hashes.push({ password, cost });
    await this.gate();
    if (this.failNext) {
      this.failNext = false;
      throw new Error('hash failed');
    }
    this.sequence += 1;
    const body = `${String(this.sequence).padStart(22, '0')}${'a'.repeat(31)}`;
    const verifier = `$2b$${String(cost).padStart(2, '0')}$${body}`;
    this.produced.push(verifier);
    return verifier;
  }

  async compare(password: string, hash: string): Promise<boolean> {
    this.compares.push({ password, hash });
    await this.gate();
    if (this.failNext) {
      this.failNext = false;
      throw new Error('compare failed');
    }
    if (this.forceMatch) return true;
    return this.passwords.get(hash) === password;
  }

  private async gate(): Promise<void> {
    if (this.blockNext <= 0) return;
    this.blockNext -= 1;
    this.entries.shift()?.();
    await new Promise<void>((resolve) => {
      this.releases.push(resolve);
    });
  }
}

const open: BcryptWorkloadLimits = {
  concurrency: 2,
  queueSize: 2,
  waitMs: 200,
};

function decoyOf(hasher: ScriptedHasher): string {
  const decoy = hasher.produced[0];
  if (decoy === undefined) throw new Error('missing decoy');
  return decoy;
}

async function verifier(
  hasher: ScriptedHasher,
  limits: BcryptWorkloadLimits = open,
  cost = 12,
): Promise<PasswordVerifier> {
  return createPasswordVerifier(hasher, limits, cost);
}

describe('PasswordVerifier', () => {
  it('rejects invalid costs before hashing the decoy', async () => {
    const hasher = new ScriptedHasher();
    for (const cost of [3, 32, 12.5, NaN, Infinity]) {
      await expect(verifier(hasher, open, cost)).rejects.toThrow(RangeError);
    }
    expect(hasher.hashes).toHaveLength(0);
  });

  it('rejects passwords outside 1..72 UTF-8 bytes without changing them', async () => {
    const hasher = new ScriptedHasher();
    const passwords = await verifier(hasher);
    const spaced = ` ${'a'.repeat(70)} `;
    expect(Buffer.byteLength(spaced)).toBe(72);
    hasher.remember(REAL, spaced);
    expect(await passwords.verify(spaced, REAL, true)).toBe('match');
    expect(hasher.compares.at(-1)).toEqual({ password: spaced, hash: REAL });

    const seen = hasher.compares.length;
    const hashed = hasher.hashes.length;
    expect(await passwords.verify('a'.repeat(73), REAL, true)).toBe('rejected');
    expect(await passwords.verify(`${'é'.repeat(36)}a`, REAL, true)).toBe(
      'rejected',
    );
    expect(await passwords.verify('😀'.repeat(19), REAL, true)).toBe(
      'rejected',
    );
    expect(await passwords.verify('', REAL, true)).toBe('rejected');
    expect(await passwords.hash('a'.repeat(73))).toEqual({
      ok: false,
      reason: 'rejected',
    });
    expect(await passwords.hash('')).toEqual({
      ok: false,
      reason: 'rejected',
    });
    expect(hasher.compares).toHaveLength(seen);
    expect(hasher.hashes).toHaveLength(hashed);

    expect(Buffer.byteLength('é'.repeat(36))).toBe(72);
    expect(Buffer.byteLength('😀'.repeat(18))).toBe(72);
    expect(await passwords.verify('é'.repeat(36), REAL, true)).toBe('mismatch');
    expect(await passwords.verify('😀'.repeat(18), REAL, true)).toBe(
      'mismatch',
    );
    const decomposed = 'e\u0301';
    expect(await passwords.verify(decomposed, REAL, true)).toBe('mismatch');
    expect(hasher.compares.at(-1)?.password).toBe(decomposed);
    const preserved = await passwords.hash(` ${'b'.repeat(70)} `);
    expect(preserved.ok).toBe(true);
    expect(hasher.hashes.at(-1)?.password).toBe(` ${'b'.repeat(70)} `);
  });

  it('compares a same-cost decoy for missing, inactive and incompatible verifiers', async () => {
    const hasher = new ScriptedHasher();
    const passwords = await verifier(hasher);
    const decoy = decoyOf(hasher);
    expect(hasher.hashes[0]).toEqual({
      password: expect.any(String),
      cost: 12,
    });
    expect(usableBcryptVerifier(decoy, 12)).toBe(true);
    hasher.remember(REAL, 'secret');
    expect(await passwords.verify('secret', REAL, true)).toBe('match');
    expect(await passwords.verify('wrong', REAL, true)).toBe('mismatch');
    expect(hasher.compares.at(-1)?.hash).toBe(REAL);

    const alternate = REAL.replace('$2b$', '$2a$');
    hasher.remember(alternate, 'secret');
    expect(usableBcryptVerifier(alternate, 12)).toBe(true);
    expect(await passwords.verify('secret', alternate, true)).toBe('match');

    const incompatible = [
      null,
      '',
      'not-bcrypt',
      `$2b$04$${'q'.repeat(53)}`,
      `$2x$12$${'q'.repeat(53)}`,
      REAL.replace('$2b$', '$2y$'),
      `$2b$12$${'q'.repeat(52)}`,
    ];
    for (const credential of incompatible) {
      expect(await passwords.verify('secret', credential, true)).toBe(
        'mismatch',
      );
      expect(hasher.compares.at(-1)?.hash).toBe(decoy);
    }
    expect(await passwords.verify('secret', REAL, false)).toBe('mismatch');
    expect(hasher.compares.at(-1)?.hash).toBe(decoy);
    hasher.forceMatch = true;
    expect(await passwords.verify('secret', null, true)).toBe('mismatch');
    hasher.forceMatch = false;

    const cheaper = new ScriptedHasher();
    const atTen = await verifier(cheaper, open, 10);
    const cheapDecoy = decoyOf(cheaper);
    expect(usableBcryptVerifier(cheapDecoy, 10)).toBe(true);
    expect(usableBcryptVerifier(REAL, 10)).toBe(false);
    expect(await atTen.verify('secret', REAL, true)).toBe('mismatch');
    expect(cheaper.compares.at(-1)?.hash).toBe(cheapDecoy);
    const hashed = await atTen.hash('secret');
    expect(hashed.ok).toBe(true);
    if (hashed.ok) expect(usableBcryptVerifier(hashed.verifier, 10)).toBe(true);
    expect(cheaper.hashes.at(-1)?.cost).toBe(10);
  });

  it('shares one concurrency cap and rejects work when the queue is full', async () => {
    const hasher = new ScriptedHasher();
    const passwords = await verifier(hasher, {
      concurrency: 2,
      queueSize: 1,
      waitMs: 400,
    });
    hasher.remember(REAL, 'secret');
    hasher.block(3);
    const entered = [
      hasher.nextEntry(),
      hasher.nextEntry(),
      hasher.nextEntry(),
    ];
    const first = passwords.verify('nope', REAL, true);
    const second = passwords.verify('nope', REAL, true);
    await entered[0];
    await entered[1];
    expect(hasher.compares).toHaveLength(2);

    const third = passwords.verify('nope', REAL, true);
    const waiting = await Promise.race([
      third.then(() => 'done' as const),
      new Promise<'pending'>((resolve) => {
        setTimeout(() => resolve('pending'), 40);
      }),
    ]);
    expect(waiting).toBe('pending');
    const started = performance.now();
    expect(await passwords.hash('later-password')).toEqual({
      ok: false,
      reason: 'saturated',
    });
    expect(performance.now() - started).toBeLessThan(100);
    expect(hasher.hashes).toHaveLength(1);

    hasher.release();
    await entered[2];
    expect(hasher.compares).toHaveLength(3);
    hasher.release();
    hasher.release();
    expect(await third).toBe('mismatch');
    expect(await first).toBe('mismatch');
    expect(await second).toBe('mismatch');
    expect(hasher.compares.every((item) => item.hash === REAL)).toBe(true);
  });

  it('times out queued hash and verify on the shared budget', async () => {
    const hasher = new ScriptedHasher();
    const passwords = await verifier(hasher, {
      concurrency: 1,
      queueSize: 1,
      waitMs: 80,
    });
    hasher.remember(REAL, 'secret');
    hasher.block(1);
    const entered = hasher.nextEntry();
    const held = passwords.verify('secret', REAL, true);
    await entered;

    const verifyStarted = performance.now();
    expect(await passwords.verify('secret', REAL, true)).toBe('saturated');
    expect(performance.now() - verifyStarted).toBeGreaterThanOrEqual(50);
    expect(hasher.compares).toHaveLength(1);

    const hashStarted = performance.now();
    expect(await passwords.hash('another-secret')).toEqual({
      ok: false,
      reason: 'saturated',
    });
    expect(performance.now() - hashStarted).toBeGreaterThanOrEqual(50);
    expect(hasher.hashes).toHaveLength(1);

    hasher.release();
    expect(await held).toBe('match');
    const created = await passwords.hash('another-secret');
    expect(created.ok).toBe(true);
  });

  it('skips an expired waiter before its timer fires and admits a live one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      const hasher = new ScriptedHasher();
      const passwords = await verifier(hasher, {
        concurrency: 1,
        queueSize: 2,
        waitMs: 20,
      });
      hasher.block(1);
      const entered = hasher.nextEntry();
      const held = passwords.verify('held', REAL, true);
      await entered;

      const expired = passwords.verify('expired', REAL, true);
      clock.mockReturnValue(10);
      const live = passwords.hash('live');
      // Reach the deadline without running the queued timeout callbacks.
      clock.mockReturnValue(20);
      hasher.release();

      await expect(expired).resolves.toBe('saturated');
      await expect(live).resolves.toMatchObject({ ok: true });
      await expect(held).resolves.toBe('mismatch');
      expect(hasher.compares.map(({ password }) => password)).toEqual(['held']);
      await expect(passwords.hash('next')).resolves.toMatchObject({ ok: true });
    } finally {
      clock.mockRestore();
      vi.useRealTimers();
    }
  });

  it('returns the shared slot when hash or compare fails', async () => {
    const hasher = new ScriptedHasher();
    const passwords = await verifier(hasher, {
      concurrency: 1,
      queueSize: 0,
      waitMs: 40,
    });
    hasher.remember(REAL, 'secret');
    hasher.failNext = true;
    await expect(passwords.verify('secret', REAL, true)).rejects.toThrow(
      'compare failed',
    );
    expect(await passwords.verify('secret', REAL, true)).toBe('match');
    hasher.failNext = true;
    await expect(passwords.hash('secret')).rejects.toThrow('hash failed');
    expect((await passwords.hash('secret')).ok).toBe(true);
  });

  it('measures native bcrypt cost 12 on this runtime', async () => {
    const hasher = new BcryptPasswordHasher();
    const sample = 'calibration-password';
    const hashStarted = performance.now();
    const hash = await hasher.hash(sample, 12);
    const hashMs = performance.now() - hashStarted;
    const matchStarted = performance.now();
    expect(await hasher.compare(sample, hash)).toBe(true);
    const matchMs = performance.now() - matchStarted;
    const mismatchStarted = performance.now();
    expect(await hasher.compare('other-password', hash)).toBe(false);
    const mismatchMs = performance.now() - mismatchStarted;
    expect(hash).toMatch(/^\$2[ab]\$12\$/);
    expect(usableBcryptVerifier(hash, 12)).toBe(true);

    const calls: Array<{
      op: 'hash' | 'compare';
      cost?: number;
      hash?: string;
    }> = [];
    const recording: PasswordHasher = {
      async hash(password, cost) {
        const value = await hasher.hash(password, cost);
        calls.push({ op: 'hash', cost });
        return value;
      },
      compare(password, passwordHash) {
        calls.push({ op: 'compare', hash: passwordHash });
        return hasher.compare(password, passwordHash);
      },
    };
    const passwords = await createPasswordVerifier(
      recording,
      { concurrency: 1, queueSize: 1, waitMs: 1_000 },
      12,
    );
    expect(calls[0]).toEqual({ op: 'hash', cost: 12 });
    expect(await passwords.verify(sample, hash, true)).toBe('match');
    expect(calls.at(-1)?.hash).toBe(hash);
    expect(await passwords.verify('other-password', null, false)).toBe(
      'mismatch',
    );
    const decoy = calls.at(-1)?.hash;
    expect(decoy).toMatch(/^\$2[ab]\$12\$/);
    expect(decoy).not.toBe(hash);
    expect(await passwords.verify('é'.repeat(37), hash, true)).toBe('rejected');
    const created = await passwords.hash('short');
    expect(created.ok).toBe(true);
    if (created.ok)
      expect(usableBcryptVerifier(created.verifier, 12)).toBe(true);
    process.stderr.write(
      `bcrypt cost 12 calibration node=${process.version} hash=${hashMs.toFixed(1)}ms match=${matchMs.toFixed(1)}ms mismatch=${mismatchMs.toFixed(1)}ms\n`,
    );
    expect(hashMs).toBeLessThan(10_000);
    expect(matchMs).toBeLessThan(10_000);
    expect(mismatchMs).toBeLessThan(10_000);
  }, 30_000);
});
