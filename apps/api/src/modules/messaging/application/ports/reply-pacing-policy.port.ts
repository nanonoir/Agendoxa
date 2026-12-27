// Optional pacing of automatic replies (ADR-0007, design msg-waha §B).
// Pure: no I/O, sleeping, jobs or database handles. The caller passes the
// trusted time and the scoped activity; clock and randomness are injected in
// the implementation. A connection without a policy has no waits or delays.

export const REPLY_PACING_POLICY = Symbol('REPLY_PACING_POLICY');

/** A quiet, unblocked and not busy conversation waiting for its turn. */
export interface PacingCandidate {
  readonly id: string;
  readonly externalIdentityId: string;
  /** Queue position; later messages of the customer never move it. */
  readonly queuedAt: Date;
  /** Earliest live hold or confirmation expiry, when one was reported. */
  readonly urgentUntil: Date | null;
  readonly regeneration: boolean;
  /** This number already replied to the contact. */
  readonly known: boolean;
}

/** One past start of a conversation turn on the number. */
export interface PacingStart {
  readonly externalIdentityId: string;
  readonly occurredAt: Date;
  readonly firstContact: boolean;
  readonly immediate: boolean;
  /** Spacing sampled after this start. */
  readonly gapMs: number;
}

export interface PacingAdmissionInput {
  readonly now: Date;
  readonly candidates: readonly PacingCandidate[];
  /** Starts within `historyWindowMs`, oldest first. */
  readonly starts: readonly PacingStart[];
  /** Known contacts admitted since the last new one. */
  readonly knownStreak: number;
  readonly slowStartUntil: Date | null;
  /** The provider capped first contacts of this number. */
  readonly newContactsCapped: boolean;
  /** First contacts actually sent in the window, manual and native included. */
  readonly contacted?: readonly PacingContact[];
}

/** A first contact that reached the provider (or may have). */
export interface PacingContact {
  readonly externalIdentityId: string;
  readonly occurredAt: Date;
}

export interface PacingSubmissionInput {
  readonly now: Date;
  /** Earliest send persisted at preparation. */
  readonly notBefore: Date | null;
  /** Spacing reserved by the previous send of the number. */
  readonly nextSendAt: Date | null;
  readonly externalIdentityId: string;
  /** This number already replied to the contact. */
  readonly known: boolean;
  readonly contacted: readonly PacingContact[];
}

export type PacingSubmissionDecision =
  | { readonly kind: 'send'; readonly gapMs: number }
  | { readonly kind: 'wait'; readonly until: Date };

export type PacingAdmissionDecision =
  | {
      readonly kind: 'admit';
      readonly candidateId: string;
      readonly firstContact: boolean;
      readonly immediate: boolean;
      readonly gapMs: number;
      readonly knownStreak: number;
    }
  /** `until` is null when only an external event can free the queue. */
  | { readonly kind: 'wait'; readonly until: Date | null };

export interface ReplyPacingPolicy {
  /** How far back `starts` must reach. */
  readonly historyWindowMs: number;
  /** Slow start after a link, relink or restriction end. */
  readonly slowStartMs: number;
  /** A conversation waiting this long asks for attention in the CRM. */
  readonly attentionAfterMs: number;
  admit(input: PacingAdmissionInput): PacingAdmissionDecision;
  /** Whether an automatic reply may be submitted now. */
  submit(input: PacingSubmissionInput): PacingSubmissionDecision;
  /** Spacing to reserve after a send that does not wait (manual, native). */
  gapMs(known: boolean): number;
  /** Automatic replies a new one is compared with (BR-AGT-16). */
  readonly similarity: {
    readonly count: number;
    readonly windowMs: number;
  };
  /**
   * Extra wait of a reply nearly identical to one of `recent`, sampled once;
   * zero when none is. The text is never changed or refused.
   */
  similarityDelayMs(text: string, recent: readonly string[]): number;
  /** Remaining typing time of a reply, after what generating it took. */
  typingDelayMs(characters: number, generationMs: number): number;
}
