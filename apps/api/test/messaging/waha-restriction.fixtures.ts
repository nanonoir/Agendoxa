// `session.status` payloads and error bodies as the pinned WAHA/GOWS version
// (2026.11.1) builds them, with synthetic values. Taken from its public source:
// `session.abc.ts`, `ReachoutTimelockTracker.ts`, `session.gows.core.ts` and
// `AllExceptionsFilter.ts`.

export const TIMELOCK_ENDS_SECONDS = 1_768_068_000;
export const TIMELOCK_ENDS_AT = new Date(
  TIMELOCK_ENDS_SECONDS * 1_000,
).toISOString();

type SessionStatusPayload = Record<string, unknown> & {
  readonly status: string;
};

function sessionStatus(
  status: string,
  data: Record<string, unknown> | null = null,
): SessionStatusPayload {
  return {
    name: 'session',
    status,
    statuses: [{ status, timestamp: 1 }],
    data,
  };
}

function timelock(isActive: boolean) {
  return {
    enforcementType: 'RESTRICT_ALL_COMPANIONS',
    isActive,
    timeEnforcementEnds: TIMELOCK_ENDS_SECONDS,
  };
}

function failed(event: string, detail: Record<string, unknown> = {}) {
  return sessionStatus('FAILED', { reason: { ...detail, event } });
}

export const wahaTimelock = {
  active: timelock(true),
  inactive: timelock(false),
};

export const wahaSessionStatus = {
  working: sessionStatus('WORKING'),
  timelockActive: sessionStatus('WORKING', {
    reachoutTimelock: wahaTimelock.active,
  }),
  /** Emitted by WAHA's local timer at `timeEnforcementEnds`, not by WhatsApp. */
  timelockTimerExpired: sessionStatus('WORKING', {
    reachoutTimelock: wahaTimelock.inactive,
  }),
  loggedOut: failed('LoggedOut', { OnConnect: false, Reason: 401 }),
  streamReplaced: failed('StreamReplaced'),
  connectFailure: failed('ConnectFailure', { Reason: 503, Message: '' }),
  /** `Expire` is a Go `time.Duration` in JSON: nanoseconds, here one hour. */
  temporaryBan: failed('TemporaryBan', {
    Code: 101,
    Expire: 3_600_000_000_000,
  }),
  scanQr: sessionStatus('SCAN_QR_CODE'),
  passkeyRequired: sessionStatus('PASSKEY_REQUIRED', {
    challenge: 'synthetic',
  }),
};

/** HTTP 500 body of a send that the engine rejected with a numeric error. */
export function wahaSendErrorBody(details: string, text: string) {
  return {
    statusCode: 500,
    timestamp: '2026-01-10T12:00:00.000Z',
    exception: {
      message: `2 UNKNOWN: ${details}`,
      code: 2,
      details,
      metadata: {},
      name: 'Error',
      stack: `Error: 2 UNKNOWN: ${details}\n    at callErrorFromStatus`,
    },
    request: {
      path: '/api/sendText',
      method: 'POST',
      body: { session: 'session', chatId: 'recipient@lid', text },
      query: {},
    },
    version: { version: '2026.11.1', engine: 'GOWS' },
  };
}
