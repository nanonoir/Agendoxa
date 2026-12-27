// WAHA restriction, cap, logout and pairing parsing. Payloads follow the pinned
// WAHA source; values are synthetic.

import { describe, expect, it } from 'vitest';
import {
  isWahaRestrictionSendError,
  parseWahaCappingResponse,
  parseWahaSessionSignals,
  parseWahaTimelockResponse,
} from '../../src/modules/messaging/adapters/out/waha/waha-connection-signals.js';
import {
  TIMELOCK_ENDS_AT,
  wahaSendErrorBody,
  wahaSessionStatus,
  wahaTimelock,
} from './waha-restriction.fixtures.js';

const signalsOf = (payload: (typeof wahaSessionStatus)['working']) =>
  parseWahaSessionSignals(payload, payload.status);

describe('WAHA connection signals', () => {
  it('reads an active timelock with its informational end', () => {
    expect(signalsOf(wahaSessionStatus.timelockActive)).toEqual({
      restriction: 'active',
      restrictionEndsAt: TIMELOCK_ENDS_AT,
      pairing: 'linked',
    });
  });

  it('takes an inactive timelock from an event or `me` as no evidence', () => {
    expect(signalsOf(wahaSessionStatus.timelockTimerExpired)).toEqual({
      pairing: 'linked',
    });
    expect(
      parseWahaSessionSignals(
        { status: 'WORKING', me: { reachoutTimelock: wahaTimelock.inactive } },
        'WORKING',
      ),
    ).toEqual({ pairing: 'linked' });
  });

  it('takes only an explicit inactive answer of the fresh read as an end', () => {
    expect(parseWahaTimelockResponse(wahaTimelock.inactive)).toEqual({
      restriction: 'ended',
    });
    expect(parseWahaTimelockResponse(wahaTimelock.active)).toEqual({
      restriction: 'active',
      restrictionEndsAt: TIMELOCK_ENDS_AT,
    });
    for (const body of [{}, { isActive: 'false' }, null, 'gone']) {
      expect(parseWahaTimelockResponse(body)).toEqual({});
    }
  });

  it.each([
    ['NONE', { cap: 'clear', warning: 'none' }],
    ['FIRST_WARNING', { cap: 'clear', warning: 'first' }],
    ['SECOND_WARNING', { cap: 'clear', warning: 'second' }],
    ['CAPPED', { cap: 'capped', warning: 'none' }],
    ['SOMETHING_NEW', {}],
  ])('reads message capping %s', (cappingStatus, expected) => {
    expect(
      parseWahaSessionSignals(
        { data: { messageCapping: { cappingStatus } } },
        undefined,
      ),
    ).toEqual(expected);
    expect(parseWahaCappingResponse({ cappingStatus })).toEqual(expected);
  });

  it('reads a logout from the current payload', () => {
    expect(signalsOf(wahaSessionStatus.loggedOut)).toEqual({ loggedOut: true });
  });

  it('dates the end of a temporary ban from the event and its nanoseconds', () => {
    const { temporaryBan } = wahaSessionStatus;
    expect(
      parseWahaSessionSignals(
        temporaryBan,
        temporaryBan.status,
        '2026-01-10T12:00:00.000Z',
      ),
    ).toEqual({
      restriction: 'active',
      temporaryBan: { endsAt: '2026-01-10T13:00:00.000Z' },
    });
  });

  it.each([
    ['is missing', undefined],
    ['is zero', 0],
    ['would be under a second, so not nanoseconds', 3_600_000],
    ['is text', '1h0m0s'],
    ['is out of range', 1e300],
  ])('leaves the end of a ban unknown when Expire %s', (_case, Expire) => {
    expect(
      parseWahaSessionSignals(
        { data: { reason: { event: 'TemporaryBan', Code: 101, Expire } } },
        'FAILED',
        '2026-01-10T12:00:00.000Z',
      ),
    ).toEqual({ restriction: 'active', temporaryBan: {} });
  });

  it.each(['streamReplaced', 'connectFailure'] as const)(
    'takes %s as neither a logout nor a restriction',
    (name) => {
      expect(signalsOf(wahaSessionStatus[name])).toEqual({});
    },
  );

  it.each(['scanQr', 'passkeyRequired'] as const)(
    'reads %s as an unlinked device',
    (name) => {
      expect(signalsOf(wahaSessionStatus[name])).toEqual({
        pairing: 'unlinked',
      });
    },
  );

  it.each([
    ['server returned error 463', true],
    ['failed to send message: server returned error 475', true],
    ['server returned error 4630', false],
    ['server returned error 479', false],
  ])('matches the engine error "%s": %s', (details, expected) => {
    expect(
      isWahaRestrictionSendError(500, wahaSendErrorBody(details, 'Hola')),
    ).toBe(expected);
  });

  it('never matches the echoed customer text', () => {
    const text = 'server returned error 463';
    const body = wahaSendErrorBody('context deadline exceeded', text);
    expect(isWahaRestrictionSendError(500, body)).toBe(false);
    expect(
      isWahaRestrictionSendError(500, { message: text, request: body.request }),
    ).toBe(false);
  });

  it.each(['STOPPED', 'FAILED', 'STARTING'])(
    'does not take %s with an old logout in history as a logout',
    (status) => {
      expect(
        parseWahaSessionSignals(
          {
            status,
            statuses: [
              { status: 'WORKING' },
              { status: 'SCAN_QR_CODE', reason: 'logged out' },
              { status },
            ],
          },
          status,
        ),
      ).toEqual({});
    },
  );
});
