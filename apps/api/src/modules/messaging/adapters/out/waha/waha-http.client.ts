// Native Node.js HTTP client for WAHA/GOWS (MSG-03 #112, D2-A).
// Uses Node built-in `fetch` and `AbortSignal` with zero extra npm dependencies.
//
// Security invariants:
// - Requests only relative `/api/...` paths resolved against the validated
//   private-network `config.baseUrl` (strict host pinning / anti-SSRF).
// - Sends `X-Api-Key` via HTTP header only, never query parameters.
// - Sets `redirect: 'error'` on every request so redirects cannot pivot to
//   another internal or external host.
// - Executes exactly one attempt per call (no automatic retries).
// - Streams binary downloads incrementally and aborts immediately when byte
//   limits are exceeded.
// - Never includes API keys, raw provider payloads, or stacks in failures.

import type { IntegrationFailure } from '../../../application/ports/index.js';
import type { ValidatedWahaAdapterConfig } from './waha-config.js';

export type WahaJsonResponse =
  | {
      readonly kind: 'http';
      readonly status: number;
      readonly body: unknown;
      readonly retryAfterMs?: number;
    }
  | {
      readonly kind: 'network_error';
      readonly failure: IntegrationFailure;
    };

export type WahaBinaryResponse =
  | {
      readonly kind: 'bytes';
      readonly declaredMimeType: string;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: 'failed';
      readonly failure: IntegrationFailure;
    };

export interface WahaHttpClientOptions {
  readonly config: ValidatedWahaAdapterConfig;
  readonly fetchImpl?: typeof fetch;
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0
      ? seconds * 1000
      : undefined;
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isNaN(parsedDateMs)) {
    return undefined;
  }
  return Math.max(0, parsedDateMs - Date.now());
}

function mapNetworkError(error: unknown): IntegrationFailure {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return { code: 'timeout' };
    }
  }
  return { code: 'unavailable' };
}

export function mapWahaHttpStatusToFailure(
  status: number,
  retryAfterMs?: number,
): IntegrationFailure {
  if (status === 401 || status === 403) {
    return { code: 'authentication_failed' };
  }
  if (status === 404) {
    return { code: 'not_found' };
  }
  if (status === 408 || status === 504) {
    return { code: 'timeout' };
  }
  if (status === 413) {
    return { code: 'payload_too_large' };
  }
  if (status === 429) {
    return retryAfterMs !== undefined
      ? { code: 'rate_limited', retryAfterMs }
      : { code: 'rate_limited' };
  }
  if (status >= 500) {
    return retryAfterMs !== undefined
      ? { code: 'unavailable', retryAfterMs }
      : { code: 'unavailable' };
  }
  return { code: 'invalid_response' };
}

export class WahaHttpClient {
  private readonly config: ValidatedWahaAdapterConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(options: WahaHttpClientOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async requestJson(params: {
    readonly method: 'GET' | 'POST' | 'PUT';
    readonly path: `/api/${string}`;
    readonly body?: unknown;
    readonly timeoutMs?: number;
  }): Promise<WahaJsonResponse> {
    const targetUrl = this.resolvePinnedPath(params.path);
    const timeoutMs = params.timeoutMs ?? this.config.timeoutMs;

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Api-Key': this.config.apiKey,
    };
    let serializedBody: string | undefined;
    if (params.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(params.body);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(targetUrl, {
        method: params.method,
        headers,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return {
        kind: 'network_error',
        failure: mapNetworkError(error),
      };
    }

    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    let rawText: string;
    try {
      rawText = await response.text();
    } catch (error) {
      return {
        kind: 'network_error',
        failure: mapNetworkError(error),
      };
    }

    let parsedBody: unknown;
    try {
      parsedBody = rawText.length > 0 ? JSON.parse(rawText) : undefined;
    } catch {
      parsedBody = undefined;
    }

    return {
      kind: 'http',
      status: response.status,
      body: parsedBody,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }

  async getBinary(params: {
    readonly path: `/api/files/${string}`;
    readonly maxBytes: number;
    readonly timeoutMs?: number;
  }): Promise<WahaBinaryResponse> {
    if (
      !Number.isFinite(params.maxBytes) ||
      !Number.isInteger(params.maxBytes) ||
      params.maxBytes <= 0
    ) {
      throw new RangeError('maxBytes must be a positive integer');
    }

    const targetUrl = this.resolvePinnedPath(params.path);
    const timeoutMs = params.timeoutMs ?? this.config.timeoutMs;
    const abortController = new AbortController();
    const timer = setTimeout(() => {
      abortController.abort(
        new DOMException('Request timed out', 'TimeoutError'),
      );
    }, timeoutMs);

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(targetUrl, {
          method: 'GET',
          headers: {
            'X-Api-Key': this.config.apiKey,
          },
          redirect: 'error',
          signal: abortController.signal,
        });
      } catch (error) {
        return {
          kind: 'failed',
          failure: mapNetworkError(error),
        };
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        const retryAfterMs = parseRetryAfterMs(
          response.headers.get('retry-after'),
        );
        return {
          kind: 'failed',
          failure: mapWahaHttpStatusToFailure(response.status, retryAfterMs),
        };
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader && /^\d+$/.test(contentLengthHeader.trim())) {
        const declaredLength = Number(contentLengthHeader.trim());
        if (declaredLength > params.maxBytes) {
          await response.body?.cancel().catch(() => undefined);
          return {
            kind: 'failed',
            failure: { code: 'payload_too_large' },
          };
        }
      }

      const contentTypeHeader = response.headers.get('content-type');
      const declaredMimeType =
        contentTypeHeader?.split(';')[0]?.trim().toLowerCase() ||
        'application/octet-stream';

      if (!response.body) {
        return {
          kind: 'bytes',
          declaredMimeType,
          bytes: new Uint8Array(0),
        };
      }

      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (!value || value.byteLength === 0) {
            continue;
          }
          totalBytes += value.byteLength;
          if (totalBytes > params.maxBytes) {
            abortController.abort();
            await reader.cancel().catch(() => undefined);
            return {
              kind: 'failed',
              failure: { code: 'payload_too_large' },
            };
          }
          chunks.push(value);
        }
      } catch (error) {
        return {
          kind: 'failed',
          failure: mapNetworkError(error),
        };
      }

      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }

      return {
        kind: 'bytes',
        declaredMimeType,
        bytes: combined,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private resolvePinnedPath(relativePath: `/api/${string}`): string {
    if (
      !relativePath.startsWith('/api/') ||
      relativePath.includes('..') ||
      relativePath.includes('\\')
    ) {
      throw new Error('WAHA request path must be a safe /api/ relative path');
    }
    const candidate = new URL(`${this.config.baseUrl}${relativePath}`);
    const pinnedOrigin = new URL(this.config.baseUrl).origin;
    if (candidate.origin !== pinnedOrigin) {
      throw new Error('WAHA request path escaped pinned private origin');
    }
    return candidate.toString();
  }
}
