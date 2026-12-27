// WAHA restriction, cap, logout and pairing parsing. Fixtures are synthetic.

import { describe, expect, it } from 'vitest';
import {
  parseWahaSessionSignals,
  parseWahaTimelockResponse,
} from '../../src/modules/messaging/adapters/out/waha/waha-connection-signals.js';

const ENDS = 1_768_068_000;

describe('WAHA connection signals', () => {
  it('reads an active timelock with its informational end', () => {
    expect(
      parseWahaSessionSignals(
        {
          status: 'WORKING',
          data: {
            reachoutTimelock: {
              isActive: true,
              timeEnforcementEnds: String(ENDS),
              enforcementType: 'RESTRICT_ALL_COMPANIONS',
            },
          },
        },
        'WORKING',
      ),
    ).toEqual({
      restriction: 'active',
      restrictionEndsAt: new Date(ENDS * 1_000).toISOString(),
      pairing: 'linked',
    });
  });

  it('treats only an explicit inactive timelock as an end', () => {
    expect(parseWahaTimelockResponse({ isActive: false })).toEqual({
      restriction: 'ended',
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
  });

  it('reads a logout from the current payload', () => {
    expect(
      parseWahaSessionSignals(
        { status: 'FAILED', data: { reason: 'logged_out' } },
        'FAILED',
      ),
    ).toEqual({ loggedOut: true });
    expect(
      parseWahaSessionSignals({ status: 'SCAN_QR_CODE' }, 'SCAN_QR_CODE'),
    ).toEqual({ pairing: 'unlinked' });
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
