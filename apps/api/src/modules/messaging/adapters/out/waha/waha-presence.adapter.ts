// Concrete WAHA/GOWS implementation of optional `MessagingPresencePort`
// (MSG-03 #112, ND-2A).
//
// Operational guarantees:
// - Best-effort and non-throwing: returns structured `PresenceSignalResult`
//   and never blocks authorized outbound messages or business workflows.
// - Uses short timeouts (`config.presenceTimeoutMs`), zero automatic retries,
//   and zero artificial sleeps/delays.
// - Never marketed as guaranteed anti-ban protection; orchestration belongs
//   to `MSG-05/07`.

import type {
  MarkReadCommand,
  MessagingPresenceCapabilities,
  MessagingPresencePort,
  PresenceSignalResult,
  TypingSignalCommand,
} from '../../../application/ports/index.js';
import {
  isSafeWahaSessionName,
  type ValidatedWahaAdapterConfig,
} from './waha-config.js';
import {
  WahaHttpClient,
  mapWahaHttpStatusToFailure,
} from './waha-http.client.js';
import { WAHA_PROVIDER_ID } from './waha-pinning.js';

export interface WahaPresenceAdapterOptions {
  readonly config: ValidatedWahaAdapterConfig;
  readonly httpClient: WahaHttpClient;
}

export class WahaPresenceAdapter implements MessagingPresencePort {
  readonly capabilities: MessagingPresenceCapabilities;

  private readonly config: ValidatedWahaAdapterConfig;
  private readonly httpClient: WahaHttpClient;

  constructor(options: WahaPresenceAdapterOptions) {
    this.config = options.config;
    this.httpClient = options.httpClient;
    this.capabilities = Object.freeze({
      provider: WAHA_PROVIDER_ID,
      readReceipts: options.config.readReceipts,
      typingIndicators: options.config.typingIndicators,
    });
  }

  async markRead(command: MarkReadCommand): Promise<PresenceSignalResult> {
    if (!this.capabilities.readReceipts) {
      return { kind: 'unsupported', reason: 'capability_unavailable' };
    }

    const session = command.providerInstanceKey.trim();
    const chatId = command.chatExternalId.trim();
    const messageIds = command.providerMessageIds
      .map((id) => id.trim())
      .filter((id) => id.length > 0);

    if (!isSafeWahaSessionName(session) || !chatId || messageIds.length === 0) {
      return {
        kind: 'failed',
        failure: { code: 'invalid_response' },
      };
    }

    return this.postPresence('/api/sendSeen', {
      session,
      chatId,
      messageIds,
      type: 'read',
    });
  }

  async startTyping(
    command: TypingSignalCommand,
  ): Promise<PresenceSignalResult> {
    if (!this.capabilities.typingIndicators) {
      return { kind: 'unsupported', reason: 'capability_unavailable' };
    }

    const session = command.providerInstanceKey.trim();
    const chatId = command.chatExternalId.trim();
    if (!isSafeWahaSessionName(session) || !chatId) {
      return {
        kind: 'failed',
        failure: { code: 'invalid_response' },
      };
    }

    return this.postPresence('/api/startTyping', {
      session,
      chatId,
    });
  }

  async stopTyping(
    command: TypingSignalCommand,
  ): Promise<PresenceSignalResult> {
    if (!this.capabilities.typingIndicators) {
      return { kind: 'unsupported', reason: 'capability_unavailable' };
    }

    const session = command.providerInstanceKey.trim();
    const chatId = command.chatExternalId.trim();
    if (!isSafeWahaSessionName(session) || !chatId) {
      return {
        kind: 'failed',
        failure: { code: 'invalid_response' },
      };
    }

    return this.postPresence('/api/stopTyping', {
      session,
      chatId,
    });
  }

  private async postPresence(
    path: '/api/sendSeen' | '/api/startTyping' | '/api/stopTyping',
    body: Record<string, unknown>,
  ): Promise<PresenceSignalResult> {
    const response = await this.httpClient.requestJson({
      method: 'POST',
      path,
      body,
      timeoutMs: this.config.presenceTimeoutMs,
    });

    if (response.kind === 'network_error') {
      return { kind: 'failed', failure: response.failure };
    }

    if (response.status >= 200 && response.status < 300) {
      return { kind: 'applied' };
    }

    return {
      kind: 'failed',
      failure: mapWahaHttpStatusToFailure(
        response.status,
        response.retryAfterMs,
      ),
    };
  }
}
