// Concrete WAHA/GOWS implementation of `MessagingTransportPort` (MSG-03 #112).
// Delegates webhook authentication and normalization to `adapters/in/webhook/`
// so outbound adapters never import `authenticated-webhook-ingress.factory.js`.
//
// Invariants:
// - `capabilities.nativeHumanDetection` is `'qualified'` after live INT-Q-05 Q4
//   qualification (31/31 turns, 0% ambiguity/FP/FN) and explicit approval (2026-12-09).
// - Zero automatic retries, zero rerouting across connections/providers, and
//   zero reply suppression inside transport.
// - Conservative `rejected` vs `unknown` classification on `sendText`: never
//   claims `rejected` without sufficient evidence that WAHA refused submission.
// - Anti-SSRF media reads strictly pinned to `/api/files/{session}/{mediaRef}`
//   plus message-ID linkage checks when WAHA's `{messageId}.{ext}` naming applies.
// - Conservative `recoverStatus` using WAHA GOWS `GET /api/{session}/chats/{chatIdOrAll}/messages/{messageId}`.

import type {
  AuthenticatedWebhookIngress,
  MessagingProviderCapabilities,
  MessagingTransportPort,
  NormalizeEventResult,
  ReadMessageMediaCommand,
  ReadMessageMediaResult,
  RecoverStatusCommand,
  RecoverStatusResult,
  RequiredMediaMimeType,
  SendOutcome,
  SendRejectionCode,
  SendTextCommand,
  UtcInstant,
  VerifyWebhookIngressInput,
  WebhookIngressVerificationResult,
} from '../../../application/ports/index.js';
import {
  mapWahaAckToDeliveryState,
  normalizeWahaEvent,
  parseWahaProviderTimestamp,
} from '../../in/webhook/waha-event-normalizer.js';
import { WahaWebhookVerifier } from '../../in/webhook/waha-webhook-verifier.js';
import { isWahaRestrictionSendError } from './waha-connection-signals.js';
import {
  isSafeWahaMediaFilename,
  isSafeWahaSessionName,
  type ValidatedWahaAdapterConfig,
  type WebhookSecretResolver,
} from './waha-config.js';
import {
  WahaHttpClient,
  mapWahaHttpStatusToFailure,
} from './waha-http.client.js';
import { WAHA_PROVIDER_ID } from './waha-pinning.js';

const SUPPORTED_MEDIA_MIMES: readonly RequiredMediaMimeType[] = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

const WAHA_SERIALIZED_MESSAGE_ID_PATTERN =
  /^(true|false)_([^_]+@[^_]+)_([^.\s/\\]+)$/;
const WAHA_MESSAGE_FILENAME_PREFIX_PATTERN =
  /^((?:true|false)_[^_]+@[^_]+_[^.\s/\\]+)(?:\.[A-Za-z0-9]{1,10})?$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractResponseMessageId(body: unknown): string | undefined {
  if (!isPlainRecord(body)) {
    return undefined;
  }
  const direct = nonEmptyString(body.id);
  if (direct) {
    return direct;
  }
  if (isPlainRecord(body.id)) {
    return nonEmptyString(body.id._serialized) ?? nonEmptyString(body.id.id);
  }
  return undefined;
}

function extractSafeErrorText(body: unknown): string {
  if (!isPlainRecord(body)) {
    return '';
  }
  const rawMessage = body.message ?? body.error;
  if (typeof rawMessage === 'string') {
    return rawMessage.toLowerCase();
  }
  if (Array.isArray(rawMessage)) {
    return rawMessage
      .filter((entry): entry is string => typeof entry === 'string')
      .join(' ')
      .toLowerCase();
  }
  return '';
}

function classifyDefinitiveSendRejection(
  status: number,
  body: unknown,
): SendRejectionCode | undefined {
  if (status === 429) {
    return 'rate_limited';
  }
  if (status === 404) {
    return 'connection_not_ready';
  }
  if (status !== 400 && status !== 422) {
    return undefined;
  }

  const text = extractSafeErrorText(body);
  if (
    text.includes('session') &&
    (text.includes('not working') ||
      text.includes('not found') ||
      text.includes('stopped') ||
      text.includes('disconnected') ||
      text.includes('status'))
  ) {
    return 'connection_not_ready';
  }
  if (
    text.includes('chatid') ||
    text.includes('recipient') ||
    text.includes('not registered') ||
    text.includes('no lid') ||
    text.includes('invalid number') ||
    text.includes('phone')
  ) {
    return 'invalid_recipient';
  }
  return 'invalid_request';
}

export function extractChatIdFromWahaMessageId(
  providerMessageId: string,
): string | undefined {
  const match = WAHA_SERIALIZED_MESSAGE_ID_PATTERN.exec(
    providerMessageId.trim(),
  );
  return match?.[2];
}

function matchesMessageFilenameLinkage(
  mediaRef: string,
  providerMessageId: string,
): boolean {
  const match = WAHA_MESSAGE_FILENAME_PREFIX_PATTERN.exec(mediaRef);
  if (!match?.[1]) {
    // Opaque non-message-prefixed filename (e.g. fixtures or custom storage key).
    return true;
  }
  return match[1] === providerMessageId.trim();
}

function isSafeWahaPathSegment(value: string): boolean {
  if (!value || value.includes('..') || /[/?#\\]/.test(value)) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return false;
    }
  }
  return true;
}

export interface WahaMessagingTransportAdapterOptions {
  readonly config: ValidatedWahaAdapterConfig;
  readonly httpClient: WahaHttpClient;
  readonly secretResolver: WebhookSecretResolver;
  readonly now?: () => UtcInstant;
  readonly nowMs?: () => number;
}

export class WahaMessagingTransportAdapter implements MessagingTransportPort {
  readonly capabilities: MessagingProviderCapabilities;

  private readonly config: ValidatedWahaAdapterConfig;
  private readonly httpClient: WahaHttpClient;
  private readonly webhookVerifier: WahaWebhookVerifier;
  private readonly now: () => UtcInstant;

  constructor(options: WahaMessagingTransportAdapterOptions) {
    this.config = options.config;
    this.httpClient = options.httpClient;
    this.now = options.now ?? (() => new Date().toISOString());
    this.webhookVerifier = new WahaWebhookVerifier({
      secretResolver: options.secretResolver,
      ...(options.nowMs !== undefined ? { now: options.nowMs } : {}),
    });

    this.capabilities = Object.freeze({
      provider: WAHA_PROVIDER_ID,
      sessionLifecycle: 'qr_managed',
      inboundMediaDownload: options.config.inboundMediaDownload,
      statusRecovery: options.config.statusRecovery,
      // Promoted to 'qualified' after live INT-Q-05 Q4 PASS (31/31 turns, 0% ambiguity/FP/FN)
      // and explicit product approval (2026-12-09, see docs/references/waha-gows-qualification-report.md).
      nativeHumanDetection: 'qualified',
      webhookAuthenticationKind: 'cryptographic_signature',
      supportedMediaMimeTypes: SUPPORTED_MEDIA_MIMES,
    });
  }

  verifyWebhookIngress(
    input: VerifyWebhookIngressInput,
  ): Promise<WebhookIngressVerificationResult> {
    return this.webhookVerifier.verifyWebhookIngress(input);
  }

  normalizeEvent(ingress: AuthenticatedWebhookIngress): NormalizeEventResult {
    return normalizeWahaEvent(ingress, {
      nativeHumanDetection: this.capabilities.nativeHumanDetection,
    });
  }

  async sendText(command: SendTextCommand): Promise<SendOutcome> {
    const session = command.providerInstanceKey.trim();
    const chatId = command.recipientExternalId.trim();
    if (!isSafeWahaSessionName(session) || !chatId) {
      return {
        kind: 'rejected',
        correlationRef: command.correlationRef,
        rejection: { code: 'invalid_request' },
      };
    }

    const response = await this.httpClient.requestJson({
      method: 'POST',
      path: '/api/sendText',
      body: {
        session,
        chatId,
        text: command.text,
      },
    });

    if (response.kind === 'network_error') {
      return {
        kind: 'unknown',
        correlationRef: command.correlationRef,
        failure: response.failure,
      };
    }

    if (response.status >= 200 && response.status < 300) {
      const providerMessageId = extractResponseMessageId(response.body);
      if (!providerMessageId) {
        return {
          kind: 'unknown',
          correlationRef: command.correlationRef,
          failure: { code: 'invalid_response' },
        };
      }
      return {
        kind: 'accepted',
        providerMessageId,
        correlationRef: command.correlationRef,
        acceptedAt: this.now(),
      };
    }

    // 463/475: the provider reports a restriction. The numeric error alone does
    // not prove the message was not submitted, so the outcome stays `unknown`
    // (status recovery, never a resend) and the signal travels alongside it.
    if (isWahaRestrictionSendError(response.status, response.body)) {
      return {
        kind: 'unknown',
        correlationRef: command.correlationRef,
        failure: mapWahaHttpStatusToFailure(
          response.status,
          response.retryAfterMs,
        ),
        signals: { restriction: 'active' },
      };
    }

    const definitiveRejection = classifyDefinitiveSendRejection(
      response.status,
      response.body,
    );
    if (definitiveRejection !== undefined) {
      return {
        kind: 'rejected',
        correlationRef: command.correlationRef,
        rejection:
          response.retryAfterMs !== undefined &&
          definitiveRejection === 'rate_limited'
            ? { code: definitiveRejection, retryAfterMs: response.retryAfterMs }
            : { code: definitiveRejection },
      };
    }

    // 5xx, 408, 401/403, or ambiguous statuses never claim definitive rejection.
    return {
      kind: 'unknown',
      correlationRef: command.correlationRef,
      failure: mapWahaHttpStatusToFailure(
        response.status,
        response.retryAfterMs,
      ),
    };
  }

  async readMessageMedia(
    command: ReadMessageMediaCommand,
  ): Promise<ReadMessageMediaResult> {
    if (!this.capabilities.inboundMediaDownload) {
      return { kind: 'unsupported', reason: 'capability_unavailable' };
    }

    const session = command.providerInstanceKey.trim();
    const mediaRef = command.mediaRef.trim();
    const providerMessageId = command.providerMessageId.trim();
    const externalSenderId = command.externalSenderId.trim();

    if (
      !isSafeWahaSessionName(session) ||
      !isSafeWahaMediaFilename(mediaRef) ||
      !isSafeWahaPathSegment(providerMessageId) ||
      !isSafeWahaPathSegment(externalSenderId)
    ) {
      return {
        kind: 'failed',
        failure: { code: 'not_found' },
      };
    }

    // When mediaRef embeds a WAHA message ID, enforce exact linkage to command.providerMessageId.
    if (!matchesMessageFilenameLinkage(mediaRef, providerMessageId)) {
      return {
        kind: 'failed',
        failure: { code: 'not_found' },
      };
    }

    const requestedMaxBytes = command.maxBytes ?? this.config.maxMediaBytes;
    if (
      !Number.isFinite(requestedMaxBytes) ||
      !Number.isInteger(requestedMaxBytes) ||
      requestedMaxBytes <= 0
    ) {
      throw new RangeError('maxBytes must be a positive integer');
    }
    const effectiveMaxBytes = Math.min(
      requestedMaxBytes,
      this.config.maxMediaBytes,
    );

    const path =
      `/api/files/${encodeURIComponent(session)}/${encodeURIComponent(mediaRef)}` as const;

    let download = await this.httpClient.getBinary({
      path,
      maxBytes: effectiveMaxBytes,
    });

    // WAHA expires cached media files after WHATSAPP_FILES_LIFETIME (default 180s).
    // On 404, re-hydrate on demand once from the exact message record and retry
    // the bounded binary download without ever changing the validated mediaRef.
    if (download.kind === 'failed' && download.failure.code === 'not_found') {
      const rehydrate = await this.httpClient.requestJson({
        method: 'GET',
        path: `/api/${encodeURIComponent(session)}/chats/${encodeURIComponent(externalSenderId)}/messages/${encodeURIComponent(providerMessageId)}?downloadMedia=true`,
      });
      if (
        rehydrate.kind === 'http' &&
        rehydrate.status >= 200 &&
        rehydrate.status < 300
      ) {
        download = await this.httpClient.getBinary({
          path,
          maxBytes: effectiveMaxBytes,
        });
      }
    }

    if (download.kind === 'failed') {
      return download;
    }

    return {
      kind: 'bytes',
      declaredMimeType: download.declaredMimeType,
      bytes: download.bytes,
    };
  }

  async recoverStatus(
    command: RecoverStatusCommand,
  ): Promise<RecoverStatusResult> {
    if (!this.capabilities.statusRecovery) {
      return { kind: 'unsupported', reason: 'capability_unavailable' };
    }

    const session = command.providerInstanceKey.trim();
    if (!isSafeWahaSessionName(session)) {
      return {
        kind: 'failed',
        failure: { code: 'invalid_response' },
      };
    }

    // Without a providerMessageId, never resend, never search by text, never guess.
    const providerMessageId = command.providerMessageId?.trim();
    if (!providerMessageId) {
      return { kind: 'unresolved', reason: 'pending' };
    }

    // Use deterministic chatId extracted from WAHA serialized ID, or GOWS `all`.
    const chatId = extractChatIdFromWahaMessageId(providerMessageId) ?? 'all';
    if (
      !isSafeWahaPathSegment(providerMessageId) ||
      !isSafeWahaPathSegment(chatId)
    ) {
      return {
        kind: 'failed',
        failure: { code: 'invalid_response' },
      };
    }
    const path =
      `/api/${encodeURIComponent(session)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(providerMessageId)}?downloadMedia=false` as const;

    const response = await this.httpClient.requestJson({
      method: 'GET',
      path,
    });

    if (response.kind === 'network_error') {
      return { kind: 'failed', failure: response.failure };
    }

    if (response.status === 404) {
      return { kind: 'unresolved', reason: 'not_found' };
    }

    if (response.status < 200 || response.status >= 300) {
      return {
        kind: 'failed',
        failure: mapWahaHttpStatusToFailure(
          response.status,
          response.retryAfterMs,
        ),
      };
    }

    if (!isPlainRecord(response.body)) {
      return { kind: 'unresolved', reason: 'ambiguous_provider_state' };
    }

    const hasAckSignal =
      typeof response.body.ack === 'number' ||
      typeof response.body.ackName === 'string';
    if (!hasAckSignal) {
      return { kind: 'unresolved', reason: 'ambiguous_provider_state' };
    }

    const mapped = mapWahaAckToDeliveryState(
      response.body.ack,
      response.body.ackName,
    );
    const observedAt =
      parseWahaProviderTimestamp(response.body.timestamp) ?? this.now();
    const resolvedId =
      extractResponseMessageId(response.body) ?? providerMessageId;

    if (mapped.state === 'FAILED') {
      return {
        kind: 'known',
        state: 'FAILED',
        failureEvidence: mapped.failureEvidence,
        providerMessageId: resolvedId,
        observedAt,
      };
    }

    return {
      kind: 'known',
      state: mapped.state,
      providerMessageId: resolvedId,
      observedAt,
    };
  }
}
