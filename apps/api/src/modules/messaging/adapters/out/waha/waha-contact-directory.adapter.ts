// Concrete WAHA/GOWS implementation of `MessagingContactDirectoryPort`
// (BR-CLI-01, ND-5A).
//
// Operational guarantees:
// - Read-only and best-effort: never throws and returns structured results.
// - Needs `gows.storage.contacts: true`; WAHA answers `storage disabled:
//   contacts` otherwise, which maps to `unavailable/storage_disabled`.
// - A `@lid` sender is resolved to its phone JID first
//   (`GET /api/{session}/lids/{lid}` -> `{ lid, pn }`); the saved name is then
//   read for that phone JID. The result never creates identity or phone
//   evidence; the caller stores the sanitized name only.
// - One attempt per call, no retries, no names or JIDs in failures or logs.

import { sanitizeContactDisplayName } from '../../../domain/contact-display-name.js';
import type {
  MessagingContactDirectoryPort,
  SavedContactNameQuery,
  SavedContactNameResult,
} from '../../../application/ports/index.js';
import {
  isSafeWahaSessionName,
  type ValidatedWahaAdapterConfig,
} from './waha-config.js';
import {
  WahaHttpClient,
  mapWahaHttpStatusToFailure,
} from './waha-http.client.js';

export interface WahaContactDirectoryAdapterOptions {
  readonly config: ValidatedWahaAdapterConfig;
  readonly httpClient: WahaHttpClient;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mentionsDisabledStorage(body: unknown): boolean {
  const text =
    typeof body === 'string'
      ? body
      : isPlainRecord(body)
        ? JSON.stringify(body)
        : '';
  return /storage disabled/i.test(text);
}

function isLidJid(jid: string): boolean {
  return jid.toLowerCase().endsWith('@lid');
}

export class WahaContactDirectoryAdapter implements MessagingContactDirectoryPort {
  private readonly httpClient: WahaHttpClient;

  constructor(options: WahaContactDirectoryAdapterOptions) {
    this.httpClient = options.httpClient;
  }

  async readSavedContactName(
    query: SavedContactNameQuery,
  ): Promise<SavedContactNameResult> {
    const session = query.providerInstanceKey.trim();
    const sender = query.externalSenderId.trim();
    if (!isSafeWahaSessionName(session) || sender.length === 0) {
      return { kind: 'unavailable', reason: 'failed' };
    }

    let contactId = sender;
    if (isLidJid(sender)) {
      const resolved = await this.resolvePhoneJid(session, sender);
      if (resolved.kind !== 'resolved') {
        return resolved.result;
      }
      contactId = resolved.phoneJid;
    }

    const params = new URLSearchParams({ contactId, session });
    const response = await this.httpClient.requestJson({
      method: 'GET',
      path: `/api/contacts?${params.toString()}`,
    });
    if (response.kind === 'network_error') {
      return {
        kind: 'unavailable',
        reason: 'failed',
        failure: response.failure,
      };
    }
    if (response.status === 404) {
      return { kind: 'not_saved' };
    }
    if (response.status < 200 || response.status >= 300) {
      if (mentionsDisabledStorage(response.body)) {
        return { kind: 'unavailable', reason: 'storage_disabled' };
      }
      return {
        kind: 'unavailable',
        reason: 'failed',
        failure: mapWahaHttpStatusToFailure(
          response.status,
          response.retryAfterMs,
        ),
      };
    }

    const name = isPlainRecord(response.body)
      ? sanitizeContactDisplayName(response.body.name)
      : undefined;
    return name !== undefined ? { kind: 'found', name } : { kind: 'not_saved' };
  }

  private async resolvePhoneJid(
    session: string,
    lid: string,
  ): Promise<
    | { readonly kind: 'resolved'; readonly phoneJid: string }
    | { readonly kind: 'stop'; readonly result: SavedContactNameResult }
  > {
    const response = await this.httpClient.requestJson({
      method: 'GET',
      path: `/api/${encodeURIComponent(session)}/lids/${encodeURIComponent(lid)}`,
    });
    if (response.kind === 'network_error') {
      return {
        kind: 'stop',
        result: {
          kind: 'unavailable',
          reason: 'failed',
          failure: response.failure,
        },
      };
    }
    if (response.status === 404) {
      return { kind: 'stop', result: { kind: 'not_saved' } };
    }
    if (response.status < 200 || response.status >= 300) {
      return {
        kind: 'stop',
        result: {
          kind: 'unavailable',
          reason: 'failed',
          failure: mapWahaHttpStatusToFailure(
            response.status,
            response.retryAfterMs,
          ),
        },
      };
    }
    const pn =
      isPlainRecord(response.body) && typeof response.body.pn === 'string'
        ? response.body.pn.trim()
        : '';
    return pn.length > 0 && !isLidJid(pn)
      ? { kind: 'resolved', phoneJid: pn }
      : { kind: 'stop', result: { kind: 'not_saved' } };
  }
}
