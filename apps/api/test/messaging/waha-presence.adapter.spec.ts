import { describe, expect, it, vi } from 'vitest';
import { validateWahaAdapterConfig } from '../../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WahaHttpClient } from '../../src/modules/messaging/adapters/out/waha/waha-http.client.js';
import { WahaPresenceAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-presence.adapter.js';

describe('WahaPresenceAdapter (MSG-03 I3 · ND-2A)', () => {
  const baseCommand = {
    tenantId: 'tenant-alpha',
    connectionId: 'conn-alpha-main',
    providerInstanceKey: 'inst-alpha-main',
    chatExternalId: '184729104829104@lid',
  };

  it('calls POST /api/sendSeen, /api/startTyping and /api/stopTyping with short timeout and zero retries', async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((url, init) => {
      requests.push({
        url:
          typeof url === 'string'
            ? url
            : url instanceof URL
              ? url.href
              : url.url,
        body:
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), { status: 201 }),
      );
    });

    const config = validateWahaAdapterConfig({
      baseUrl: 'http://127.0.0.1:3100',
      apiKey: 'presence-test-key',
      presenceTimeoutMs: 500,
    });
    const adapter = new WahaPresenceAdapter({
      config,
      httpClient: new WahaHttpClient({ config, fetchImpl: fetchMock }),
    });

    expect(
      await adapter.markRead({
        ...baseCommand,
        providerMessageIds: ['false_184729104829104@lid_MSG1'],
      }),
    ).toEqual({ kind: 'applied' });
    expect(await adapter.startTyping(baseCommand)).toEqual({ kind: 'applied' });
    expect(await adapter.stopTyping(baseCommand)).toEqual({ kind: 'applied' });

    expect(requests).toEqual([
      {
        url: 'http://127.0.0.1:3100/api/sendSeen',
        body: {
          session: 'inst-alpha-main',
          chatId: '184729104829104@lid',
          messageIds: ['false_184729104829104@lid_MSG1'],
          type: 'read',
        },
      },
      {
        url: 'http://127.0.0.1:3100/api/startTyping',
        body: {
          session: 'inst-alpha-main',
          chatId: '184729104829104@lid',
        },
      },
      {
        url: 'http://127.0.0.1:3100/api/stopTyping',
        body: {
          session: 'inst-alpha-main',
          chatId: '184729104829104@lid',
        },
      },
    ]);
  });

  it('degrades cleanly when presence capabilities are disabled and never throws on provider failures', async () => {
    const disabledConfig = validateWahaAdapterConfig({
      baseUrl: 'http://127.0.0.1:3100',
      apiKey: 'presence-test-key',
      readReceipts: false,
      typingIndicators: false,
    });
    const fetchNeverCalled = vi.fn<typeof fetch>();
    const disabledAdapter = new WahaPresenceAdapter({
      config: disabledConfig,
      httpClient: new WahaHttpClient({
        config: disabledConfig,
        fetchImpl: fetchNeverCalled,
      }),
    });

    expect(
      await disabledAdapter.markRead({
        ...baseCommand,
        providerMessageIds: ['msg-1'],
      }),
    ).toEqual({ kind: 'unsupported', reason: 'capability_unavailable' });
    expect(await disabledAdapter.startTyping(baseCommand)).toEqual({
      kind: 'unsupported',
      reason: 'capability_unavailable',
    });
    expect(await disabledAdapter.stopTyping(baseCommand)).toEqual({
      kind: 'unsupported',
      reason: 'capability_unavailable',
    });
    expect(fetchNeverCalled).not.toHaveBeenCalled();

    // Enabled adapter facing provider timeout returns structured failure without throwing or retrying.
    const enabledConfig = validateWahaAdapterConfig({
      baseUrl: 'http://127.0.0.1:3100',
      apiKey: 'presence-test-key',
      presenceTimeoutMs: 500,
    });
    const timeoutFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
    const failingAdapter = new WahaPresenceAdapter({
      config: enabledConfig,
      httpClient: new WahaHttpClient({
        config: enabledConfig,
        fetchImpl: timeoutFetch,
      }),
    });

    expect(await failingAdapter.startTyping(baseCommand)).toEqual({
      kind: 'failed',
      failure: { code: 'timeout' },
    });
    expect(timeoutFetch).toHaveBeenCalledTimes(1);
  });
});
