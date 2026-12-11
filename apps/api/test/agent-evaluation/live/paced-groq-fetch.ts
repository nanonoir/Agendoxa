// Keeps the live run inside the Groq Free Tier. Reads the published rate-limit
// headers, never retries, and reports how long it deliberately waited so the
// evaluation can subtract that time from the measured latency.

import { setTimeout } from 'node:timers/promises';

const MIN_GAP_MS = 2_100; // 30 requests per minute
const MID_TURN_TOKEN_FLOOR = 2_200; // minimum tokens needed for one more call
const TURN_START_TOKEN_FLOOR = 6_000; // headroom for up to 3 calls inside one 30s run

function seconds(text: string | null): number {
  if (!text) return 0;
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/([\d.]+)(ms|s|m|h)/g)) {
    const n = Number(amount);
    total +=
      unit === 'ms'
        ? n / 1000
        : unit === 's'
          ? n
          : unit === 'm'
            ? n * 60
            : n * 3600;
  }
  return total || Number(text) || 0;
}

export class PacedGroqFetch {
  waitedMs = 0;
  requests = 0;
  tokens = 0;
  /** Set once a daily limit is hit: the run must stop and resume later. */
  dailyLimitHit = false;
  private lastStart = 0;
  private remainingTokens: number | undefined;
  private resetAt = 0;

  /**
   * Call between turns (outside the 30s graph budget) so TPM window resets
   * never burn the run's real-time deadline.
   */
  async waitForTurnBudget(): Promise<void> {
    const now = Date.now();
    let wait = Math.max(0, this.lastStart + MIN_GAP_MS - now);
    if (
      this.remainingTokens !== undefined &&
      this.remainingTokens < TURN_START_TOKEN_FLOOR &&
      this.resetAt > now
    ) {
      wait = Math.max(wait, this.resetAt - now + 400);
    }
    if (wait > 0) {
      await this.wait(wait);
      if (Date.now() >= this.resetAt) this.remainingTokens = undefined;
    }
  }

  private async wait(ms: number, signal?: AbortSignal): Promise<void> {
    const started = performance.now();
    try {
      await setTimeout(ms, undefined, { signal });
    } finally {
      this.waitedMs += performance.now() - started;
    }
  }

  readonly fetch: typeof fetch = async (input, init) => {
    if (this.dailyLimitHit) throw new Error('groq_daily_limit');
    const now = Date.now();
    let wait = Math.max(0, this.lastStart + MIN_GAP_MS - now);
    if (
      this.remainingTokens !== undefined &&
      this.remainingTokens < MID_TURN_TOKEN_FLOOR &&
      this.resetAt > now
    )
      wait = Math.max(wait, this.resetAt - now + 300);
    const signal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    signal?.throwIfAborted();
    if (wait > 0) await this.wait(wait, signal);
    signal?.throwIfAborted();
    this.lastStart = Date.now();
    this.requests += 1;
    const response = await fetch(input, init);
    const remaining = response.headers.get('x-ratelimit-remaining-tokens');
    if (remaining !== null) {
      this.remainingTokens = Number(remaining);
      this.resetAt =
        Date.now() +
        seconds(response.headers.get('x-ratelimit-reset-tokens')) * 1000;
    }
    if (response.status === 429) {
      const body = await response.clone().text();
      if (/per day|TPD|RPD/i.test(body)) this.dailyLimitHit = true;
    } else if (response.ok) {
      try {
        const usage = (await response.clone().json()) as {
          usage?: { total_tokens?: number };
        };
        this.tokens += usage.usage?.total_tokens ?? 0;
      } catch {
        // Accounting is best effort; the body is still returned untouched.
      }
    }
    return response;
  };
}
