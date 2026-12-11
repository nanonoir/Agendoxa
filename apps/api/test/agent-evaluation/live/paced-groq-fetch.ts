// Keeps the live run inside the Groq Free Tier. Reads the published rate-limit
// headers, never retries, and reports how long it deliberately waited so the
// evaluation can subtract that time from the measured latency.

const MIN_GAP_MS = 2_200; // 30 requests per minute
const TOKENS_PER_CALL = 4_500; // conservative reserve against the token window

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

  readonly fetch: typeof fetch = async (input, init) => {
    if (this.dailyLimitHit) throw new Error('groq_daily_limit');
    const now = Date.now();
    let wait = Math.max(0, this.lastStart + MIN_GAP_MS - now);
    if (
      this.remainingTokens !== undefined &&
      this.remainingTokens < TOKENS_PER_CALL
    )
      wait = Math.max(wait, this.resetAt - now + 300);
    if (wait > 0) {
      this.waitedMs += wait;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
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
