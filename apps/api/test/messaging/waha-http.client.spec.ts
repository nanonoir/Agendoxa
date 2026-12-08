import { describe, expect, it, vi } from 'vitest';
import { validateWahaAdapterConfig } from '../../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WahaHttpClient } from '../../src/modules/messaging/adapters/out/waha/waha-http.client.js';

describe('WahaHttpClient (MSG-03 I3)', () => {
  const config = validateWahaAdapterConfig({
    baseUrl: 'http://127.0.0.1:3100',
    apiKey: 'secret-outbound-key-do-not-leak',
    timeoutMs: 1_000,
    presenceTimeoutMs: 250,
    maxMediaBytes: 1_024,
  });

  it('pins requests to private baseUrl, sends X-Api-Key header only, and disables redirects', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const client = new WahaHttpClient({ config, fetchImpl: fetchMock });
    const res = await client.requestJson({
      method: 'POST',
      path: '/api/sendText',
      body: { session: 'inst-1', chatId: '123@lid', text: 'hola' },
    });

    expect(res).toEqual({ kind: 'http', status: 200, body: { ok: true } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://127.0.0.1:3100/api/sendText');
    expect(typeof url === 'string' ? url : '').not.toContain(
      'secret-outbound-key-do-not-leak',
    );
    expect(init?.redirect).toBe('error');
    const headers = init?.headers as Record<string, string> | undefined;
    expect(headers?.['X-Api-Key']).toBe('secret-outbound-key-do-not-leak');
  });

  it('maps timeout and network/redirect errors cleanly without retrying or leaking apiKey', async () => {
    const timeoutErr = new DOMException('timed out', 'TimeoutError');
    const timeoutFetch = vi.fn<typeof fetch>().mockRejectedValue(timeoutErr);
    const clientTimeout = new WahaHttpClient({
      config,
      fetchImpl: timeoutFetch,
    });

    const timeoutRes = await clientTimeout.requestJson({
      method: 'GET',
      path: '/api/version',
    });
    expect(timeoutRes).toEqual({
      kind: 'network_error',
      failure: { code: 'timeout' },
    });
    expect(timeoutFetch).toHaveBeenCalledTimes(1);

    const redirectFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('redirect mode is set to error'));
    const clientRedirect = new WahaHttpClient({
      config,
      fetchImpl: redirectFetch,
    });
    const redirectRes = await clientRedirect.getBinary({
      path: '/api/files/inst-1/sample.jpg',
      maxBytes: 100,
    });
    expect(redirectRes).toEqual({
      kind: 'failed',
      failure: { code: 'unavailable' },
    });
    expect(JSON.stringify(redirectRes)).not.toContain(
      'secret-outbound-key-do-not-leak',
    );
  });

  it('streams binary downloads incrementally and aborts immediately when maxBytes is exceeded', async () => {
    let chunksRead = 0;
    let cancelled = false;
    const totalChunks = 50;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksRead >= totalChunks) {
          controller.close();
          return;
        }
        chunksRead += 1;
        controller.enqueue(new Uint8Array(64).fill(0xaa));
      },
      cancel() {
        cancelled = true;
      },
    });

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      }),
    );

    const client = new WahaHttpClient({ config, fetchImpl: fetchMock });
    const res = await client.getBinary({
      path: '/api/files/inst-1/big.jpg',
      maxBytes: 100,
    });

    expect(res).toEqual({
      kind: 'failed',
      failure: { code: 'payload_too_large' },
    });
    expect(chunksRead).toBeLessThan(10);
    expect(cancelled).toBe(true);
  });

  it('rejects path traversal attempts before issuing fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = new WahaHttpClient({ config, fetchImpl: fetchMock });

    await expect(
      client.getBinary({
        path: '/api/files/../etc/passwd',
        maxBytes: 100,
      }),
    ).rejects.toThrow(/safe \/api\//i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('classifies mid-body timeout during response.text() as network_error/timeout rather than invalid_response', async () => {
    const midBodyTimeoutResponse = {
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () =>
        Promise.reject(new DOMException('body timed out', 'TimeoutError')),
    } as unknown as Response;

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(midBodyTimeoutResponse);
    const client = new WahaHttpClient({ config, fetchImpl: fetchMock });

    const res = await client.requestJson({
      method: 'POST',
      path: '/api/sendText',
      body: { session: 'inst-1', chatId: '123@lid', text: 'hola' },
    });
    expect(res).toEqual({
      kind: 'network_error',
      failure: { code: 'timeout' },
    });
  });
});
