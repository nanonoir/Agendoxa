// Restriction state machine (BR-CH-08–13, INV-MSG-11, EJ-71, EJ-72).

import { describe, expect, it } from 'vitest';
import { NO_RESTRICTION } from '../ports/channel-connection.repository.js';
import {
  isReconnectBlocked,
  reduceConnectionObservation,
  type ConnectionSnapshot,
  type ObservationInput,
} from './connection-restriction.reducer.js';

const T0 = Date.parse('2026-01-10T12:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms);
const HOUR = 3_600_000;

const connected: ConnectionSnapshot = {
  status: 'CONNECTED',
  error: null,
  restriction: NO_RESTRICTION,
  lastConnectedAt: at(-HOUR),
  updatedAt: at(-HOUR),
};

function observe(
  current: ConnectionSnapshot,
  ms: number,
  input: Partial<ObservationInput> = {},
) {
  const result = reduceConnectionObservation(
    current,
    { source: 'webhook', signals: {}, observedAt: at(ms), ...input },
    at(ms),
  );
  const next: ConnectionSnapshot = result.write
    ? {
        status: result.status,
        error: result.error,
        restriction: result.restriction,
        lastConnectedAt: result.lastConnectedAt ?? current.lastConnectedAt,
        updatedAt: at(ms),
      }
    : current;
  return { result, next };
}

const timelock = (ms = 0, current = connected) =>
  observe(current, ms, {
    status: 'CONNECTED',
    signals: {
      restriction: 'active',
      restrictionEndsAt: at(6 * HOUR).toISOString(),
      pairing: 'linked',
    },
  });

/** Incident: timelock active, device logged out 0.3 s later (WAHA `FAILED`). */
const incident = () =>
  observe(timelock().next, 300, {
    status: 'DISCONNECTED',
    signals: { loggedOut: true },
  });

/** `SCAN_QR_CODE`, seen by webhook or poll. */
const scanQr = (current: ConnectionSnapshot, ms: number) =>
  observe(current, ms, {
    status: 'DISCONNECTED',
    signals: { pairing: 'unlinked' },
  });

/** A challenge issued by our own QR request. */
const issueQr = (current: ConnectionSnapshot, ms: number) =>
  observe(current, ms, {
    source: 'qr_flow',
    status: 'AWAITING_QR',
    signals: { pairing: 'unlinked' },
  });

/** Exactly what the adapter reports for `WORKING`, new pairing or not. */
const working = (
  current: ConnectionSnapshot,
  ms: number,
  source: 'webhook' | 'poll' = 'webhook',
) =>
  observe(current, ms, {
    source,
    status: 'CONNECTED',
    signals: { pairing: 'linked' },
  });

/** A fresh provider read stating the end. */
const freshEnd = (
  current: ConnectionSnapshot,
  ms: number,
  input: Partial<ObservationInput> = {},
) =>
  observe(current, ms, {
    source: 'poll',
    signals: { restriction: 'ended' },
    ...input,
  });

describe('reduceConnectionObservation', () => {
  it('restricts and latches the relink requirement on the incident sequence', () => {
    const first = timelock();
    expect(first.result.transitions).toEqual([
      { kind: 'restricted', requiresRelink: false },
    ]);
    const { result } = incident();
    expect(result.error).toBe('PROVIDER_RESTRICTED');
    expect(result.status).toBe('DISCONNECTED');
    expect(result.restriction.requiresRelink).toBe(true);
    expect(result.transitions).toEqual([{ kind: 'relink_required' }]);
  });

  it.each<[string, Partial<ObservationInput>]>([
    [
      'a generic WORKING webhook',
      { status: 'CONNECTED', signals: { pairing: 'linked' } },
    ],
    [
      'a generic WORKING poll',
      { source: 'poll', status: 'CONNECTED', signals: { pairing: 'linked' } },
    ],
    [
      'a later explicit end',
      {
        source: 'poll',
        status: 'CONNECTED',
        signals: { pairing: 'linked', restriction: 'ended' },
      },
    ],
    [
      'a QR request already_connected',
      {
        source: 'qr_flow',
        status: 'CONNECTED',
        signals: { pairing: 'linked' },
      },
    ],
    ['missing fields', {}],
    [
      'a poll long after the announced end',
      { source: 'poll', status: 'DISCONNECTED' },
    ],
  ])('keeps the logged-out restriction after %s', (_name, input) => {
    const { result } = observe(incident().next, 24 * HOUR, input);
    expect(result.error).toBe('PROVIDER_RESTRICTED');
    expect(result.restriction.requiresRelink).toBe(true);
    expect(result.restriction.restrictedAt).toEqual(at(0));
    expect(result.status).not.toBe('CONNECTED');
    expect(result.transitions).toEqual([]);
  });

  it('does not clear on a QR challenge alone', () => {
    const { result } = issueQr(incident().next, HOUR);
    expect(result).toMatchObject({
      status: 'AWAITING_QR',
      error: 'PROVIDER_RESTRICTED',
      transitions: [],
    });
  });

  it.each([
    ['the QR status', scanQr],
    ['our own challenge when the QR webhook is lost', issueQr],
  ])('clears on a confirmed new pairing after %s', (_name, unlinked) => {
    const pending = unlinked(incident().next, HOUR - 60_000);
    expect(pending.result.status).toBe('AWAITING_QR');
    const { result } = working(pending.next, HOUR);
    expect(result).toMatchObject({
      status: 'CONNECTED',
      error: null,
      holdBacklog: true,
      transitions: [{ kind: 'restriction_ended', reason: 'new_pairing' }],
    });
    expect(result.restriction).toMatchObject({
      restrictedAt: null,
      requiresRelink: false,
      pairingGeneration: 1,
      restrictionEndedAt: at(HOUR),
      slowStartUntil: at(HOUR + 60_000),
    });
  });

  it('keeps the unlinked proof through a restart before the pairing', () => {
    let current = scanQr(incident().next, HOUR).next;
    for (const status of ['DISCONNECTED', 'FAILED'] as const) {
      current = observe(current, HOUR + 1_000, { status }).next;
      expect(current.status).toBe('AWAITING_QR');
    }
    expect(
      working(current, HOUR + 60_000, 'poll').result.restriction.restrictedAt,
    ).toBeNull();
  });

  it('recovers a lost logout: the QR latches the relink and the pairing clears', () => {
    const lost = observe(timelock().next, 1_000, { status: 'DISCONNECTED' });
    expect(lost.next.restriction.requiresRelink).toBe(false);
    for (const unlinked of [scanQr, issueQr]) {
      const pending = unlinked(lost.next, HOUR);
      expect(pending.result).toMatchObject({
        status: 'AWAITING_QR',
        error: 'PROVIDER_RESTRICTED',
        restriction: { requiresRelink: true },
        transitions: [{ kind: 'relink_required' }],
      });
      expect(working(pending.next, HOUR + 60_000).result).toMatchObject({
        status: 'CONNECTED',
        error: null,
      });
    }
  });

  it('ignores WORKING older than the unlinked state', () => {
    const pending = scanQr(incident().next, HOUR);
    for (const observedAt of [at(100), at(HOUR - 1)]) {
      const late = observe(pending.next, HOUR + 1_000, {
        status: 'CONNECTED',
        signals: { pairing: 'linked' },
        observedAt,
      });
      expect(late.result.status).toBe('AWAITING_QR');
      expect(late.result.error).toBe('PROVIDER_RESTRICTED');
    }
  });

  it('ignores a QR status left over from an earlier pairing', () => {
    // Before the restriction, and between the restriction and the logout.
    const before = observe(timelock().next, 1_000, {
      status: 'DISCONNECTED',
      signals: { pairing: 'unlinked' },
      observedAt: at(-1_000),
    });
    expect(before.result.restriction.requiresRelink).toBe(false);
    const between = observe(incident().next, 1_000, {
      status: 'DISCONNECTED',
      signals: { pairing: 'unlinked' },
      observedAt: at(100),
    });
    expect(between.result.status).toBe('DISCONNECTED');
    expect(working(between.next, HOUR).result.restriction.requiresRelink).toBe(
      true,
    );
  });

  it('keeps the restriction after relink while the provider still reports it', () => {
    const pending = scanQr(incident().next, HOUR - 60_000);
    const relinked = observe(pending.next, HOUR, {
      status: 'CONNECTED',
      signals: { pairing: 'linked', restriction: 'active' },
    });
    expect(relinked.result.restriction.requiresRelink).toBe(false);
    expect(relinked.result.error).toBe('PROVIDER_RESTRICTED');
    expect(freshEnd(relinked.next, 2 * HOUR).result.error).toBeNull();
  });

  it.each<[string, Partial<ObservationInput>]>([
    ['STOPPED or FAILED', { status: 'DISCONNECTED' }],
    ['a network loss on a poll', { source: 'poll', status: 'DISCONNECTED' }],
    ['a technical QR failure', { source: 'qr_flow', status: 'FAILED' }],
  ])('does not latch relink on %s during a restriction', (_name, input) => {
    const { result } = observe(timelock().next, 1_000, input);
    expect(result.restriction.requiresRelink).toBe(false);
    expect(result.error).toBe('PROVIDER_RESTRICTED');
  });

  it('clears on an explicit end without logout, keeping the connection status', () => {
    const lost = observe(timelock().next, 1_000, { status: 'DISCONNECTED' });
    const { result } = freshEnd(lost.next, HOUR);
    expect(result).toMatchObject({
      status: 'DISCONNECTED',
      error: null,
      transitions: [{ kind: 'restriction_ended', reason: 'provider_end' }],
    });
    expect(result.restriction.slowStartUntil).toEqual(at(HOUR + 60_000));
  });

  it.each(['webhook', 'qr_flow', 'send_signal'] as const)(
    'never ends an episode from a %s',
    (source) => {
      const { result } = freshEnd(timelock().next, HOUR, { source });
      expect(result.error).toBe('PROVIDER_RESTRICTED');
      expect(result.transitions).toEqual([]);
    },
  );

  it.each<[string, Partial<ObservationInput>]>([
    ['a repeated webhook', { signals: { restriction: 'active' } }],
    [
      'a send signal',
      { source: 'send_signal', signals: { restriction: 'active' } },
    ],
  ])('does not let a read in flight clear newer %s', (_name, input) => {
    const first = timelock().next;
    const newer = observe(first, 2_000, input).next;
    const { result } = freshEnd(newer, 3_000, {
      observedAt: at(1_000),
      expectedRevision: first.restriction.restrictionRevision,
    });
    expect(result).toMatchObject({ stale: true, error: 'PROVIDER_RESTRICTED' });
    // The next read starts after that evidence and may end the episode.
    expect(freshEnd(newer, 60_000).result.error).toBeNull();
  });

  it('orders active evidence delivered after an end by its own instant', () => {
    const ended = freshEnd(timelock().next, HOUR).next;
    const deliver = (ms: number) =>
      observe(ended, HOUR + 5_000, {
        signals: { restriction: 'active' },
        observedAt: at(ms),
      }).result.error;
    expect(deliver(HOUR - 1)).toBeNull();
    expect(deliver(HOUR + 1)).toBe('PROVIDER_RESTRICTED');
  });

  it('ignores a stale poll, by revision or by read start', () => {
    const current = timelock(1_000).next;
    for (const input of [
      { expectedRevision: 0, observedAt: at(2_000) },
      { expectedRevision: 1, observedAt: at(500) },
    ]) {
      const { result } = observe(current, 2_000, {
        source: 'poll',
        status: 'CONNECTED',
        signals: { restriction: 'ended' },
        ...input,
      });
      expect(result).toMatchObject({ stale: true, write: false });
    }
  });

  it('records one transition for repeated signals and refreshes the end', () => {
    const first = timelock();
    const repeat = timelock(1_000, first.next);
    expect(repeat.result.transitions).toEqual([]);
    expect(repeat.result.restriction.restrictionRevision).toBe(1);
    const signal = observe(first.next, 2_000, {
      source: 'send_signal',
      signals: { restriction: 'active' },
    });
    expect(signal.result.transitions).toEqual([]);
    expect(signal.result.restriction.restrictedUntil).toEqual(at(6 * HOUR));
  });

  it('caps new contacts and clears only on affirmative evidence', () => {
    const capped = observe(connected, 0, {
      signals: { cap: 'capped', warning: 'none' },
    });
    expect(capped.result.restriction.newContactsCapped).toBe(true);
    expect(capped.result.error).toBeNull();
    expect(capped.result.transitions).toEqual([{ kind: 'cap_started' }]);
    for (const input of [
      { status: 'CONNECTED' as const },
      { source: 'qr_flow' as const, signals: { cap: 'clear' as const } },
    ]) {
      expect(
        observe(capped.next, 1_000, input).result.restriction.newContactsCapped,
      ).toBe(true);
    }
    const cleared = observe(capped.next, 2_000, {
      signals: { cap: 'clear', warning: 'second' },
    });
    expect(cleared.result.restriction).toMatchObject({
      newContactsCapped: false,
      warningCode: 'SECOND',
    });
  });

  it('keeps a cap when the restriction ends', () => {
    const capped = observe(timelock().next, 1_000, {
      signals: { cap: 'capped', warning: 'none' },
    });
    const { result } = freshEnd(capped.next, 2_000);
    expect(result.restriction.newContactsCapped).toBe(true);
    expect(result.error).toBeNull();
  });

  it('starts slow on every first link, whichever observation sees it', () => {
    const awaiting: ConnectionSnapshot = {
      ...connected,
      status: 'AWAITING_QR',
      lastConnectedAt: null,
    };
    expect(working(awaiting, 1_000).result.restriction.slowStartUntil).toEqual(
      at(61_000),
    );
    // `already_connected` reaches the QR request before the webhook.
    for (const status of ['AWAITING_QR', 'DISCONNECTED', 'FAILED'] as const) {
      const first = observe({ ...awaiting, status }, 1_000, {
        source: 'qr_flow',
        status: 'CONNECTED',
        signals: { pairing: 'linked' },
      });
      expect(first.result.restriction.slowStartUntil).toEqual(at(61_000));
      // The webhook of the same link does not extend it.
      expect(
        working(first.next, 5_000).result.restriction.slowStartUntil,
      ).toEqual(at(61_000));
    }
    // The QR notice was lost: the first `WORKING` is still a first link.
    expect(
      working({ ...awaiting, status: 'DISCONNECTED' }, 1_000).result.restriction
        .slowStartUntil,
    ).toEqual(at(61_000));
  });

  it.each(['webhook', 'poll', 'qr_flow'] as const)(
    'does not start slow on an ordinary reconnect seen by a %s',
    (source) => {
      for (const status of ['CONNECTED', 'DISCONNECTED', 'FAILED'] as const) {
        const { result } = observe({ ...connected, status }, 1_000, {
          source,
          status: 'CONNECTED',
          signals: { pairing: 'linked' },
        });
        expect(result.status).toBe('CONNECTED');
        expect(result.restriction.slowStartUntil).toBeNull();
      }
    },
  );
});

describe('slow start on a link or relink without restriction (BR-AGT-10)', () => {
  const starting = (current: ConnectionSnapshot, ms: number) =>
    observe(current, ms, { status: 'DISCONNECTED' });
  const unlinkedDevice: ConnectionSnapshot = {
    ...connected,
    status: 'DISCONNECTED',
  };

  it('keeps the pending link through the QR and starting statuses', () => {
    let state = issueQr(unlinkedDevice, 0).next;
    state = scanQr(state, 1_000).next;
    state = starting(state, 2_000).next;
    const { result } = working(state, 3_000);
    expect(result.status).toBe('CONNECTED');
    expect(result.restriction.slowStartUntil).not.toBeNull();
  });

  it('starts slow when only the QR status webhook saw the unlinked device', () => {
    const scanned = scanQr(unlinkedDevice, 0).next;
    const { result } = working(starting(scanned, 1_000).next, 2_000);
    expect(result.restriction.slowStartUntil).not.toBeNull();
  });

  it('gives no slow start to an ordinary reconnect', () => {
    const dropped = starting(connected, 0).next;
    const { result } = working(dropped, 1_000);
    expect(result.restriction.slowStartUntil).toBeNull();
  });

  it('ignores a QR status older than the confirmed link', () => {
    const dropped = starting(connected, 0).next;
    const stale = observe(dropped, 1_000, {
      status: 'DISCONNECTED',
      signals: { pairing: 'unlinked' },
      observedAt: at(-2 * HOUR),
    }).next;
    const { result } = working(stale, 2_000);
    expect(result.restriction.slowStartUntil).toBeNull();
  });
});

describe('temporary ban (BR-CH-09)', () => {
  const ban = (
    current: ConnectionSnapshot,
    ms: number,
    temporaryBan: { endsAt?: string } = { endsAt: at(HOUR).toISOString() },
  ) =>
    observe(current, ms, {
      status: 'DISCONNECTED',
      signals: { restriction: 'active', temporaryBan },
    });

  it('restricts and blocks reconnection until the reported end only', () => {
    const { result } = ban(connected, 0);
    expect(result.error).toBe('PROVIDER_RESTRICTED');
    expect(result.restriction.requiresRelink).toBe(false);
    expect(result.restriction.restrictedUntil).toBeNull();
    expect(result.restriction.bannedUntil).toEqual(at(HOUR));
    expect(result.transitions).toEqual([
      { kind: 'restricted', requiresRelink: false },
    ]);
    expect(isReconnectBlocked(result.restriction, at(HOUR - 1))).toBe(true);
    expect(isReconnectBlocked(result.restriction, at(HOUR))).toBe(false);
  });

  it('leaves the QR available when no end is known', () => {
    const { result } = ban(connected, 0, {});
    expect(result.error).toBe('PROVIDER_RESTRICTED');
    expect(isReconnectBlocked(result.restriction, at(0))).toBe(false);
  });

  it('keeps a known end through later statements without one', () => {
    const state = ban(ban(connected, 0).next, 1_000, {}).next;
    expect(state.restriction.bannedUntil).toEqual(at(HOUR));
  });

  it('never shortens a newer ban with an older one delivered late', () => {
    const newer = ban(connected, 1_000, {
      endsAt: at(5 * HOUR).toISOString(),
    }).next;
    expect(ban(newer, 0).next.restriction.bannedUntil).toEqual(at(5 * HOUR));
  });

  it('joins an open episode without a second transition', () => {
    const { result } = ban(timelock().next, 1_000);
    expect(result.transitions).toEqual([]);
    expect(result.restriction.bannedUntil).toEqual(at(HOUR));
  });

  it('is not lifted by the clock, a QR request or a reconnection', () => {
    let state = ban(connected, 0).next;
    state = working(state, 2 * HOUR).next;
    expect(state.status).toBe('CONNECTED');
    expect(state.error).toBe('PROVIDER_RESTRICTED');
  });

  it('ends on a live read of the reconnected number, without a timelock', () => {
    const state = working(ban(connected, 0).next, 2 * HOUR).next;
    const { result } = freshEnd(state, 2 * HOUR + 60_000, {
      status: 'CONNECTED',
    });
    expect(result.error).toBeNull();
    expect(result.restriction.bannedUntil).toBeNull();
    expect(result.restriction.slowStartUntil).not.toBeNull();
    expect(result.holdBacklog).toBe(true);
  });
});
