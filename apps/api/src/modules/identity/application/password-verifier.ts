import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { signInPasswordSchema } from '@agendoxa/shared';
import type { BcryptWorkloadLimits, PasswordHasher } from './ports.js';

export const DEFAULT_BCRYPT_COST = 12;

const BCRYPT_AT_COST = /^\$2[ab]\$(\d{2})\$[./A-Za-z0-9]{53}$/;

/** Usable only when the stored verifier is bcrypt at the configured cost. */
export function usableBcryptVerifier(
  value: string | null,
  cost: number,
): value is string {
  if (!value) return false;
  const match = BCRYPT_AT_COST.exec(value);
  return match !== null && Number(match[1]) === cost;
}

class BcryptBudget {
  private active = 0;
  private readonly waiters: Array<{ tryAccept: () => boolean }> = [];

  constructor(private readonly limits: BcryptWorkloadLimits) {}

  acquire(): Promise<boolean> {
    if (this.active < this.limits.concurrency) {
      this.active += 1;
      return Promise.resolve(true);
    }
    if (this.waiters.length >= this.limits.queueSize) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const deadline = performance.now() + this.limits.waitMs;
      let settled = false;
      const waiter = {
        tryAccept: () => {
          if (settled) return false;
          settled = true;
          clearTimeout(timer);
          // The timeout callback can be delayed past the deadline.
          const accepted = performance.now() < deadline;
          resolve(accepted);
          return accepted;
        },
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        resolve(false);
      }, this.limits.waitMs);
      timer.unref();
      this.waiters.push(waiter);
    });
  }

  release(): void {
    while (this.waiters.length > 0) {
      if (this.waiters.shift()?.tryAccept()) return;
    }
    this.active -= 1;
  }
}

export type PasswordVerdict = 'match' | 'mismatch' | 'rejected' | 'saturated';

export type PasswordHashResult =
  | { ok: true; verifier: string }
  | { ok: false; reason: 'rejected' | 'saturated' };

/**
 * Rejects passwords over 72 UTF-8 bytes before bcrypt, without changing
 * the value. Real and decoy compares share one bounded queue.
 */
export class PasswordVerifier {
  private readonly budget: BcryptBudget;

  constructor(
    private readonly hasher: PasswordHasher,
    private readonly decoy: string,
    readonly cost: number,
    limits: BcryptWorkloadLimits,
  ) {
    this.budget = new BcryptBudget(limits);
  }

  async verify(
    password: string,
    credentialRef: string | null,
    accountUsable: boolean,
  ): Promise<PasswordVerdict> {
    const parsed = signInPasswordSchema.safeParse(password);
    if (!parsed.success) return 'rejected';
    const hash =
      accountUsable && usableBcryptVerifier(credentialRef, this.cost)
        ? credentialRef
        : this.decoy;
    if (!(await this.budget.acquire())) return 'saturated';
    try {
      const match = await this.hasher.compare(parsed.data, hash);
      return hash === this.decoy || !match ? 'mismatch' : 'match';
    } finally {
      this.budget.release();
    }
  }

  async hash(password: string): Promise<PasswordHashResult> {
    const parsed = signInPasswordSchema.safeParse(password);
    if (!parsed.success) return { ok: false, reason: 'rejected' };
    if (!(await this.budget.acquire()))
      return { ok: false, reason: 'saturated' };
    try {
      return {
        ok: true,
        verifier: await this.hasher.hash(parsed.data, this.cost),
      };
    } finally {
      this.budget.release();
    }
  }
}

export async function createPasswordVerifier(
  hasher: PasswordHasher,
  limits: BcryptWorkloadLimits,
  cost = DEFAULT_BCRYPT_COST,
): Promise<PasswordVerifier> {
  if (!Number.isInteger(cost) || cost < 4 || cost > 31) {
    throw new RangeError('bcrypt cost must be an integer from 4 to 31');
  }
  const decoy = await hasher.hash(randomBytes(32).toString('base64url'), cost);
  return new PasswordVerifier(hasher, decoy, cost, limits);
}
