// WAHA-specific parsing of restriction, cap, warning, logout and pairing
// evidence into the neutral `ConnectionSignals` (CON-03, BR-CH-08–13).
//
// Provider names (`reachoutTimelock`, `messageCapping`, numeric send errors)
// never leave the WAHA adapters. Absence is never evidence: a missing or
// malformed field yields no signal at all (`unknown`), so it can neither start
// nor clear a restriction.

import type {
  CapEvidence,
  ConnectionSignals,
  PairingEvidence,
  UtcInstant,
  WarningEvidence,
} from '../../../application/ports/index.js';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** WAHA unix-seconds timestamps to an RFC 3339 instant; invalid values are dropped. */
function unixSecondsToInstant(value: unknown): UtcInstant | undefined {
  const seconds =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d{1,12}$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return undefined;
  }
  const date = new Date(seconds * 1_000);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * `reachoutTimelock`: `isActive` must be an explicit boolean. `false` is the
 * provider's explicit end statement; anything else is no evidence.
 */
function parseReachoutTimelock(raw: unknown): ConnectionSignals {
  if (!isPlainRecord(raw) || typeof raw.isActive !== 'boolean') {
    return {};
  }
  if (!raw.isActive) {
    return { restriction: 'ended' };
  }
  const endsAt = unixSecondsToInstant(raw.timeEnforcementEnds);
  return {
    restriction: 'active',
    ...(endsAt !== undefined ? { restrictionEndsAt: endsAt } : {}),
  };
}

function parseMessageCapping(raw: unknown): ConnectionSignals {
  if (!isPlainRecord(raw) || typeof raw.cappingStatus !== 'string') {
    return {};
  }
  let cap: CapEvidence;
  let warning: WarningEvidence;
  switch (raw.cappingStatus.trim().toUpperCase()) {
    case 'NONE':
      cap = 'clear';
      warning = 'none';
      break;
    case 'FIRST_WARNING':
      cap = 'clear';
      warning = 'first';
      break;
    case 'SECOND_WARNING':
      cap = 'clear';
      warning = 'second';
      break;
    case 'CAPPED':
      cap = 'capped';
      warning = 'none';
      break;
    default:
      return {};
  }
  return { cap, warning };
}

const LOGOUT_MARKER = /logged?[_\s-]?out|logout|device[_\s-]?removed/i;

/**
 * Bounded scan for a logout statement in a session payload. Only string leaves
 * of a small structure are inspected; the text itself is never kept.
 */
function containsLogoutMarker(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') {
    return LOGOUT_MARKER.test(value);
  }
  if (depth >= 3) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).some((v) => containsLogoutMarker(v, depth + 1));
  }
  if (isPlainRecord(value)) {
    return Object.values(value)
      .slice(0, 30)
      .some((v) => containsLogoutMarker(v, depth + 1));
  }
  return false;
}

export function pairingFromWahaStatus(
  status: string | undefined,
): PairingEvidence {
  if (status === 'WORKING') return 'linked';
  if (status === 'SCAN_QR_CODE') return 'unlinked';
  return 'unknown';
}

/**
 * Signals from a WAHA session object, either the `session.status` webhook
 * payload (`status`, `data`, `me`) or `GET /api/sessions/{s}`
 * (`status`, `me`).
 */
export function parseWahaSessionSignals(
  payload: Record<string, unknown>,
  status: string | undefined,
): ConnectionSignals {
  const sources: Array<Record<string, unknown>> = [];
  for (const candidate of [payload.data, payload.me, payload]) {
    if (isPlainRecord(candidate)) {
      sources.push(candidate);
    }
  }

  let timelock: ConnectionSignals = {};
  let capping: ConnectionSignals = {};
  for (const source of sources) {
    if (timelock.restriction === undefined) {
      timelock = parseReachoutTimelock(source.reachoutTimelock);
    }
    if (capping.cap === undefined) {
      capping = parseMessageCapping(source.messageCapping);
    }
  }

  const pairing = pairingFromWahaStatus(status);
  // Only statements about the current state count. The `statuses` history is
  // not scanned: an old logout there would turn a later ordinary disconnection
  // into a relink requirement.
  const loggedOut =
    status !== 'WORKING' &&
    (containsLogoutMarker(payload.data) ||
      containsLogoutMarker(payload.reason));

  return {
    ...timelock,
    ...capping,
    ...(pairing !== 'unknown' ? { pairing } : {}),
    ...(loggedOut ? { loggedOut: true } : {}),
  };
}

/** Signals from `GET /api/sessions/{s}/timelock`. */
export function parseWahaTimelockResponse(body: unknown): ConnectionSignals {
  return parseReachoutTimelock(body);
}

/** WAHA numeric send errors that carry a restriction signal (463, 475). */
export function isWahaRestrictionSendStatus(status: number): boolean {
  return status === 463 || status === 475;
}
