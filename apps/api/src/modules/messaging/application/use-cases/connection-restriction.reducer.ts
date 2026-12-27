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
// - A restriction ends only on positive evidence: an explicit provider end from
//   a fresh read (`poll`) when the device was never logged out, or a confirmed
//   NEW pairing after a logout. The end of a temporary ban is not one: it only
//   allows the QR request again. Elapsed time, pushed or cached end statements,
//   absent fields, unavailable reads, bare `WORKING`, QR requests and unrelated
//   errors never clear it.
// - A pairing is new only if the device was seen unlinked after the logout. That
//   observation is kept as `AWAITING_QR` until a link is confirmed, so every
//   genuine link or relink starts slow.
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
  /**
   * QR request flow (`already_connected` or a challenge): never clears. An
   * issued challenge does prove that the device is unlinked.
   */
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

function later(a: Date, b: Date | null): Date {
  return b !== null && b.getTime() > a.getTime() ? b : a;
}

function laterEnd(a: Date | null, b: Date | null): Date | null {
  if (a === null || b === null) return a ?? b;
  return a.getTime() >= b.getTime() ? a : b;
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
    sameInstant(a.bannedUntil, b.bannedUntil) &&
    a.requiresRelink === b.requiresRelink &&
    sameInstant(a.loggedOutAt, b.loggedOutAt) &&
    a.pairingGeneration === b.pairingGeneration &&
    a.newContactsCapped === b.newContactsCapped &&
    a.warningCode === b.warningCode &&
    sameInstant(a.restrictionEndedAt, b.restrictionEndedAt) &&
    sameInstant(a.slowStartUntil, b.slowStartUntil)
  );
}

/** A temporary ban with a known end that has not passed (BR-CH-09). */
export function isReconnectBlocked(
  restriction: ConnectionRestrictionState,
  now: Date,
): boolean {
  return (
    restriction.restrictedAt !== null &&
    restriction.bannedUntil !== null &&
    restriction.bannedUntil.getTime() > now.getTime()
  );
}

function instantOf(value: string | undefined): Date | null {
  const date = value === undefined ? null : new Date(value);
  return date === null || Number.isNaN(date.getTime()) ? null : date;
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
  // The device was already seen unlinked while this relink was pending.
  const pairingPending = r.requiresRelink && current.status === 'AWAITING_QR';

  // An unlinked device stays pending until a provider observation confirms the
  // link: the starting and stopped statuses in between are not a reconnect. A
  // failed QR request still reports its failure.
  if (
    current.status === 'AWAITING_QR' &&
    status !== 'CONNECTED' &&
    input.source !== 'qr_flow'
  ) {
    status = 'AWAITING_QR';
  }

  // --- Restriction evidence ------------------------------------------------
  // A QR or logout event older than the last confirmed connection or logout
  // belongs to an earlier pairing.
  const pairingBoundary = Math.max(
    current.lastConnectedAt?.getTime() ?? 0,
    r.loggedOutAt?.getTime() ?? 0,
  );
  const currentPairing = observedAt.getTime() >= pairingBoundary;
  const unlinked = signals.pairing === 'unlinked' && currentPairing;
  const logoutEvidence =
    unlinked || (signals.loggedOut === true && currentPairing);
  let activeEvidence = false;
  if (unlinked) status = 'AWAITING_QR';

  if (signals.restriction === 'active') {
    const endsAt = instantOf(signals.restrictionEndsAt);
    const banEndsAt = instantOf(signals.temporaryBan?.endsAt);
    const staleActive =
      r.restrictedAt === null &&
      r.restrictionEndedAt !== null &&
      observedAt.getTime() <= r.restrictionEndedAt.getTime();
    if (!staleActive) {
      activeEvidence = true;
      if (r.restrictedAt === null) {
        next = {
          ...next,
          restrictedAt: observedAt,
          restrictedUntil: endsAt,
          bannedUntil: banEndsAt,
          slowStartUntil: null,
        };
        transitions.push({ kind: 'restricted', requiresRelink: false });
      } else {
        // A newer statement without an end never forgets a known one.
        // Ban webhooks can arrive late and out of order: within an episode the
        // furthest reported end wins, so an older ban never shortens a newer one.
        next = {
          ...next,
          restrictedUntil: endsAt ?? next.restrictedUntil,
          bannedUntil: laterEnd(banEndsAt, next.bannedUntil),
        };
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
  } else if (next.requiresRelink && unlinked && !pairingPending) {
    // The new pairing can only come after the device was seen unlinked.
    next = { ...next, loggedOutAt: later(observedAt, next.loggedOutAt) };
  }

  // --- New pairing (clears the relink latch) ---------------------------------
  let relinked = false;
  if (
    canClear &&
    pairingPending &&
    signals.pairing === 'linked' &&
    input.status === 'CONNECTED' &&
    next.loggedOutAt !== null &&
    observedAt.getTime() > next.loggedOutAt.getTime()
  ) {
    next = {
      ...next,
      requiresRelink: false,
      loggedOutAt: null,
      pairingGeneration: next.pairingGeneration + 1,
    };
    relinked = true;
  }

  // A logged-out device is not connected until the new pairing is confirmed.
  // Once seen unlinked it stays `AWAITING_QR`: a restart or an expired QR in
  // between must not lose the proof the later pairing needs.
  if (next.requiresRelink) {
    if (unlinked || pairingPending) {
      status = 'AWAITING_QR';
    } else if (status === 'CONNECTED' || status === 'AWAITING_QR') {
      status = current.status === 'FAILED' ? 'FAILED' : 'DISCONNECTED';
    }
  }

  // --- Explicit end (never logged out) or release after a relink -----------
  if (
    canClear &&
    next.restrictedAt !== null &&
    !next.requiresRelink &&
    signals.restriction !== 'active' &&
    ((signals.restriction === 'ended' &&
      input.source === 'poll' &&
      observedAt.getTime() >= next.restrictedAt.getTime()) ||
      relinked)
  ) {
    next = {
      ...next,
      restrictedAt: null,
      restrictedUntil: null,
      bannedUntil: null,
      restrictionEndedAt: observedAt,
      slowStartUntil: new Date(now.getTime() + slowStartMs),
    };
    transitions.push({
      kind: 'restriction_ended',
      reason: relinked ? 'new_pairing' : 'provider_end',
    });
    holdBacklog = true;
  } else if (
    next.restrictedAt === null &&
    (relinked ||
      (status === 'CONNECTED' &&
        current.status !== 'CONNECTED' &&
        (current.status === 'AWAITING_QR' || current.lastConnectedAt === null)))
  ) {
    // A link or relink with no restriction still starts slow (BR-AGT-10),
    // whichever observation sees it first: a QR request can report the device
    // connected before the webhook does. An ordinary reconnect was connected
    // before and was not waiting for a QR.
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
    // Repeated active evidence must still outdate a read already in flight.
    (activeEvidence && input.source !== 'poll') ||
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
