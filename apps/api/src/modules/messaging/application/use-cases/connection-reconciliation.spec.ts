// Startup and periodic restriction reconciliation: bounded, isolated reads.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessagingWorkerService } from './messaging-worker.service.js';

const targets = ['fails', 'hangs', 'works'].map((id) => ({
  tenantId: 'tenant',
  connectionId: id,
  providerInstanceKey: id,
  restrictionRevision: 3,
  restricted: true,
  newContactsCapped: false,
}));

describe('connection observation reconciliation', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('applies only successful reads; a failure or hang changes nothing', async () => {
    vi.useFakeTimers();
    const apply = vi.fn((..._args: unknown[]) => Promise.resolve(null));
    const readConnection = vi.fn((command: { connectionId: string }) => {
      if (command.connectionId === 'fails') {
        return Promise.reject(new Error('network'));
      }
      if (command.connectionId === 'hangs') {
        return new Promise<never>(() => {});
      }
      return Promise.resolve({
        kind: 'observed',
        observation: {
          tenantId: 'tenant',
          connectionId: 'works',
          providerInstanceKey: 'works',
          state: 'CONNECTED',
          observedAt: '2026-01-10T12:00:00.000Z',
          restriction: 'ended',
        },
      });
    });
    const service = new MessagingWorkerService(
      null,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      { readConnection } as never,
      {
        listConnectionsForObservation: () => Promise.resolve(targets),
      } as never,
      { apply } as never,
    );

    const done = service.reconcileConnectionObservations();
    await vi.advanceTimersByTimeAsync(10_000);
    await done;

    expect(readConnection).toHaveBeenCalledTimes(3);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(
      { tenantId: 'tenant', connectionId: 'works' },
      expect.objectContaining({
        source: 'poll',
        status: 'CONNECTED',
        expectedRevision: 3,
        signals: { restriction: 'ended' },
      }),
    );
  });

  it('verifies healthy connections only at startup, restricted and capped ones always', async () => {
    const readConnection = vi.fn((_command: Record<string, unknown>) =>
      Promise.resolve({ kind: 'failed', failure: { code: 'unavailable' } }),
    );
    const service = new MessagingWorkerService(
      null,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      { readConnection } as never,
      {
        listConnectionsForObservation: () =>
          Promise.resolve([
            { ...targets[0], connectionId: 'healthy', restricted: false },
            { ...targets[0], connectionId: 'restricted' },
            {
              ...targets[0],
              connectionId: 'capped',
              restricted: false,
              newContactsCapped: true,
            },
          ]),
      } as never,
      { apply: vi.fn() } as never,
    );
    const pass = async () => {
      readConnection.mockClear();
      await service.reconcileConnectionObservations();
      return readConnection.mock.calls.map(([command]) => [
        command.connectionId,
        command.verifyRestriction,
        command.verifyCap,
      ]);
    };

    expect(await pass()).toEqual([
      ['healthy', true, false],
      ['restricted', true, false],
      ['capped', true, true],
    ]);
    for (let count = 0; count < 2; count += 1) {
      expect(await pass()).toEqual([
        ['healthy', false, false],
        ['restricted', true, false],
        ['capped', false, true],
      ]);
    }
  });
});
