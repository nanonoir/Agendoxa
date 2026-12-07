import { randomBytes } from 'node:crypto';
import type { Clock } from './ports.js';

export type AdmissionPolicy = 'login' | 'reauth';
export type AdmissionOutcome = 'failure' | 'success' | 'neutral';
export type AdmissionResult<T> =
  | { kind: 'throttled'; retryAfterSeconds: number }
  | { kind: 'unavailable' }
  | {
      kind: 'ok';
      value: T;
      incident: { episodeId: string; key: string } | null;
    };

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

interface Slot {
  policy: AdmissionPolicy;
  key: string;
  failures: number;
  blockedUntil: number | null;
  lastFailureAt: number | null;
  depth: number;
  tail: Promise<void>;
}

function slotId(slot: Pick<Slot, 'policy' | 'key'>): string {
  return `${slot.policy}\0${slot.key}`;
}

function blockMs(slot: Slot): number | null {
  if (slot.policy === 'reauth') return slot.failures === 5 ? 5 * MINUTE : null;
  if (slot.failures === 10) return 5 * MINUTE;
  if (slot.failures === 20) return 15 * MINUTE;
  if (slot.failures === 30) return 30 * MINUTE;
  if (slot.failures >= 40 && slot.failures % 10 === 0) return 60 * MINUTE;
  return null;
}

/**
 * In-process admission. Map updates and claim/release run synchronously on
 * the JavaScript thread, so each key only needs its own queue. A live block
 * is never evicted to make room for another key.
 */
export class AdmissionLimiter {
  private readonly slots = new Map<string, Slot>();
  private outstanding = 0;

  constructor(
    private readonly clock: Clock,
    private readonly maxKeys: number,
    private readonly maxInflight: number,
  ) {}

  async run<T>(
    policy: AdmissionPolicy,
    key: string,
    task: () => Promise<{ outcome: AdmissionOutcome; value: T }>,
  ): Promise<AdmissionResult<T>> {
    if (this.outstanding >= this.maxInflight) return { kind: 'unavailable' };
    this.outstanding += 1;
    const slot = this.reserve(policy, key);
    if (slot === null) {
      this.outstanding -= 1;
      return { kind: 'unavailable' };
    }
    slot.depth += 1;
    let release: () => void = () => undefined;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = slot.tail;
    slot.tail = turn;
    try {
      await previous;
      const now = this.clock.now().getTime();
      this.settle(slot, now);
      const retry = this.retryAfter(slot, now);
      if (retry !== null)
        return { kind: 'throttled', retryAfterSeconds: retry };
      const result = await task();
      return this.account(slot, result, this.clock.now().getTime());
    } finally {
      release();
      slot.depth -= 1;
      this.outstanding -= 1;
      this.drop(slot);
    }
  }

  private reserve(policy: AdmissionPolicy, key: string): Slot | null {
    const id = slotId({ policy, key });
    const existing = this.slots.get(id);
    if (existing) return existing;
    this.reclaim();
    if (this.slots.size >= this.maxKeys) return null;
    const slot: Slot = {
      policy,
      key,
      failures: 0,
      blockedUntil: null,
      lastFailureAt: null,
      depth: 0,
      tail: Promise.resolve(),
    };
    this.slots.set(id, slot);
    return slot;
  }

  private account<T>(
    slot: Slot,
    result: { outcome: AdmissionOutcome; value: T },
    now: number,
  ): AdmissionResult<T> {
    if (result.outcome === 'success') this.clear(slot);
    let incident: { episodeId: string; key: string } | null = null;
    if (result.outcome === 'failure') {
      slot.failures += 1;
      slot.lastFailureAt = now;
      const pause = blockMs(slot);
      if (pause !== null) slot.blockedUntil = now + pause;
      if (slot.policy === 'login' && slot.failures === 30) {
        incident = {
          episodeId: randomBytes(16).toString('hex'),
          key: slot.key,
        };
      }
    }
    return { kind: 'ok', value: result.value, incident };
  }

  /** Reauthentication clears when its block ends. Login keeps the tier. */
  private settle(slot: Slot, now: number): void {
    const blocked = slot.blockedUntil !== null && slot.blockedUntil > now;
    const blockEnded = slot.blockedUntil !== null && !blocked;
    if (slot.policy === 'reauth' && blockEnded) {
      this.clear(slot);
      return;
    }
    if (
      !blocked &&
      slot.lastFailureAt !== null &&
      now - slot.lastFailureAt >= DAY
    ) {
      this.clear(slot);
    }
  }

  private clear(slot: Slot): void {
    slot.failures = 0;
    slot.blockedUntil = null;
    slot.lastFailureAt = null;
  }

  private retryAfter(slot: Slot, now: number): number | null {
    if (slot.blockedUntil === null || slot.blockedUntil <= now) return null;
    return Math.ceil((slot.blockedUntil - now) / 1000);
  }

  private reclaim(): void {
    const now = this.clock.now().getTime();
    for (const [id, slot] of this.slots) {
      if (slot.depth > 0) continue;
      this.settle(slot, now);
      if (this.idle(slot, now)) this.slots.delete(id);
    }
  }

  private drop(slot: Slot): void {
    const now = this.clock.now().getTime();
    if (slot.depth === 0 && this.idle(slot, now)) {
      this.slots.delete(slotId(slot));
    }
  }

  private idle(slot: Slot, now: number): boolean {
    return (
      slot.failures === 0 &&
      (slot.blockedUntil === null || slot.blockedUntil <= now)
    );
  }
}
