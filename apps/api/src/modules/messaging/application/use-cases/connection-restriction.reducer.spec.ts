// Restriction state machine (BR-CH-08–13, INV-MSG-11, EJ-71, EJ-72).

import { describe, expect, it } from 'vitest';
import { NO_RESTRICTION } from '../ports/channel-connection.repository.js';
import {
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

/** Incident: timelock active, device logged out 0.3 s later. */
const incident = () =>
  observe(timelock().next, 300, {
    status: 'DISCONNECTED',
    signals: { pairing: 'unlinked', loggedOut: true },
  });

const relink = (current: ConnectionSnapshot, ms: number) =>
  observe(current, ms, {
    status: 'CONNECTED',
    signals: { pairing: 'linked' },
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
    ['a generic WORKING', { status: 'CONNECTED' }],
    [
      'a later explicit end',
      { status: 'DISCONNECTED', signals: { restriction: 'ended' } },
    ],
    [
      'a QR request already_connected',
      {
        source: 'qr_flow',
        status: 'CONNECTED',
        signals: { pairing: 'linked' },
      },
    ],
    ['a QR challenge', { source: 'qr_flow', status: 'AWAITING_QR' }],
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

  it('clears on a confirmed new pairing and starts slow', () => {
    const { result } = relink(incident().next, HOUR);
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

  it('ignores a pre-logout WORKING delivered late and still accepts the real relink', () => {
    const late = observe(incident().next, 1_000, {
      status: 'CONNECTED',
      signals: { pairing: 'linked' },
      observedAt: at(100),
    });
    expect(late.result.status).toBe('DISCONNECTED');
    expect(late.result.restriction.requiresRelink).toBe(true);
    expect(relink(late.next, HOUR).result.restriction.restrictedAt).toBeNull();
  });

  it('keeps the restriction after relink while the provider still reports it', () => {
    const relinked = observe(incident().next, HOUR, {
      status: 'CONNECTED',
      signals: { pairing: 'linked', restriction: 'active' },
    });
    expect(relinked.result.restriction.requiresRelink).toBe(false);
    expect(relinked.result.error).toBe('PROVIDER_RESTRICTED');
    const ended = observe(relinked.next, 2 * HOUR, {
      signals: { restriction: 'ended' },
    });
    expect(ended.result.error).toBeNull();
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
    const { result } = observe(lost.next, HOUR, {
      signals: { restriction: 'ended' },
    });
    expect(result).toMatchObject({
      status: 'DISCONNECTED',
      error: null,
      transitions: [{ kind: 'restriction_ended', reason: 'provider_end' }],
    });
    expect(result.restriction.slowStartUntil).toEqual(at(HOUR + 60_000));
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
    const { result } = observe(capped.next, 2_000, {
      signals: { restriction: 'ended' },
    });
    expect(result.restriction.newContactsCapped).toBe(true);
    expect(result.error).toBeNull();
  });
});
