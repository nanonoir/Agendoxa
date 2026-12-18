// Deterministic test doubles for `MessagingTransportPort` and optional
// `MessagingSessionLifecyclePort` (MSG-02 #111). Test code only: `apps/api`
// production build (`tsconfig.build.json`) excludes `test/`.
//
// Explicit boundary: webhook verification in this double is simulated
// (`authenticationKind: 'simulated_double'`) and NEVER certifies cryptographic
// HMAC security, WAHA/GOWS compatibility or native human detection.

import {
  DEFAULT_WEBHOOK_MAX_BODY_BYTES,
  type AuthenticatedWebhookIngress,
  type AuthorshipEvidence,
  type ConnectionObservation,
  type ConnectionState,
  type DeliveryUpdate,
  type EnsureInstanceCommand,
  type EnsureInstanceResult,
  type FailureEvidence,
  type IntegrationFailure,
  type MessagingProviderCapabilities,
  type MessagingSessionLifecyclePort,
  type MessagingTransportPort,
  type NonFailedDeliveryState,
  type NormalizeEventResult,
  type NormalizedMessageContent,
  type ObservableMessageAuthor,
  type ProviderTechnicalOrigin,
  type QrChallenge,
  type ReadConnectionCommand,
  type ReadConnectionResult,
  type ReadMessageMediaCommand,
  type ReadMessageMediaResult,
  type ReadQrCommand,
  type ReadQrResult,
  type RecoverStatusCommand,
  type RecoverStatusResult,
  type RequiredMediaMimeType,
  type SendOutcome,
  type SendTextCommand,
  type UtcInstant,
  type VerifyWebhookIngressInput,
  type WebhookHeaders,
  type WebhookIngressVerificationResult,
} from '../../src/modules/messaging/application/ports/index.js';
import { createAuthenticatedWebhookIngress } from '../../src/modules/messaging/adapters/in/webhook/authenticated-webhook-ingress.factory.js';
import { sanitizeContactDisplayName } from '../../src/modules/messaging/domain/contact-display-name.js';

const DEFAULT_SUPPORTED_MEDIA_MIME_TYPES: readonly RequiredMediaMimeType[] =
  Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

export const DOUBLE_WEBHOOK_SIGNATURE_HEADER = 'x-agendoxa-double-signature';

/** Builds the simulated signature header accepted by `FakeMessagingTransportDouble`. */
export function buildSimulatedWebhookSignature(credentialRef: string): string {
  return `sim:${credentialRef}`;
}

export interface ConnectionAssetScope {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
}

export interface MediaAssetScope extends ConnectionAssetScope {
  readonly mediaRef: string;
}

export interface StatusRecoveryScope extends ConnectionAssetScope {
  readonly correlationRef: string;
  readonly providerMessageId?: string;
}

export interface RecordedWebhookVerification {
  readonly byteLength: number;
  readonly maxBodyBytes: number;
  readonly credentialRef: string;
  readonly assignmentStatus: VerifyWebhookIngressInput['assignment']['status'];
  readonly providerInstanceKey: string;
  readonly result: WebhookIngressVerificationResult['kind'];
  readonly rejectionReason?: Extract<
    WebhookIngressVerificationResult,
    { readonly kind: 'rejected' }
  >['reason'];
}

export interface RecordedSendAttempt {
  readonly command: SendTextCommand;
  readonly outcome: SendOutcome;
}

export interface RecordedMediaRead {
  readonly command: ReadMessageMediaCommand;
  readonly resultKind: ReadMessageMediaResult['kind'];
}

export interface RecordedStatusRecovery {
  readonly command: RecoverStatusCommand;
  readonly result: RecoverStatusResult;
}

export interface RecordedReplayEntry {
  readonly index: number;
  readonly receivedAt: UtcInstant;
  readonly result: NormalizeEventResult;
}

export interface FakeMessagingTransportOptions {
  readonly provider?: string;
  readonly capabilities?: Partial<
    Omit<
      MessagingProviderCapabilities,
      'provider' | 'webhookAuthenticationKind' | 'nativeHumanDetection'
    >
  > & {
    /** Doubles may simulate `'unqualified'` or `'unsupported'`, never live `'qualified'`. */
    readonly nativeHumanDetection?: 'unqualified' | 'unsupported';
  };
  /** Deterministic clock for accepted send timestamps. */
  readonly now?: () => UtcInstant;
}

export interface SeededMediaAsset {
  readonly declaredMimeType: string;
  readonly bytes: Uint8Array;
}

const E164_PATTERN = /^\+[1-9]\d{6,14}$/;
const RFC3339_UTC_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function mediaScopeKey(scope: MediaAssetScope): string {
  return JSON.stringify([
    scope.tenantId,
    scope.connectionId,
    scope.providerInstanceKey,
    scope.mediaRef,
  ]);
}

function connectionScopeKey(scope: ConnectionAssetScope): string {
  return JSON.stringify([
    scope.tenantId,
    scope.connectionId,
    scope.providerInstanceKey,
  ]);
}

function recoveryScopeKey(scope: StatusRecoveryScope): string {
  return JSON.stringify([
    scope.tenantId,
    scope.connectionId,
    scope.providerInstanceKey,
    scope.correlationRef,
    scope.providerMessageId ?? null,
  ]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** `Date.parse` rolls days such as February 30 over instead of rejecting them. */
function isRealCalendarDate(instant: string): boolean {
  const date = instant.slice(0, 10);
  const parsed = new Date(`${date}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date)
  );
}

function validUtcInstant(value: unknown): UtcInstant | undefined {
  const candidate = nonEmptyString(value);
  if (!candidate || !RFC3339_UTC_PATTERN.test(candidate)) {
    return undefined;
  }
  return Number.isNaN(Date.parse(candidate)) ? undefined : candidate;
}

function getHeaderCaseInsensitive(
  headers: WebhookHeaders,
  headerName: string,
): string | undefined {
  const target = headerName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) {
      continue;
    }
    if (typeof value === 'string') {
      return value;
    }
    if (Array.isArray(value) && typeof value[0] === 'string') {
      return value[0];
    }
  }
  return undefined;
}

function parseContent(
  payload: Record<string, unknown>,
): NormalizedMessageContent {
  const contentType = nonEmptyString(payload.contentType) ?? 'text';
  if (contentType === 'text') {
    return {
      kind: 'text',
      text: typeof payload.text === 'string' ? payload.text : '',
    };
  }
  if (contentType === 'image' || contentType === 'pdf') {
    const mediaRef = nonEmptyString(payload.mediaRef);
    const declaredMimeType = nonEmptyString(payload.declaredMimeType);
    if (mediaRef && declaredMimeType) {
      const caption =
        typeof payload.caption === 'string' ? payload.caption : undefined;
      return caption !== undefined
        ? { kind: contentType, mediaRef, declaredMimeType, caption }
        : { kind: contentType, mediaRef, declaredMimeType };
    }
  }
  return {
    kind: 'unsupported',
    providerContentType: contentType,
  };
}

function resolveAuthorship(
  payload: Record<string, unknown>,
  nativeHumanDetection: 'unqualified' | 'unsupported',
): {
  readonly direction: 'INBOUND' | 'OUTBOUND';
  readonly author: ObservableMessageAuthor;
  readonly technicalOrigin: ProviderTechnicalOrigin;
  readonly authorshipEvidence: AuthorshipEvidence;
} {
  const rawDirection = payload.direction;
  const origin = nonEmptyString(payload.technicalOrigin);

  // Only an explicit INBOUND signal without a contradicting origin (or omitted
  // direction and origin) classifies as a customer inbound message.
  // Invalid/contradictory signals, such as an inbound self-echo, stay
  // unresolved rather than silently becoming customer commands.
  if (
    (rawDirection === 'INBOUND' &&
      (origin === undefined || origin === 'customer_inbound')) ||
    (rawDirection === undefined && origin === undefined)
  ) {
    return {
      direction: 'INBOUND',
      author: 'CUSTOMER',
      technicalOrigin: 'customer_inbound',
      authorshipEvidence: 'customer_inbound_signal',
    };
  }

  if (rawDirection !== 'OUTBOUND') {
    return {
      direction: 'OUTBOUND',
      author: 'UNRESOLVED',
      technicalOrigin: 'unknown',
      authorshipEvidence: 'insufficient_provider_signal',
    };
  }

  if (origin === 'api_echo') {
    // An API-originated outbound message could be AI or a CRM operator.
    // The stateless normalizer never guesses AI or HUMAN here.
    return {
      direction: 'OUTBOUND',
      author: 'UNRESOLVED',
      technicalOrigin: 'api_echo',
      authorshipEvidence: 'provider_confirmed_self_echo',
    };
  }
  if (
    origin === 'native_client' &&
    payload.confirmedNativeHuman === true &&
    nativeHumanDetection !== 'unsupported'
  ) {
    return {
      direction: 'OUTBOUND',
      author: 'HUMAN',
      technicalOrigin: 'native_client',
      authorshipEvidence: 'provider_confirmed_native_human',
    };
  }
  if (origin === 'ambiguous') {
    return {
      direction: 'OUTBOUND',
      author: 'AMBIGUOUS',
      technicalOrigin: 'unknown',
      authorshipEvidence: 'provider_ambiguous_outbound',
    };
  }

  return {
    direction: 'OUTBOUND',
    author: 'UNRESOLVED',
    technicalOrigin: 'unknown',
    authorshipEvidence: 'insufficient_provider_signal',
  };
}

function parseDeliveryUpdate(
  payload: Record<string, unknown>,
  tenantId: string,
  connectionId: string,
  providerInstanceKey: string,
  receivedAt: UtcInstant,
): DeliveryUpdate | undefined {
  const providerMessageId = nonEmptyString(payload.providerMessageId);
  if (!providerMessageId) {
    return undefined;
  }
  const occurredAt = validUtcInstant(payload.occurredAt) ?? receivedAt;
  const providerEventId = nonEmptyString(payload.providerEventId);
  const rawState = nonEmptyString(payload.state);
  const base = {
    tenantId,
    connectionId,
    providerInstanceKey,
    providerMessageId,
    ...(providerEventId !== undefined ? { providerEventId } : {}),
    occurredAt,
    receivedAt,
  };

  if (rawState === 'FAILED') {
    // Without explicit definitive proof, classify conservatively as uncertain.
    const failureEvidence: FailureEvidence =
      payload.failureEvidence === 'definitive' ? 'definitive' : 'uncertain';
    const failureCode = nonEmptyString(payload.failureCode);
    return {
      ...base,
      state: 'FAILED',
      failureEvidence,
      ...(failureCode !== undefined ? { failureCode } : {}),
    };
  }

  const nonFailedStates: readonly NonFailedDeliveryState[] = [
    'ACCEPTED',
    'DELIVERED',
    'READ',
    'UNKNOWN',
  ];
  const state: NonFailedDeliveryState = nonFailedStates.includes(
    rawState as NonFailedDeliveryState,
  )
    ? (rawState as NonFailedDeliveryState)
    : 'UNKNOWN';

  return {
    ...base,
    state,
  };
}

/**
 * Deterministic in-memory test double for `MessagingTransportPort`.
 * Records sends, media reads, status recoveries, webhook verifications and
 * replayed events without performing durable deduplication, ordering,
 * handoff, CRM notices or real cryptographic HMAC verification.
 */
export class FakeMessagingTransportDouble implements MessagingTransportPort {
  readonly capabilities: MessagingProviderCapabilities;
  readonly recordedWebhookVerifications: RecordedWebhookVerification[] = [];
  readonly recordedSends: RecordedSendAttempt[] = [];
  readonly recordedMediaReads: RecordedMediaRead[] = [];
  readonly recordedStatusRecoveries: RecordedStatusRecovery[] = [];
  readonly replayedEvents: RecordedReplayEntry[] = [];

  private readonly now: () => UtcInstant;
  private readonly nativeHumanMode: 'unqualified' | 'unsupported';
  private readonly queuedSendOutcomes: Array<
    (command: SendTextCommand) => SendOutcome
  > = [];
  private readonly mediaAssets = new Map<string, SeededMediaAsset>();
  private readonly scriptedMediaFailures = new Map<
    string,
    IntegrationFailure
  >();
  private readonly scriptedRecoveries = new Map<string, RecoverStatusResult>();
  private messageSequence = 0;

  constructor(options: FakeMessagingTransportOptions = {}) {
    const provider = options.provider ?? 'fake-double';
    this.now = options.now ?? (() => '2026-12-07T12:00:00.000Z');
    this.nativeHumanMode =
      options.capabilities?.nativeHumanDetection ?? 'unqualified';
    this.capabilities = Object.freeze({
      provider,
      sessionLifecycle: options.capabilities?.sessionLifecycle ?? 'qr_managed',
      inboundMediaDownload: options.capabilities?.inboundMediaDownload ?? true,
      statusRecovery: options.capabilities?.statusRecovery ?? true,
      nativeHumanDetection: this.nativeHumanMode,
      webhookAuthenticationKind: 'simulated_double',
      supportedMediaMimeTypes: Object.freeze([
        ...(options.capabilities?.supportedMediaMimeTypes ??
          DEFAULT_SUPPORTED_MEDIA_MIME_TYPES),
      ]),
    });
  }

  /** Scripts outcomes consumed in FIFO order by subsequent `sendText` calls. */
  scriptSendOutcomes(
    ...outcomes: Array<
      SendOutcome | ((command: SendTextCommand) => SendOutcome)
    >
  ): void {
    for (const outcome of outcomes) {
      this.queuedSendOutcomes.push(
        typeof outcome === 'function' ? outcome : () => outcome,
      );
    }
  }

  /** Seeds a media asset scoped to `(tenantId, connectionId, providerInstanceKey, mediaRef)`. */
  seedMediaAsset(scope: MediaAssetScope, asset: SeededMediaAsset): void {
    this.mediaAssets.set(mediaScopeKey(scope), asset);
  }

  /** Scripts a technical failure for `readMessageMedia` within the given scope. */
  scriptMediaFailure(
    scope: MediaAssetScope,
    failure: IntegrationFailure,
  ): void {
    this.scriptedMediaFailures.set(mediaScopeKey(scope), failure);
  }

  /** Scripts a `recoverStatus` response scoped to tenant, connection, instance and correlation/message IDs. */
  scriptStatusRecovery(
    scope: StatusRecoveryScope,
    result: RecoverStatusResult,
  ): void {
    this.scriptedRecoveries.set(recoveryScopeKey(scope), result);
  }

  /**
   * Deterministic replay helper: normalizes an ordered sequence of already
   * authenticated events (including duplicates, out-of-order or contradictory
   * updates) without deduplicating or reordering them inside the double.
   */
  replayAuthenticatedEvents(
    events: readonly AuthenticatedWebhookIngress[],
  ): NormalizeEventResult[] {
    return events.map((ingress) => {
      const result = this.normalizeEvent(ingress);
      this.replayedEvents.push({
        index: this.replayedEvents.length,
        receivedAt: ingress.receivedAt,
        result,
      });
      return result;
    });
  }

  verifyWebhookIngress(
    input: VerifyWebhookIngressInput,
  ): Promise<WebhookIngressVerificationResult> {
    const maxBodyBytes = input.maxBodyBytes ?? DEFAULT_WEBHOOK_MAX_BODY_BYTES;
    if (!Number.isFinite(maxBodyBytes) || maxBodyBytes < 0) {
      return Promise.reject(
        new RangeError('maxBodyBytes must be a finite non-negative number'),
      );
    }

    const actualBytes = input.rawBody.byteLength;

    if (actualBytes > maxBodyBytes) {
      this.recordedWebhookVerifications.push({
        byteLength: actualBytes,
        maxBodyBytes,
        credentialRef: input.credential.credentialRef,
        assignmentStatus: input.assignment.status,
        providerInstanceKey: input.assignment.providerInstanceKey,
        result: 'rejected',
        rejectionReason: 'payload_too_large',
      });
      return Promise.resolve({
        kind: 'rejected',
        reason: 'payload_too_large',
        maxBodyBytes,
        actualBytes,
      });
    }

    const credentialRef = input.credential.credentialRef.trim();
    const signatureHeader = getHeaderCaseInsensitive(
      input.headers,
      DOUBLE_WEBHOOK_SIGNATURE_HEADER,
    );

    if (!credentialRef || !signatureHeader) {
      this.recordedWebhookVerifications.push({
        byteLength: actualBytes,
        maxBodyBytes,
        credentialRef,
        assignmentStatus: input.assignment.status,
        providerInstanceKey: input.assignment.providerInstanceKey,
        result: 'rejected',
        rejectionReason: 'missing_credentials',
      });
      return Promise.resolve({
        kind: 'rejected',
        reason: 'missing_credentials',
      });
    }

    if (signatureHeader !== buildSimulatedWebhookSignature(credentialRef)) {
      this.recordedWebhookVerifications.push({
        byteLength: actualBytes,
        maxBodyBytes,
        credentialRef,
        assignmentStatus: input.assignment.status,
        providerInstanceKey: input.assignment.providerInstanceKey,
        result: 'rejected',
        rejectionReason: 'invalid_signature',
      });
      return Promise.resolve({
        kind: 'rejected',
        reason: 'invalid_signature',
      });
    }

    let parsedPayload: unknown;
    try {
      const decodedText = utf8Decoder.decode(input.rawBody);
      parsedPayload = JSON.parse(decodedText);
    } catch {
      this.recordedWebhookVerifications.push({
        byteLength: actualBytes,
        maxBodyBytes,
        credentialRef,
        assignmentStatus: input.assignment.status,
        providerInstanceKey: input.assignment.providerInstanceKey,
        result: 'rejected',
        rejectionReason: 'malformed_payload',
      });
      return Promise.resolve({
        kind: 'rejected',
        reason: 'malformed_payload',
      });
    }

    if (!isRecord(parsedPayload)) {
      this.recordedWebhookVerifications.push({
        byteLength: actualBytes,
        maxBodyBytes,
        credentialRef,
        assignmentStatus: input.assignment.status,
        providerInstanceKey: input.assignment.providerInstanceKey,
        result: 'rejected',
        rejectionReason: 'malformed_payload',
      });
      return Promise.resolve({
        kind: 'rejected',
        reason: 'malformed_payload',
      });
    }

    const ingress = createAuthenticatedWebhookIngress({
      provider: this.capabilities.provider,
      assignment: input.assignment,
      receivedAt: input.receivedAt,
      parsedPayload,
      authenticationKind: 'simulated_double',
    });

    this.recordedWebhookVerifications.push({
      byteLength: actualBytes,
      maxBodyBytes,
      credentialRef,
      assignmentStatus: input.assignment.status,
      providerInstanceKey: input.assignment.providerInstanceKey,
      result: 'authenticated',
    });

    return Promise.resolve({ kind: 'authenticated', ingress });
  }

  normalizeEvent(ingress: AuthenticatedWebhookIngress): NormalizeEventResult {
    const payload = isRecord(ingress.parsedPayload)
      ? ingress.parsedPayload
      : {};
    const providerEventName = nonEmptyString(payload.eventType) ?? 'unknown';

    if (ingress.assignment.status === 'retired') {
      return {
        kind: 'ignored',
        reason: 'retired_connection',
        providerEventName,
      };
    }
    if (ingress.assignment.status === 'stale_binding') {
      return {
        kind: 'ignored',
        reason: 'stale_binding',
        providerEventName,
      };
    }
    if (ingress.assignment.status === 'ambiguous') {
      return {
        kind: 'ignored',
        reason: 'ambiguous_assignment',
        providerEventName,
      };
    }

    // Never allow a payload-claimed instance key to cross-attribute an event.
    const claimedInstanceKey = nonEmptyString(payload.instanceKey);
    if (
      claimedInstanceKey !== undefined &&
      claimedInstanceKey !== ingress.assignment.providerInstanceKey
    ) {
      return {
        kind: 'ignored',
        reason: 'stale_binding',
        providerEventName,
      };
    }

    // Tenant and connection always come exclusively from the trusted assignment.
    const { tenantId, connectionId, providerInstanceKey } = ingress.assignment;

    if (providerEventName === 'message') {
      const providerMessageId = nonEmptyString(payload.providerMessageId);
      const externalSenderId = nonEmptyString(payload.externalSenderId);
      if (!providerMessageId || !externalSenderId) {
        return {
          kind: 'ignored',
          reason: 'missing_stable_identity',
          providerEventName,
        };
      }

      const rawVerifiedPhone = nonEmptyString(payload.verifiedPhoneE164);
      const verifiedPhoneE164 =
        rawVerifiedPhone && E164_PATTERN.test(rawVerifiedPhone)
          ? rawVerifiedPhone
          : undefined;
      const candidate = validUtcInstant(payload.providerSentAt);
      // Date.parse accepts 24:00:00, but RFC 3339 hours end at 23.
      const providerSentAt =
        candidate &&
        Number(candidate.slice(11, 13)) <= 23 &&
        isRealCalendarDate(candidate)
          ? candidate
          : undefined;
      const quotedProviderMessageId = nonEmptyString(
        payload.quotedProviderMessageId,
      );
      const authorship = resolveAuthorship(payload, this.nativeHumanMode);

      return {
        kind: 'normalized',
        event: {
          kind: 'message',
          message: {
            version: 'v1',
            tenantId,
            connectionId,
            provider: this.capabilities.provider,
            providerInstanceKey,
            providerMessageId,
            sender: {
              provider: this.capabilities.provider,
              providerInstanceKey,
              connectionId,
              externalSenderId,
              ...(verifiedPhoneE164 !== undefined ? { verifiedPhoneE164 } : {}),
              ...(authorship.direction === 'INBOUND' &&
              authorship.author === 'CUSTOMER' &&
              sanitizeContactDisplayName(payload.displayName) !== undefined
                ? {
                    displayName: sanitizeContactDisplayName(
                      payload.displayName,
                    )!,
                  }
                : {}),
            },
            direction: authorship.direction,
            author: authorship.author,
            technicalOrigin: authorship.technicalOrigin,
            authorshipEvidence: authorship.authorshipEvidence,
            ...(providerSentAt !== undefined ? { providerSentAt } : {}),
            receivedAt: ingress.receivedAt,
            ...(quotedProviderMessageId !== undefined
              ? { quotedProviderMessageId }
              : {}),
            content: parseContent(payload),
          },
        },
      };
    }

    if (providerEventName === 'delivery') {
      const update = parseDeliveryUpdate(
        payload,
        tenantId,
        connectionId,
        providerInstanceKey,
        ingress.receivedAt,
      );
      if (!update) {
        return {
          kind: 'ignored',
          reason: 'missing_stable_identity',
          providerEventName,
        };
      }
      return {
        kind: 'normalized',
        event: { kind: 'delivery', update },
      };
    }

    if (providerEventName === 'connection') {
      const state: ConnectionState =
        payload.state === 'CONNECTED' ? 'CONNECTED' : 'DISCONNECTED';
      const observedAt =
        validUtcInstant(payload.observedAt) ?? ingress.receivedAt;
      return {
        kind: 'normalized',
        event: {
          kind: 'connection',
          observation: {
            tenantId,
            connectionId,
            providerInstanceKey,
            state,
            observedAt,
          },
        },
      };
    }

    if (providerEventName === 'qr') {
      const qrData = nonEmptyString(payload.qrData);
      if (!qrData) {
        return {
          kind: 'ignored',
          reason: 'unsupported_event',
          providerEventName,
        };
      }
      const observedAt =
        validUtcInstant(payload.observedAt) ?? ingress.receivedAt;
      const expiresAt = validUtcInstant(payload.expiresAt);
      return {
        kind: 'normalized',
        event: {
          kind: 'qr',
          challenge: {
            tenantId,
            connectionId,
            providerInstanceKey,
            qrData,
            observedAt,
            ...(expiresAt !== undefined ? { expiresAt } : {}),
          },
        },
      };
    }

    return {
      kind: 'ignored',
      reason: 'unsupported_event',
      providerEventName,
    };
  }

  sendText(command: SendTextCommand): Promise<SendOutcome> {
    const scripted = this.queuedSendOutcomes.shift();
    let outcome: SendOutcome;
    if (scripted) {
      outcome = scripted(command);
    } else {
      this.messageSequence += 1;
      outcome = {
        kind: 'accepted',
        providerMessageId: `${this.capabilities.provider}-msg-${this.messageSequence}`,
        correlationRef: command.correlationRef,
        acceptedAt: this.now(),
      };
    }

    this.recordedSends.push({ command, outcome });
    return Promise.resolve(outcome);
  }

  readMessageMedia(
    command: ReadMessageMediaCommand,
  ): Promise<ReadMessageMediaResult> {
    if (!this.capabilities.inboundMediaDownload) {
      const result: ReadMessageMediaResult = {
        kind: 'unsupported',
        reason: 'capability_unavailable',
      };
      this.recordedMediaReads.push({ command, resultKind: result.kind });
      return Promise.resolve(result);
    }

    const key = mediaScopeKey({
      tenantId: command.tenantId,
      connectionId: command.connectionId,
      providerInstanceKey: command.providerInstanceKey,
      mediaRef: command.mediaRef,
    });
    const scriptedFailure = this.scriptedMediaFailures.get(key);
    if (scriptedFailure) {
      const result: ReadMessageMediaResult = {
        kind: 'failed',
        failure: scriptedFailure,
      };
      this.recordedMediaReads.push({ command, resultKind: result.kind });
      return Promise.resolve(result);
    }

    const asset = this.mediaAssets.get(key);
    if (!asset) {
      const result: ReadMessageMediaResult = {
        kind: 'failed',
        failure: { code: 'not_found', detail: 'media_not_found' },
      };
      this.recordedMediaReads.push({ command, resultKind: result.kind });
      return Promise.resolve(result);
    }

    if (
      command.maxBytes !== undefined &&
      asset.bytes.byteLength > command.maxBytes
    ) {
      const result: ReadMessageMediaResult = {
        kind: 'failed',
        failure: { code: 'payload_too_large', detail: 'media_exceeds_limit' },
      };
      this.recordedMediaReads.push({ command, resultKind: result.kind });
      return Promise.resolve(result);
    }

    const result: ReadMessageMediaResult = {
      kind: 'bytes',
      declaredMimeType: asset.declaredMimeType,
      bytes: asset.bytes,
    };
    this.recordedMediaReads.push({ command, resultKind: result.kind });
    return Promise.resolve(result);
  }

  recoverStatus(command: RecoverStatusCommand): Promise<RecoverStatusResult> {
    if (!this.capabilities.statusRecovery) {
      const result: RecoverStatusResult = {
        kind: 'unsupported',
        reason: 'capability_unavailable',
      };
      this.recordedStatusRecoveries.push({ command, result });
      return Promise.resolve(result);
    }

    const exactKey = recoveryScopeKey({
      tenantId: command.tenantId,
      connectionId: command.connectionId,
      providerInstanceKey: command.providerInstanceKey,
      correlationRef: command.correlationRef,
      providerMessageId: command.providerMessageId,
    });
    const result: RecoverStatusResult = this.scriptedRecoveries.get(
      exactKey,
    ) ?? {
      kind: 'unresolved',
      reason: 'not_found',
    };
    this.recordedStatusRecoveries.push({ command, result });
    return Promise.resolve(result);
  }
}

/**
 * Deterministic in-memory double for the optional `MessagingSessionLifecyclePort`.
 * Segregated from `FakeMessagingTransportDouble` per D1 and strictly scoped by
 * `(tenantId, connectionId, providerInstanceKey)`.
 */
export class FakeMessagingSessionLifecycleDouble implements MessagingSessionLifecyclePort {
  readonly recordedEnsureInstances: EnsureInstanceCommand[] = [];
  readonly recordedConnectionReads: ReadConnectionCommand[] = [];
  readonly recordedQrReads: ReadQrCommand[] = [];

  private readonly ensuredInstances = new Set<string>();
  private readonly connectionStates = new Map<string, ConnectionObservation>();
  private readonly qrChallenges = new Map<string, QrChallenge>();
  private readonly scriptedFailures = new Map<string, IntegrationFailure>();
  private readonly now: () => UtcInstant;

  constructor(options: { readonly now?: () => UtcInstant } = {}) {
    this.now = options.now ?? (() => '2026-12-07T12:00:00.000Z');
  }

  seedConnectionState(observation: ConnectionObservation): void {
    this.connectionStates.set(connectionScopeKey(observation), observation);
  }

  seedQrChallenge(challenge: QrChallenge): void {
    this.qrChallenges.set(connectionScopeKey(challenge), challenge);
  }

  scriptFailure(
    operation: 'ensureInstance' | 'readConnection' | 'readQr',
    scope: ConnectionAssetScope,
    failure: IntegrationFailure,
  ): void {
    this.scriptedFailures.set(
      `${operation}:${connectionScopeKey(scope)}`,
      failure,
    );
  }

  ensureInstance(
    command: EnsureInstanceCommand,
  ): Promise<EnsureInstanceResult> {
    this.recordedEnsureInstances.push(command);
    const key = connectionScopeKey(command);
    const failure = this.scriptedFailures.get(`ensureInstance:${key}`);
    if (failure) {
      return Promise.resolve({ kind: 'failed', failure });
    }

    const alreadyExisted = this.ensuredInstances.has(key);
    this.ensuredInstances.add(key);
    return Promise.resolve({
      kind: 'ready',
      providerInstanceKey: command.providerInstanceKey,
      alreadyExisted,
    });
  }

  readConnection(
    command: ReadConnectionCommand,
  ): Promise<ReadConnectionResult> {
    this.recordedConnectionReads.push(command);
    const key = connectionScopeKey(command);
    const failure = this.scriptedFailures.get(`readConnection:${key}`);
    if (failure) {
      return Promise.resolve({ kind: 'failed', failure });
    }

    const observation = this.connectionStates.get(key) ?? {
      tenantId: command.tenantId,
      connectionId: command.connectionId,
      providerInstanceKey: command.providerInstanceKey,
      state: 'DISCONNECTED',
      observedAt: this.now(),
    };
    return Promise.resolve({ kind: 'observed', observation });
  }

  readQr(command: ReadQrCommand): Promise<ReadQrResult> {
    this.recordedQrReads.push(command);
    const key = connectionScopeKey(command);
    const failure = this.scriptedFailures.get(`readQr:${key}`);
    if (failure) {
      return Promise.resolve({ kind: 'failed', failure });
    }

    const observation = this.connectionStates.get(key);
    if (observation?.state === 'CONNECTED') {
      return Promise.resolve({ kind: 'already_connected', observation });
    }

    const challenge = this.qrChallenges.get(key);
    if (!challenge) {
      return Promise.resolve({ kind: 'unavailable', reason: 'not_ready' });
    }

    return Promise.resolve({ kind: 'challenge', challenge });
  }
}
