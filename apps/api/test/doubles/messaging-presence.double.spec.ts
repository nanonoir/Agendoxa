import { describe, expect, it } from 'vitest';
import { FakeMessagingPresenceDouble } from './messaging-presence.double.js';

describe('FakeMessagingPresenceDouble', () => {
  const baseCommand = {
    tenantId: 'tenant-alpha',
    connectionId: 'conn-alpha-main',
    providerInstanceKey: 'inst-alpha-main',
    chatExternalId: '184729104829104@lid',
  };

  it('records applied markRead, startTyping and stopTyping operations when enabled', async () => {
    const double = new FakeMessagingPresenceDouble();

    expect(
      await double.markRead({
        ...baseCommand,
        providerMessageIds: ['false_184729104829104@lid_AAA'],
      }),
    ).toEqual({ kind: 'applied' });
    expect(await double.startTyping(baseCommand)).toEqual({ kind: 'applied' });
    expect(await double.stopTyping(baseCommand)).toEqual({ kind: 'applied' });

    expect(double.recordedOperations.map((op) => op.operation)).toEqual([
      'markRead',
      'startTyping',
      'stopTyping',
    ]);
  });

  it('degrades cleanly with capability_unavailable when capabilities are disabled', async () => {
    const double = new FakeMessagingPresenceDouble({
      readReceipts: false,
      typingIndicators: false,
    });

    expect(
      await double.markRead({
        ...baseCommand,
        providerMessageIds: ['msg-1'],
      }),
    ).toEqual({ kind: 'unsupported', reason: 'capability_unavailable' });
    expect(await double.startTyping(baseCommand)).toEqual({
      kind: 'unsupported',
      reason: 'capability_unavailable',
    });
    expect(await double.stopTyping(baseCommand)).toEqual({
      kind: 'unsupported',
      reason: 'capability_unavailable',
    });
  });

  it('returns scripted non-throwing failures in FIFO order', async () => {
    const double = new FakeMessagingPresenceDouble();
    double.scriptMarkReadResults({
      kind: 'failed',
      failure: { code: 'timeout' },
    });
    double.scriptStartTypingResults({
      kind: 'failed',
      failure: { code: 'unavailable' },
    });
    double.scriptStopTypingResults({
      kind: 'failed',
      failure: { code: 'rate_limited', retryAfterMs: 500 },
    });

    expect(
      await double.markRead({ ...baseCommand, providerMessageIds: ['msg-1'] }),
    ).toEqual({ kind: 'failed', failure: { code: 'timeout' } });
    expect(await double.startTyping(baseCommand)).toEqual({
      kind: 'failed',
      failure: { code: 'unavailable' },
    });
    expect(await double.stopTyping(baseCommand)).toEqual({
      kind: 'failed',
      failure: { code: 'rate_limited', retryAfterMs: 500 },
    });
  });
});
