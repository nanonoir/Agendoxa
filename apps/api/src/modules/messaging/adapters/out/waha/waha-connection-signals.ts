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
 * `reachoutTimelock` as carried by `session.status` and `me`. Only an explicit
 * `isActive: true` is evidence. `false` proves nothing here: WAHA's tracker
 * flips it with a local timer at `timeEnforcementEnds` and re-emits `WORKING`,
 * with the same shape as a real provider end.
 */
function parseReachoutTimelock(raw: unknown): ConnectionSignals {
  if (!isPlainRecord(raw) || raw.isActive !== true) {
    return {};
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

/**
 * `data.reason` of the `FAILED` status that WAHA emits for a temporary ban:
 * `{ event: 'TemporaryBan', Code, Expire }`. `Expire` is the time left as a Go
 * `time.Duration` serialized by `encoding/json`, so integer nanoseconds
 * (whatsmeow builds it from the whole seconds WhatsApp sends, 0 when missing).
 * Anything else, or less than a second, leaves the end unknown.
 */
function parseTemporaryBan(
  data: unknown,
  observedAt: UtcInstant | undefined,
): ConnectionSignals {
  if (!isPlainRecord(data) || !isPlainRecord(data.reason)) return {};
  const { event, Expire } = data.reason;
  if (event !== 'TemporaryBan') return {};
  const endsAt =
    observedAt !== undefined &&
    typeof Expire === 'number' &&
    Expire >= NANOSECONDS_PER_SECOND
      ? new Date(Date.parse(observedAt) + Expire / 1_000_000)
      : undefined;
  return {
    restriction: 'active',
    temporaryBan:
      endsAt !== undefined && !Number.isNaN(endsAt.getTime())
        ? { endsAt: endsAt.toISOString() }
        : {},
  };
}

const NANOSECONDS_PER_SECOND = 1_000_000_000;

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

/** WAHA only asks for a QR or a passkey when the device has no credentials. */
export function pairingFromWahaStatus(
  status: string | undefined,
): PairingEvidence {
  switch (status) {
    case 'WORKING':
      return 'linked';
    case 'SCAN_QR_CODE':
    case 'PASSKEY_REQUIRED':
    case 'PASSKEY_CONFIRMATION_REQUIRED':
      return 'unlinked';
    default:
      return 'unknown';
  }
}

/**
 * Signals from a WAHA session object, either the `session.status` webhook
 * payload (`status`, `data`, `me`) or `GET /api/sessions/{s}`
 * (`status`, `me`). `observedAt` dates the event: a ban states the time left,
 * so without it the end stays unknown.
 */
export function parseWahaSessionSignals(
  payload: Record<string, unknown>,
  status: string | undefined,
  observedAt?: UtcInstant,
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

  const ban =
    status === 'FAILED' ? parseTemporaryBan(payload.data, observedAt) : {};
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
    ...ban,
    ...capping,
    ...(pairing !== 'unknown' ? { pairing } : {}),
    ...(loggedOut ? { loggedOut: true } : {}),
  };
}

/**
 * Signals from `GET /api/sessions/{s}/timelock`, which queries WhatsApp. It is
 * the only WAHA source whose explicit `isActive: false` ends a restriction.
 */
export function parseWahaTimelockResponse(body: unknown): ConnectionSignals {
  return isPlainRecord(body) && body.isActive === false
    ? { restriction: 'ended' }
    : parseReachoutTimelock(body);
}

/** Signals from `GET /api/sessions/{s}/capping`, which queries WhatsApp. */
export function parseWahaCappingResponse(body: unknown): ConnectionSignals {
  return parseMessageCapping(body);
}

const RESTRICTION_SEND_ERROR = /\bserver returned error (?:463|475)\b/i;

/**
 * Restriction signal (463, 475) of a failed send. The pinned GOWS engine
 * answers HTTP 500 and states the code only in the serialized `exception`.
 * Nothing else is matched: `request.body` echoes the customer text.
 */
export function isWahaRestrictionSendError(
  status: number,
  body: unknown,
): boolean {
  if (status === 463 || status === 475) {
    return true;
  }
  if (!isPlainRecord(body) || !isPlainRecord(body.exception)) {
    return false;
  }
  const { message, details } = body.exception;
  return [message, details].some(
    (text) => typeof text === 'string' && RESTRICTION_SEND_ERROR.test(text),
  );
}
