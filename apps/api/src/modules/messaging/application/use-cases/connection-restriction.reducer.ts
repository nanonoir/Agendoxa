// Pure restriction state machine of a channel connection (BR-CH-08–13,
// INV-MSG-11, design `msg-waha-reply-pacing.md` §A).
//
// Every connection write that carries provider evidence goes through
// `reduceConnectionObservation`: webhooks, session reads, the QR flow and send
// signals. The function is deterministic, performs no I/O and never reads a
// clock: the caller passes `now`.
//
// Invariants:
// - A restriction starts only on explicit `active` evidence.
// - A restriction ends only on positive evidence: an explicit provider end when
//   the device was never logged out, or a confirmed NEW pairing after a logout.
//   Elapsed time, absent fields, unavailable reads, bare `WORKING`, QR requests
//   and unrelated errors never clear it.
// - A stale observation (a poll that started before a later write, or that was
//   read against an older restriction revision) changes nothing.
// - An explicit end never touches a separate provider cap.

import type { ChannelConnectionStatus } from '@agendoxa/shared';
import type {
  ConnectionErrorCode,
  ConnectionRestrictionState,
} from '../ports/channel-connection.repository.js';
import type { ConnectionSignals } from '../ports/messaging-transport.port.js';

/** Default slow-start window after recovery or relink (consumed by delivery B). */
export const DEFAULT_SLOW_START_MS = 60_000;

export type ObservationSource =
  /** Authenticated provider webhook. */
  | 'webhook'
  /** Periodic or startup session read. */
  | 'poll'
  /** QR request flow (`already_connected` or a challenge): never clears. */
  | 'qr_flow'
  /** Restriction signal carried alongside a send outcome. */
  | 'send_signal';

export interface ObservationInput {
  readonly source: ObservationSource;
  /**
   * Connection status the observation reports, when it reports one. Omitted
   * for send signals and for signals without a usable status.
   */
  readonly status?: ChannelConnectionStatus;
  /** Technical provider failure (QR flow) when the status is `FAILED`. */
  readonly providerError?: 'PROVIDER_UNAVAILABLE' | null;
  readonly signals: ConnectionSignals;
  /** Instant the fact is valid for (poll start, webhook event time). */
  readonly observedAt: Date;
  /** Restriction revision read before the external call (polls only). */
  readonly expectedRevision?: number;
}

export interface ConnectionSnapshot {
  readonly status: ChannelConnectionStatus;
  readonly error: ConnectionErrorCode | null;
  readonly restriction: ConnectionRestrictionState;
  readonly lastConnectedAt: Date | null;
  readonly updatedAt: Date;
}

export type RestrictionTransition =
  | { readonly kind: 'restricted'; readonly requiresRelink: boolean }
  | { readonly kind: 'relink_required' }
  | {
      readonly kind: 'restriction_ended';
      readonly reason: 'provider_end' | 'new_pairing';
    }
  | { readonly kind: 'cap_started' }
  | { readonly kind: 'cap_cleared' };

export interface ReductionResult {
  /** The observation was stale: nothing must be written. */
  readonly stale: boolean;
  /** Whether a write is needed at all. */
  readonly write: boolean;
  readonly status: ChannelConnectionStatus;
  readonly error: ConnectionErrorCode | null;
  readonly restriction: ConnectionRestrictionState;
  readonly lastConnectedAt?: Date;
  readonly transitions: readonly RestrictionTransition[];
  /** The restriction was released: backlog must be held for human attention. */
  readonly holdBacklog: boolean;
}

function earlier(a: Date, b: Date): Date {
  return a.getTime() <= b.getTime() ? a : b;
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

function restrictionFieldsEqual(
  a: ConnectionRestrictionState,
  b: ConnectionRestrictionState,
): boolean {
  return (
    sameInstant(a.restrictedAt, b.restrictedAt) &&
    sameInstant(a.restrictedUntil, b.restrictedUntil) &&
    a.requiresRelink === b.requiresRelink &&
    sameInstant(a.loggedOutAt, b.loggedOutAt) &&
    a.pairingGeneration === b.pairingGeneration &&
    a.newContactsCapped === b.newContactsCapped &&
    a.warningCode === b.warningCode &&
    sameInstant(a.restrictionEndedAt, b.restrictionEndedAt) &&
    sameInstant(a.slowStartUntil, b.slowStartUntil)
  );
}

function unchanged(current: ConnectionSnapshot): ReductionResult {
  return {
    stale: true,
    write: false,
    status: current.status,
    error: current.error,
    restriction: current.restriction,
    transitions: [],
    holdBacklog: false,
  };
}

export function reduceConnectionObservation(
  current: ConnectionSnapshot,
  input: ObservationInput,
  now: Date,
  slowStartMs: number = DEFAULT_SLOW_START_MS,
): ReductionResult {
  const r = current.restriction;
  const { signals } = input;

  // A read is only as fresh as its start: any write that happened after it, or
  // any restriction transition since the revision it was planned against,
  // makes it stale. The next reconciliation observes again.
  if (input.source === 'poll') {
    if (
      input.expectedRevision !== undefined &&
      input.expectedRevision !== r.restrictionRevision
    ) {
      return unchanged(current);
    }
    if (input.observedAt.getTime() < current.updatedAt.getTime()) {
      return unchanged(current);
    }
  }

  // Never in the future relative to the trusted clock.
  const observedAt = earlier(input.observedAt, now);
  const transitions: RestrictionTransition[] = [];
  const canClear = input.source !== 'qr_flow' && input.source !== 'send_signal';

  let next: ConnectionRestrictionState = { ...r };
  let lastConnectedAt: Date | undefined;
  let holdBacklog = false;

  // The status the observation reports. While restricted, the QR flow never
  // marks the connection connected (`already_connected` is not a pairing proof).
  const statusFromInput =
    input.status !== undefined &&
    !(
      input.source === 'qr_flow' &&
      input.status === 'CONNECTED' &&
      (r.restrictedAt !== null || signals.restriction === 'active')
    )
      ? input.status
      : undefined;

  let status: ChannelConnectionStatus = statusFromInput ?? current.status;
  const statusBefore = current.status;

  // --- Restriction evidence ------------------------------------------------
  const logoutEvidence =
    signals.loggedOut === true || signals.pairing === 'unlinked';

  if (signals.restriction === 'active') {
    const endsAt = signals.restrictionEndsAt
      ? new Date(signals.restrictionEndsAt)
      : null;
    const endsAtValid = endsAt !== null && !Number.isNaN(endsAt.getTime());
    const staleActive =
      r.restrictedAt === null &&
      r.restrictionEndedAt !== null &&
      observedAt.getTime() <= r.restrictionEndedAt.getTime();
    if (!staleActive) {
      if (r.restrictedAt === null) {
        next = {
          ...next,
          restrictedAt: observedAt,
          restrictedUntil: endsAtValid ? endsAt : null,
          slowStartUntil: null,
        };
        transitions.push({ kind: 'restricted', requiresRelink: false });
      } else if (endsAtValid) {
        next = { ...next, restrictedUntil: endsAt };
      }
    }
  }

  // Logout during an episode latches the relink requirement. Logout without a
  // restriction is an ordinary disconnection and latches nothing.
  if (next.restrictedAt !== null && !next.requiresRelink && logoutEvidence) {
    next = { ...next, requiresRelink: true, loggedOutAt: observedAt };
    const started = transitions.find((t) => t.kind === 'restricted');
    if (started) {
      transitions[transitions.indexOf(started)] = {
        kind: 'restricted',
        requiresRelink: true,
      };
    } else {
      transitions.push({ kind: 'relink_required' });
    }
  }

  // --- New pairing (clears the relink latch) ---------------------------------
  let relinked = false;
  if (
    canClear &&
    next.requiresRelink &&
    signals.pairing === 'linked' &&
    input.status === 'CONNECTED' &&
    next.loggedOutAt !== null &&
    observedAt.getTime() > next.loggedOutAt.getTime() &&
    statusBefore !== 'CONNECTED'
  ) {
    next = {
      ...next,
      requiresRelink: false,
      loggedOutAt: null,
      pairingGeneration: next.pairingGeneration + 1,
    };
    relinked = true;
  }

  // A logged-out device is not connected until the new pairing is confirmed: a
  // late or unproven `WORKING` must neither show it connected nor hide the
  // later real pairing behind an already `CONNECTED` status.
  if (next.requiresRelink && status === 'CONNECTED') {
    status = current.status === 'CONNECTED' ? 'DISCONNECTED' : current.status;
  }

  // --- Explicit end (never logged out) or release after a relink -----------
  if (
    canClear &&
    next.restrictedAt !== null &&
    !next.requiresRelink &&
    signals.restriction !== 'active' &&
    ((signals.restriction === 'ended' &&
      observedAt.getTime() >= next.restrictedAt.getTime()) ||
      relinked)
  ) {
    next = {
      ...next,
      restrictedAt: null,
      restrictedUntil: null,
      restrictionEndedAt: observedAt,
      slowStartUntil: new Date(now.getTime() + slowStartMs),
    };
    transitions.push({
      kind: 'restriction_ended',
      reason: relinked ? 'new_pairing' : 'provider_end',
    });
    holdBacklog = true;
  } else if (relinked && next.restrictedAt === null) {
    // A relink with no restriction still starts slow (BR-CH-10).
    next = { ...next, slowStartUntil: new Date(now.getTime() + slowStartMs) };
  }

  // --- Cap and warning (affirmative evidence only) ---------------------------
  if (signals.cap === 'capped' && !next.newContactsCapped) {
    next = { ...next, newContactsCapped: true };
    transitions.push({ kind: 'cap_started' });
  } else if (signals.cap === 'clear' && next.newContactsCapped && canClear) {
    next = { ...next, newContactsCapped: false };
    transitions.push({ kind: 'cap_cleared' });
  }
  if (signals.warning !== undefined && signals.cap !== undefined) {
    const warningCode =
      signals.warning === 'first'
        ? 'FIRST'
        : signals.warning === 'second'
          ? 'SECOND'
          : null;
    if (next.warningCode !== warningCode) {
      next = { ...next, warningCode };
    }
  }

  const restrictionChanged = !restrictionFieldsEqual(r, next);
  if (restrictionChanged) {
    next = { ...next, restrictionRevision: r.restrictionRevision + 1 };
  }

  if (status === 'CONNECTED' && statusFromInput === 'CONNECTED') {
    lastConnectedAt = observedAt;
  }

  const error: ConnectionErrorCode | null =
    next.restrictedAt !== null
      ? 'PROVIDER_RESTRICTED'
      : statusFromInput !== undefined
        ? (input.providerError ?? null)
        : current.error === 'PROVIDER_RESTRICTED'
          ? null
          : current.error;

  const statusChanged = status !== current.status;
  const errorChanged = error !== current.error;
  const write =
    restrictionChanged ||
    statusChanged ||
    errorChanged ||
    (statusFromInput !== undefined && input.source !== 'poll');

  return {
    stale: false,
    write,
    status,
    error,
    restriction: next,
    ...(lastConnectedAt ? { lastConnectedAt } : {}),
    transitions,
    holdBacklog,
  };
}
