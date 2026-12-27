// QR readiness: one ensure, bounded transient retries, safe lifecycle recheck.

import { describe, expect, it, vi } from 'vitest';
import type { TenantContext } from '../../../../platform/context/tenant-context.js';
import { NO_RESTRICTION } from '../ports/channel-connection.repository.js';
import type { ReadQrResult } from '../ports/messaging-session-lifecycle.port.js';
import { ChannelConnectionsService } from './channel-connections.service.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const connectionId = '33333333-3333-4333-8333-333333333333';
const context = { tenantId, actor: {} } as unknown as TenantContext;

const starting: ReadQrResult = { kind: 'unavailable', reason: 'starting' };
const challenge: ReadQrResult = {
  kind: 'challenge',
  challenge: {
    tenantId,
    connectionId,
    providerInstanceKey: 'session',
    qrData: 'qr-data',
    observedAt: '2026-12-18T00:00:00.000Z',
  },
};

function build(
  reads: ReadQrResult[],
  options: {
    current?: { restriction?: typeof NO_RESTRICTION };
    locked?: {
      lifecycle?: string;
      status?: string;
      restriction?: typeof NO_RESTRICTION;
    };
    ensure?: 'failed' | 'slow';
    readMs?: number;
  } = {},
) {
  let clock = 0;
  const base = {
    id: connectionId,
    tenantId,
    providerInstanceKey: 'session',
    webhookCredentialRef: 'ref',
    lifecycle: 'ACTIVE',
    status: 'DISCONNECTED',
    error: null,
    restriction: NO_RESTRICTION,
    lastConnectedAt: null,
    updatedAt: '2026-12-17T00:00:00.000Z',
  };
  const findById = vi.fn(() =>
    Promise.resolve({ ...base, ...options.current }),
  );
  const findByIdForUpdate = vi.fn(() =>
    Promise.resolve({ ...base, ...options.locked }),
  );
  const applyConnectionState = vi.fn((..._args: unknown[]): Promise<null> =>
    Promise.resolve(null),
  );
  const ensureInstance = vi.fn(() => {
    if (options.ensure === 'slow') {
      clock += 8_000;
    }
    return Promise.resolve(
      options.ensure === 'failed'
        ? { kind: 'failed' as const, failure: { code: 'unavailable' as const } }
        : {
            kind: 'ready' as const,
            providerInstanceKey: 'session',
            alreadyExisted: true,
          },
    );
  });
  let index = 0;
  const readQr = vi.fn((_command: { timeoutMs?: number }) => {
    clock += options.readMs ?? 0;
    return Promise.resolve(reads[Math.min(index++, reads.length - 1)]!);
  });
  const sleep = vi.fn((ms: number) => {
    clock += ms;
    return Promise.resolve();
  });
  const service = new ChannelConnectionsService(
    {
      runInTenant: (_t: string, fn: (s: unknown) => unknown) => fn({}),
    } as never,
    { require: () => Promise.resolve() } as never,
    { findById, findByIdForUpdate, applyConnectionState } as never,
    {} as never,
    {} as never,
    { ensureInstance, readQr, readConnection: vi.fn() },
    null,
    () => new Date(clock),
    sleep,
  );
  const request = () => service.requestQrChallenge(context, connectionId);
  const writtenStatuses = () =>
    applyConnectionState.mock.calls.map(
      (call) => (call[3] as { status: string }).status,
    );
  return {
    request,
    ensureInstance,
    readQr,
    sleep,
    applyConnectionState,
    writtenStatuses,
  };
}

describe('requestQrChallenge readiness', () => {
  it('returns immediately when the QR is ready', async () => {
    const t = build([challenge]);
    await expect(t.request()).resolves.toMatchObject({ qrData: 'qr-data' });
    expect(t.ensureInstance).toHaveBeenCalledTimes(1);
    expect(t.readQr).toHaveBeenCalledTimes(1);
    expect(t.sleep).not.toHaveBeenCalled();
  });

  it('retries only transient reads and ensures a single time', async () => {
    const t = build([starting, starting, challenge]);
    await expect(t.request()).resolves.toMatchObject({ qrData: 'qr-data' });
    expect(t.ensureInstance).toHaveBeenCalledTimes(1);
    expect(t.readQr).toHaveBeenCalledTimes(3);
    expect(t.sleep).toHaveBeenCalledTimes(2);
    expect(t.writtenStatuses()).toEqual(['AWAITING_QR']);
  });

  it('stops at the budget with qr_expired and no status write', async () => {
    const t = build([starting]);
    await expect(t.request()).rejects.toMatchObject({ reason: 'qr_expired' });
    expect(t.readQr.mock.calls.map(([cmd]) => cmd.timeoutMs)).toEqual([
      8000, 7000, 6000, 5000, 4000, 3000, 2000, 1000,
    ]);
    expect(t.ensureInstance).toHaveBeenCalledTimes(1);
    expect(t.applyConnectionState).not.toHaveBeenCalled();
  });

  it('does not retry terminal unavailability', async () => {
    const t = build([{ kind: 'unavailable', reason: 'not_ready' }]);
    await expect(t.request()).rejects.toMatchObject({ reason: 'qr_expired' });
    expect(t.readQr).toHaveBeenCalledTimes(1);
    expect(t.sleep).not.toHaveBeenCalled();
  });

  it.each([
    [1000, 'provider_unavailable', 1],
    [8000, 'qr_expired', 0],
  ])(
    'distinguishes provider timeout from budget expiry at %i ms',
    async (readMs, reason, writes) => {
      const t = build([{ kind: 'failed', failure: { code: 'timeout' } }], {
        readMs,
      });
      await expect(t.request()).rejects.toMatchObject({ reason });
      expect(t.readQr).toHaveBeenCalledTimes(1);
      expect(t.applyConnectionState).toHaveBeenCalledTimes(writes);
    },
  );

  it('records CONNECTED when the session is already connected', async () => {
    const t = build([
      {
        kind: 'already_connected',
        observation: {
          tenantId,
          connectionId,
          providerInstanceKey: 'session',
          state: 'CONNECTED',
          observedAt: '2026-12-18T00:00:00.000Z',
        },
      },
    ]);
    await expect(t.request()).rejects.toMatchObject({
      reason: 'connection_already_connected',
    });
    expect(t.writtenStatuses()).toEqual(['CONNECTED']);
  });

  it.each([
    ['retired', { lifecycle: 'RETIRED' }, 'connection_state_changed'],
    ['paused', { lifecycle: 'PAUSED' }, 'connection_state_changed'],
    ['connected', { status: 'CONNECTED' }, 'connection_already_connected'],
  ])(
    'never overwrites a concurrently %s connection',
    async (_name, locked, reason) => {
      for (const result of [
        challenge,
        { kind: 'failed', failure: { code: 'unavailable' } } as ReadQrResult,
      ]) {
        const t = build([result], { locked });
        await expect(t.request()).rejects.toMatchObject({ reason });
        expect(t.applyConnectionState).not.toHaveBeenCalled();
      }
      const failedEnsure = build([challenge], { locked, ensure: 'failed' });
      await expect(failedEnsure.request()).rejects.toMatchObject({ reason });
      expect(failedEnsure.applyConnectionState).not.toHaveBeenCalled();
    },
  );

  it('records FAILED under the lock when ensure fails', async () => {
    const t = build([challenge], { ensure: 'failed' });
    await expect(t.request()).rejects.toMatchObject({
      reason: 'provider_unavailable',
    });
    expect(t.readQr).not.toHaveBeenCalled();
    expect(t.writtenStatuses()).toEqual(['FAILED']);
  });

  it('does not read nor write FAILED when ensure consumed the budget', async () => {
    const t = build([challenge], { ensure: 'slow' });
    await expect(t.request()).rejects.toMatchObject({ reason: 'qr_expired' });
    expect(t.readQr).not.toHaveBeenCalled();
    expect(t.applyConnectionState).not.toHaveBeenCalled();
  });
});

describe('requestQrChallenge during a temporary ban', () => {
  // The injected clock of `build` starts at the epoch.
  const banned = (bannedUntil: Date | null) => ({
    ...NO_RESTRICTION,
    restrictedAt: new Date(0),
    bannedUntil,
  });
  const reason = 'connection_temporarily_banned';

  it('is rejected before any provider call', async () => {
    const t = build([challenge], {
      current: { restriction: banned(new Date(60_000)) },
    });
    await expect(t.request()).rejects.toMatchObject({ reason });
    expect(t.ensureInstance).not.toHaveBeenCalled();
    expect(t.readQr).not.toHaveBeenCalled();
    expect(t.applyConnectionState).not.toHaveBeenCalled();
  });

  it('hides a QR when the ban arrives while it is being read', async () => {
    const t = build([challenge], {
      locked: { restriction: banned(new Date(60_000)) },
    });
    await expect(t.request()).rejects.toMatchObject({ reason });
    expect(t.applyConnectionState).not.toHaveBeenCalled();
  });

  it.each([
    ['the reported end has passed', new Date(0)],
    ['no end was reported', null],
  ])('is served when %s', async (_name, bannedUntil) => {
    const t = build([challenge], {
      current: { restriction: banned(bannedUntil) },
      locked: { restriction: banned(bannedUntil) },
    });
    await expect(t.request()).resolves.toMatchObject({ qrData: 'qr-data' });
    expect(t.ensureInstance).toHaveBeenCalledTimes(1);
  });
});
