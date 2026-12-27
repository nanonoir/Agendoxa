// WAHA reply pacing profile (BR-AGT-07–16, design msg-waha "Deployment
// profile"). Deployment-wide defaults live here; `WAHA_PACING_*` variables are
// optional overrides, validated at startup and never required.

import type {
  PacingAdmissionDecision,
  PacingAdmissionInput,
  PacingCandidate,
  PacingSubmissionDecision,
  PacingSubmissionInput,
  ReplyPacingPolicy,
} from '../../../application/ports/reply-pacing-policy.port.js';
import { isNearDuplicate } from '../../../domain/reply-similarity.js';

const DEFAULTS = {
  BURST: 3,
  BURST_WINDOW_SECONDS: 60,
  KNOWN_PER_NEW: 3,
  SLOW_START_BURST: 1,
  SLOW_START_SECONDS: 60,
  NEW_GAP_MIN_SECONDS: 20,
  NEW_GAP_MAX_SECONDS: 40,
  KNOWN_GAP_MIN_SECONDS: 3,
  KNOWN_GAP_MAX_SECONDS: 8,
  NEW_LIMIT: 20,
  NEW_WINDOW_MINUTES: 60,
  ATTENTION_MINUTES: 15,
  TYPING_MS_PER_CHAR: 60,
  TYPING_MIN_MS: 3000,
  TYPING_MAX_MS: 12_000,
  SIMILARITY_COUNT: 20,
  SIMILARITY_WINDOW_MINUTES: 60,
  SIMILARITY_PERCENT: 85,
  EXTRA_MIN_SECONDS: 30,
  EXTRA_MAX_SECONDS: 60,
} as const;

export type WahaPacingConfig = {
  readonly [K in keyof typeof DEFAULTS]: number;
};

const RANGES = [
  ['NEW_GAP_MIN_SECONDS', 'NEW_GAP_MAX_SECONDS'],
  ['KNOWN_GAP_MIN_SECONDS', 'KNOWN_GAP_MAX_SECONDS'],
  ['SLOW_START_BURST', 'BURST'],
  ['TYPING_MIN_MS', 'TYPING_MAX_MS'],
  ['EXTRA_MIN_SECONDS', 'EXTRA_MAX_SECONDS'],
] as const;

/** Positive integers and ordered ranges; anything else stops the startup. */
export function readWahaPacingConfig(
  env: Readonly<Record<string, string | undefined>>,
): WahaPacingConfig {
  const config: Record<string, number> = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    const raw = env[`WAHA_PACING_${key}`]?.trim();
    if (!raw) continue;
    const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`WAHA_PACING_${key} must be a positive integer`);
    }
    config[key] = value;
  }
  for (const [min, max] of RANGES) {
    if (config[min]! > config[max]!) {
      throw new Error(`WAHA_PACING_${min} must not exceed WAHA_PACING_${max}`);
    }
  }
  if (config.SIMILARITY_PERCENT! > 100) {
    throw new Error('WAHA_PACING_SIMILARITY_PERCENT must not exceed 100');
  }
  return config as WahaPacingConfig;
}

function byQueue(a: PacingCandidate, b: PacingCandidate): number {
  return (
    a.queuedAt.getTime() - b.queuedAt.getTime() || a.id.localeCompare(b.id)
  );
}

export class WahaReplyPacingPolicy implements ReplyPacingPolicy {
  readonly historyWindowMs: number;
  readonly slowStartMs: number;
  readonly attentionAfterMs: number;
  readonly similarity: ReplyPacingPolicy['similarity'];

  constructor(
    private readonly config: WahaPacingConfig = readWahaPacingConfig({}),
    private readonly random: () => number = Math.random,
  ) {
    this.slowStartMs = config.SLOW_START_SECONDS * 1000;
    this.attentionAfterMs = config.ATTENTION_MINUTES * 60_000;
    this.similarity = {
      count: config.SIMILARITY_COUNT,
      windowMs: config.SIMILARITY_WINDOW_MINUTES * 60_000,
    };
    this.historyWindowMs = Math.max(
      config.BURST_WINDOW_SECONDS * 1000,
      config.NEW_WINDOW_MINUTES * 60_000,
      config.NEW_GAP_MAX_SECONDS * 1000,
      config.KNOWN_GAP_MAX_SECONDS * 1000,
    );
  }

  admit(input: PacingAdmissionInput): PacingAdmissionDecision {
    const { config } = this;
    const now = input.now.getTime();

    // First-contact ceiling: distinct new contacts in the rolling window.
    const newWindowMs = config.NEW_WINDOW_MINUTES * 60_000;
    const newStarts = input.starts.filter(
      (s) => s.firstContact && s.occurredAt.getTime() > now - newWindowMs,
    );
    // Admitted reservations and actual sends, each contact once.
    const newContacts = [
      ...newStarts,
      ...(input.contacted ?? []).filter(
        (s) => s.occurredAt.getTime() > now - newWindowMs,
      ),
    ];
    const counted = new Set(newContacts.map((s) => s.externalIdentityId));
    const full = counted.size >= config.NEW_LIMIT;
    const allowed = input.candidates.filter(
      (c) =>
        c.known ||
        (!input.newContactsCapped &&
          (!full || counted.has(c.externalIdentityId))),
    );
    const candidate = this.choose(allowed, input);
    if (!candidate) {
      // Only the rolling ceiling frees itself; a provider cap needs evidence.
      const waitingForCeiling =
        full && !input.newContactsCapped && input.candidates.length > 0;
      return {
        kind: 'wait',
        until: waitingForCeiling
          ? new Date(
              Math.min(...newContacts.map((s) => s.occurredAt.getTime())) +
                newWindowMs,
            )
          : null,
      };
    }

    // Immediate only for a candidate that never had to wait for the allowance.
    // The window reaches back from its arrival, not from now: starts that leave
    // the rolling window, or a newcomer served in between, never turn a queued
    // conversation into an immediate one.
    const queuedAt = candidate.queuedAt.getTime();
    const since = queuedAt - config.BURST_WINDOW_SECONDS * 1000;
    const burst =
      input.slowStartUntil && input.slowStartUntil.getTime() > queuedAt
        ? config.SLOW_START_BURST
        : config.BURST;
    const immediate =
      input.starts.filter((s) => s.occurredAt.getTime() > since).length <
        burst &&
      !input.starts.some(
        (s) => !s.immediate && s.occurredAt.getTime() > queuedAt,
      );
    if (!immediate) {
      // Every earlier start keeps its own gap: a known contact served in
      // between must not shorten the spacing owed to a new one.
      const next = Math.max(
        ...input.starts.map((s) => s.occurredAt.getTime() + s.gapMs),
      );
      if (now < next) return { kind: 'wait', until: new Date(next) };
    }

    return {
      kind: 'admit',
      candidateId: candidate.id,
      firstContact: !candidate.known,
      immediate,
      gapMs: this.gapMs(candidate.known),
      knownStreak: candidate.known ? input.knownStreak + 1 : 0,
    };
  }

  gapMs(known: boolean): number {
    const { config } = this;
    const [min, max] = known
      ? [config.KNOWN_GAP_MIN_SECONDS, config.KNOWN_GAP_MAX_SECONDS]
      : [config.NEW_GAP_MIN_SECONDS, config.NEW_GAP_MAX_SECONDS];
    return this.sampleMs(min, max);
  }

  similarityDelayMs(text: string, recent: readonly string[]): number {
    const { config } = this;
    return isNearDuplicate(text, recent, config.SIMILARITY_PERCENT)
      ? this.sampleMs(config.EXTRA_MIN_SECONDS, config.EXTRA_MAX_SECONDS)
      : 0;
  }

  private sampleMs(minSeconds: number, maxSeconds: number): number {
    return Math.round(
      (minSeconds + this.random() * (maxSeconds - minSeconds)) * 1000,
    );
  }

  typingDelayMs(characters: number, generationMs: number): number {
    const { config } = this;
    const typing = Math.min(
      config.TYPING_MAX_MS,
      Math.max(config.TYPING_MIN_MS, characters * config.TYPING_MS_PER_CHAR),
    );
    return Math.max(0, typing - generationMs);
  }

  submit(input: PacingSubmissionInput): PacingSubmissionDecision {
    const { config } = this;
    const now = input.now.getTime();
    const windowMs = config.NEW_WINDOW_MINUTES * 60_000;
    let earliest = Math.max(
      input.notBefore?.getTime() ?? 0,
      input.nextSendAt?.getTime() ?? 0,
    );
    // The first-contact ceiling again, without counting this contact twice.
    if (!input.known) {
      const recent = input.contacted.filter(
        (c) => c.occurredAt.getTime() > now - windowMs,
      );
      const counted = new Set(recent.map((c) => c.externalIdentityId));
      if (
        !counted.has(input.externalIdentityId) &&
        counted.size >= config.NEW_LIMIT
      ) {
        earliest = Math.max(
          earliest,
          Math.min(...recent.map((c) => c.occurredAt.getTime())) + windowMs,
        );
      }
    }
    return now < earliest
      ? { kind: 'wait', until: new Date(earliest) }
      : { kind: 'send', gapMs: this.gapMs(input.known) };
  }

  /**
   * Live expiries first, then regenerations, then known contacts with one new
   * after `KNOWN_PER_NEW` of them; first in, first out within each group.
   */
  private choose(
    allowed: readonly PacingCandidate[],
    input: PacingAdmissionInput,
  ): PacingCandidate | undefined {
    const queue = [...allowed].sort(byQueue);
    const urgent = queue.find(
      (c) =>
        c.urgentUntil !== null && c.urgentUntil.getTime() > input.now.getTime(),
    );
    if (urgent) return urgent;
    const regeneration = queue.find((c) => c.regeneration);
    if (regeneration) return regeneration;
    const known = queue.find((c) => c.known);
    const fresh = queue.find((c) => !c.known);
    if (fresh && input.knownStreak >= this.config.KNOWN_PER_NEW) return fresh;
    return known ?? fresh;
  }
}
