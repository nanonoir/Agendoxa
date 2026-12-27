// Reusable provider-neutral conformance suite for `MessagingTransportPort`
// (and optional `MessagingSessionLifecyclePort`) (MSG-02 #111).
//
// Any future concrete adapter (WAHA/GOWS in MSG-03, YCloud in MSG-10, Meta
// Cloud API in MSG-08) supplies a `MessagingTransportConformanceHarness` that
// translates neutral scenarios into its provider wire format and runs this
// suite. Passing this suite with a double verifies contract compliance only;
// live provider qualification (HMAC, @lid, native human detection, clock skew,
// real FAILED ack mapping) remains a mandatory MSG-03 live gate.

import { describe, expect, it } from 'vitest';
import type {
  ConnectionObservation,
  ConnectionSignals,
  DeliveryUpdate,
  IntegrationFailure,
  MessagingSessionLifecyclePort,
  MessagingTransportPort,
  NormalizeEventResult,
  NormalizedMessage,
  QrChallenge,
  RecoverStatusResult,
  SendOutcome,
  SendTextCommand,
  TrustedConnectionAssignment,
  UtcInstant,
  WebhookCredentialRef,
  WebhookHeaders,
} from '../../src/modules/messaging/application/ports/index.js';
import {
  FIXTURE_TIMESTAMPS,
  identityAndAttributionFixtures,
  normalizationAndTransportFixtures,
  webhookAuthenticationFixtures,
  type ConformanceProviderEventScenario,
} from './messaging-transport.fixtures.js';

export interface EncodedWebhookRequest {
  readonly rawBody: Uint8Array;
  readonly headers: WebhookHeaders;
}

export interface ConformanceMediaScope {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  readonly mediaRef: string;
}

export interface ConformanceRecoveryScope {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  readonly correlationRef: string;
  readonly providerMessageId?: string;
}

export interface MessagingTransportConformanceContext {
  readonly port: MessagingTransportPort;
  readonly sessionLifecycle?: MessagingSessionLifecyclePort;
  encodeSignedWebhook(
    payload: unknown,
    credential: WebhookCredentialRef,
  ): EncodedWebhookRequest;
  encodeUnsignedWebhook(payload: unknown): EncodedWebhookRequest;
  encodeInvalidSignatureWebhook(
    payload: unknown,
    credential: WebhookCredentialRef,
  ): EncodedWebhookRequest;
  encodeRawSignedBytes(
    rawBytes: Uint8Array,
    credential: WebhookCredentialRef,
  ): EncodedWebhookRequest;
  buildProviderPayload(scenario: ConformanceProviderEventScenario): unknown;
  scriptSendOutcome(outcome: SendOutcome): void;
  seedMediaAsset(
    scope: ConformanceMediaScope,
    asset: { readonly declaredMimeType: string; readonly bytes: Uint8Array },
  ): void;
  scriptMediaFailure(
    scope: ConformanceMediaScope,
    failure: IntegrationFailure,
  ): void;
  scriptStatusRecovery(
    scope: ConformanceRecoveryScope,
    result: RecoverStatusResult,
  ): void;
  getRecordedSends(): readonly SendTextCommand[];
}

export interface MessagingTransportConformanceHarness {
  readonly suiteName: string;
  /**
   * How a `qr_managed` provider delivers QR pairing payloads:
   * - `'webhook_push'` (default): provider pushes `qrData` inside a webhook
   *   event normalized by `normalizeEvent()`.
   * - `'pull_only'`: provider emits a non-QR status webhook (e.g. WAHA
   *   `session.status: SCAN_QR_CODE`) and exposes `qrData` strictly through
   *   `MessagingSessionLifecyclePort.readQr()`. The suite asserts both that
   *   the status webhook normalizes to `connection: DISCONNECTED` without
   *   fabricating `qrData` AND that `readQr()` returns a valid `QrChallenge`.
   */
  readonly qrDeliveryMode?: 'webhook_push' | 'pull_only';
  /** Additive neutral evidence this adapter reports on a connected session. */
  readonly connectedObservationEvidence?: ConnectionSignals;
  /** Additive neutral evidence reported while the provider awaits a QR scan. */
  readonly qrPendingObservationEvidence?: ConnectionSignals;
  /**
   * Whether the provider documents verifiable terminal failure codes that allow
   * classifying post-acceptance `FAILED` updates as `failureEvidence: 'definitive'`.
   * - `true` (default): suite verifies both `'definitive'` and conservative
   *   `'uncertain'` classifications.
   * - `false` (e.g. WAHA/GOWS `ack: -1` / `ERROR`): suite positively asserts
   *   that failure webhooks and `recoverStatus()` never promote insufficient
   *   provider signals to `'definitive'` and always classify as `'uncertain'`.
   */
  readonly supportsDefinitiveDeliveryFailure?: boolean;
  /** Creates the adapter under test with its real/declared capabilities. */
  createContext(): MessagingTransportConformanceContext;
  /**
   * Optional factory for adapters/doubles that can disable optional capabilities
   * (`inboundMediaDownload`, `statusRecovery`) to verify graceful degradation.
   * Adapters that already declare `false` natively are verified via `createContext()`.
   */
  createDegradedCapabilitiesContext?(): MessagingTransportConformanceContext;
}

const utf8Encoder = new TextEncoder();

function expectNormalizedMessage(
  result: NormalizeEventResult,
): NormalizedMessage {
  expect(result.kind).toBe('normalized');
  if (result.kind !== 'normalized') {
    throw new Error(
      `Expected normalized event, got ignored (${result.reason})`,
    );
  }
  expect(result.event.kind).toBe('message');
  if (result.event.kind !== 'message') {
    throw new Error(`Expected message event, got ${result.event.kind}`);
  }
  return result.event.message;
}

function expectNormalizedDelivery(
  result: NormalizeEventResult,
): DeliveryUpdate {
  expect(result.kind).toBe('normalized');
  if (result.kind !== 'normalized') {
    throw new Error(
      `Expected normalized event, got ignored (${result.reason})`,
    );
  }
  expect(result.event.kind).toBe('delivery');
  if (result.event.kind !== 'delivery') {
    throw new Error(`Expected delivery event, got ${result.event.kind}`);
  }
  return result.event.update;
}

function expectNormalizedConnection(
  result: NormalizeEventResult,
): ConnectionObservation {
  expect(result.kind).toBe('normalized');
  if (result.kind !== 'normalized') {
    throw new Error(
      `Expected normalized event, got ignored (${result.reason})`,
    );
  }
  expect(result.event.kind).toBe('connection');
  if (result.event.kind !== 'connection') {
    throw new Error(`Expected connection event, got ${result.event.kind}`);
  }
  return result.event.observation;
}

function expectNormalizedQr(result: NormalizeEventResult): QrChallenge {
  expect(result.kind).toBe('normalized');
  if (result.kind !== 'normalized') {
    throw new Error(
      `Expected normalized event, got ignored (${result.reason})`,
    );
  }
  expect(result.event.kind).toBe('qr');
  if (result.event.kind !== 'qr') {
    throw new Error(`Expected qr event, got ${result.event.kind}`);
  }
  return result.event.challenge;
}

async function authenticateScenario(
  ctx: MessagingTransportConformanceContext,
  scenario: ConformanceProviderEventScenario,
  assignment: TrustedConnectionAssignment = identityAndAttributionFixtures.activePrimary,
  receivedAt: UtcInstant = FIXTURE_TIMESTAMPS.receivedAt,
) {
  const payload = ctx.buildProviderPayload(scenario);
  const request = ctx.encodeSignedWebhook(
    payload,
    webhookAuthenticationFixtures.primaryCredential,
  );
  const verified = await ctx.port.verifyWebhookIngress({
    rawBody: request.rawBody,
    headers: request.headers,
    credential: webhookAuthenticationFixtures.primaryCredential,
    assignment,
    receivedAt,
  });
  expect(verified.kind).toBe('authenticated');
  if (verified.kind !== 'authenticated') {
    throw new Error(
      `Expected signed fixture webhook to authenticate, got rejected (${verified.reason})`,
    );
  }
  return verified.ingress;
}

export function runMessagingTransportConformanceSuite(
  harness: MessagingTransportConformanceHarness,
): void {
  describe(`MessagingTransportPort conformance · ${harness.suiteName}`, () => {
    describe('1. Declared capabilities, segregated session lifecycle and degradation', () => {
      it('declares coherent provider capabilities matching its session lifecycle segregation', async () => {
        const ctx = harness.createContext();
        expect(ctx.port.capabilities.provider.trim().length).toBeGreaterThan(0);
        expect(['qr_managed', 'provider_managed']).toContain(
          ctx.port.capabilities.sessionLifecycle,
        );
        expect(['qualified', 'unqualified', 'unsupported']).toContain(
          ctx.port.capabilities.nativeHumanDetection,
        );

        if (ctx.port.capabilities.inboundMediaDownload) {
          expect(ctx.port.capabilities.supportedMediaMimeTypes).toContain(
            'application/pdf',
          );
          expect(ctx.port.capabilities.supportedMediaMimeTypes).toContain(
            'image/jpeg',
          );
        }

        if (ctx.port.capabilities.sessionLifecycle === 'provider_managed') {
          expect(ctx.sessionLifecycle).toBeUndefined();
          return;
        }

        // `qr_managed` adapters must supply segregated `MessagingSessionLifecyclePort`.
        expect(ctx.sessionLifecycle).toBeDefined();
        const lifecycle = ctx.sessionLifecycle;
        if (!lifecycle) {
          return;
        }
        const primary = identityAndAttributionFixtures.activePrimary;

        const firstEnsure = await lifecycle.ensureInstance({
          tenantId: primary.tenantId,
          connectionId: primary.connectionId,
          providerInstanceKey: primary.providerInstanceKey,
          webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
        });
        const secondEnsure = await lifecycle.ensureInstance({
          tenantId: primary.tenantId,
          connectionId: primary.connectionId,
          providerInstanceKey: primary.providerInstanceKey,
          webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
        });
        const connection = await lifecycle.readConnection({
          tenantId: primary.tenantId,
          connectionId: primary.connectionId,
          providerInstanceKey: primary.providerInstanceKey,
        });
        const qr = await lifecycle.readQr({
          tenantId: primary.tenantId,
          connectionId: primary.connectionId,
          providerInstanceKey: primary.providerInstanceKey,
        });

        expect(firstEnsure).toEqual({
          kind: 'ready',
          providerInstanceKey: primary.providerInstanceKey,
          alreadyExisted: false,
        });
        expect(secondEnsure).toEqual({
          kind: 'ready',
          providerInstanceKey: primary.providerInstanceKey,
          alreadyExisted: true,
        });
        expect(connection.kind).toBe('observed');
        expect(['challenge', 'already_connected', 'unavailable']).toContain(
          qr.kind,
        );
      });

      it('degrades cleanly with capability_unavailable when optional capabilities are disabled', async () => {
        const ctx = harness.createDegradedCapabilitiesContext
          ? harness.createDegradedCapabilitiesContext()
          : harness.createContext();

        if (!ctx.port.capabilities.inboundMediaDownload) {
          const mediaResult = await ctx.port.readMessageMedia(
            normalizationAndTransportFixtures.readMediaCommand(),
          );
          expect(mediaResult).toEqual({
            kind: 'unsupported',
            reason: 'capability_unavailable',
          });
        }

        if (!ctx.port.capabilities.statusRecovery) {
          const recoveryResult = await ctx.port.recoverStatus(
            normalizationAndTransportFixtures.recoverStatusCommand(),
          );
          expect(recoveryResult).toEqual({
            kind: 'unsupported',
            reason: 'capability_unavailable',
          });
        }
      });
    });

    describe('2. Raw-body webhook authentication boundary (D4)', () => {
      it('rejects missing credentials even when body embeds spoofed apiKey, secret or tenantId', async () => {
        const ctx = harness.createContext();
        const request = ctx.encodeUnsignedWebhook({
          ...webhookAuthenticationFixtures.spoofedBodyAuthFields,
          eventType: 'message',
        });

        const result = await ctx.port.verifyWebhookIngress({
          rawBody: request.rawBody,
          headers: request.headers,
          credential: webhookAuthenticationFixtures.primaryCredential,
          assignment: identityAndAttributionFixtures.activePrimary,
          receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
        });

        expect(result).toEqual({
          kind: 'rejected',
          reason: 'missing_credentials',
        });
      });

      it('rejects blank trusted credentialRef even when signature headers are present', async () => {
        const ctx = harness.createContext();
        const payload = ctx.buildProviderPayload({
          kind: 'inbound_text_without_phone',
        });
        const request = ctx.encodeSignedWebhook(
          payload,
          webhookAuthenticationFixtures.primaryCredential,
        );

        const result = await ctx.port.verifyWebhookIngress({
          rawBody: request.rawBody,
          headers: request.headers,
          credential: webhookAuthenticationFixtures.blankCredential,
          assignment: identityAndAttributionFixtures.activePrimary,
          receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
        });

        expect(result).toEqual({
          kind: 'rejected',
          reason: 'missing_credentials',
        });
      });

      it('rejects invalid signatures regardless of body contents', async () => {
        const ctx = harness.createContext();
        const request = ctx.encodeInvalidSignatureWebhook(
          {
            ...webhookAuthenticationFixtures.spoofedBodyAuthFields,
            eventType: 'message',
          },
          webhookAuthenticationFixtures.primaryCredential,
        );

        const result = await ctx.port.verifyWebhookIngress({
          rawBody: request.rawBody,
          headers: request.headers,
          credential: webhookAuthenticationFixtures.primaryCredential,
          assignment: identityAndAttributionFixtures.activePrimary,
          receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
        });

        expect(result).toEqual({
          kind: 'rejected',
          reason: 'invalid_signature',
        });
      });

      it('rejects payloads exceeding maxBodyBytes before signature verification or JSON parsing', async () => {
        const ctx = harness.createContext();
        const oversizedBody = new Uint8Array(
          webhookAuthenticationFixtures.smallMaxBodyBytes + 16,
        );
        oversizedBody.fill(0x78);

        const result = await ctx.port.verifyWebhookIngress({
          rawBody: oversizedBody,
          headers: {},
          credential: webhookAuthenticationFixtures.blankCredential,
          assignment: identityAndAttributionFixtures.activePrimary,
          receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
          maxBodyBytes: webhookAuthenticationFixtures.smallMaxBodyBytes,
        });

        expect(result).toEqual({
          kind: 'rejected',
          reason: 'payload_too_large',
          maxBodyBytes: webhookAuthenticationFixtures.smallMaxBodyBytes,
          actualBytes: oversizedBody.byteLength,
        });
      });

      it('rejects malformed JSON, non-object JSON and invalid UTF-8 bytes after valid authentication', async () => {
        const ctx = harness.createContext();
        const badPayloads: Uint8Array[] = [
          utf8Encoder.encode(
            webhookAuthenticationFixtures.malformedJsonRawBody,
          ),
          ...webhookAuthenticationFixtures.nonObjectJsonPayloads.map((text) =>
            utf8Encoder.encode(text),
          ),
          webhookAuthenticationFixtures.invalidUtf8Bytes,
        ];

        for (const rawBytes of badPayloads) {
          const request = ctx.encodeRawSignedBytes(
            rawBytes,
            webhookAuthenticationFixtures.primaryCredential,
          );
          const result = await ctx.port.verifyWebhookIngress({
            rawBody: request.rawBody,
            headers: request.headers,
            credential: webhookAuthenticationFixtures.primaryCredential,
            assignment: identityAndAttributionFixtures.activePrimary,
            receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
          });

          expect(result).toEqual({
            kind: 'rejected',
            reason: 'malformed_payload',
          });
        }
      });
    });

    describe('3. Tenant attribution, invalid/ambiguous bindings and missing stable identity', () => {
      it('attributes tenant and connection solely from trusted assignment and ignores body tenant, phone and displayName', async () => {
        const ctx = harness.createContext();
        const ingress = await authenticateScenario(
          ctx,
          { kind: 'inbound_with_spoofed_tenant_and_display_name' },
          identityAndAttributionFixtures.activePrimary,
        );

        const message = expectNormalizedMessage(
          ctx.port.normalizeEvent(ingress),
        );
        expect(message.tenantId).toBe(
          identityAndAttributionFixtures.activePrimary.tenantId,
        );
        expect(message.connectionId).toBe(
          identityAndAttributionFixtures.activePrimary.connectionId,
        );
        expect(message.sender.connectionId).toBe(
          identityAndAttributionFixtures.activePrimary.connectionId,
        );
        expect(message.sender.verifiedPhoneE164).toBeUndefined();
        expect(message.sender.externalSenderId).not.toBe(
          identityAndAttributionFixtures.spoofedDisplayName,
        );
      });

      it('still normalizes inbound events for a paused connection (pause blocks outbound in messaging)', async () => {
        const ctx = harness.createContext();
        const ingress = await authenticateScenario(
          ctx,
          { kind: 'inbound_text_without_phone' },
          identityAndAttributionFixtures.pausedPrimary,
        );

        const message = expectNormalizedMessage(
          ctx.port.normalizeEvent(ingress),
        );
        expect(message.tenantId).toBe(
          identityAndAttributionFixtures.pausedPrimary.tenantId,
        );
        expect(message.connectionId).toBe(
          identityAndAttributionFixtures.pausedPrimary.connectionId,
        );
      });

      it('preserves quotedProviderMessageId, connection observations and qr challenges when applicable', async () => {
        const ctx = harness.createContext();

        const quoted = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'inbound_with_quoted_message',
              quotedProviderMessageId: 'wamid-original-quote',
            }),
          ),
        );
        expect(quoted.quotedProviderMessageId).toBe('wamid-original-quote');

        const observation = expectNormalizedConnection(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'connection_observation',
              state: 'CONNECTED',
              observedAt: FIXTURE_TIMESTAMPS.receivedAt,
            }),
          ),
        );
        expect(observation).toEqual({
          tenantId: identityAndAttributionFixtures.activePrimary.tenantId,
          connectionId:
            identityAndAttributionFixtures.activePrimary.connectionId,
          providerInstanceKey:
            identityAndAttributionFixtures.activePrimary.providerInstanceKey,
          state: 'CONNECTED',
          observedAt: FIXTURE_TIMESTAMPS.receivedAt,
          ...harness.connectedObservationEvidence,
        });

        if (ctx.port.capabilities.sessionLifecycle === 'qr_managed') {
          const qrDeliveryMode = harness.qrDeliveryMode ?? 'webhook_push';

          if (qrDeliveryMode === 'pull_only') {
            // Pull-only QR providers (e.g. WAHA/GOWS `session.status: SCAN_QR_CODE`)
            // never fabricate a `qr` webhook event; they normalize the status
            // webhook to `connection: DISCONNECTED` and serve QR content via `readQr()`.
            const qrStatusObservation = expectNormalizedConnection(
              ctx.port.normalizeEvent(
                await authenticateScenario(ctx, {
                  kind: 'qr_challenge',
                  qrData: 'synthetic-qr-data-v1',
                  observedAt: FIXTURE_TIMESTAMPS.receivedAt,
                  expiresAt: FIXTURE_TIMESTAMPS.qrExpiresAt,
                }),
              ),
            );
            expect(qrStatusObservation).toEqual({
              tenantId: identityAndAttributionFixtures.activePrimary.tenantId,
              connectionId:
                identityAndAttributionFixtures.activePrimary.connectionId,
              providerInstanceKey:
                identityAndAttributionFixtures.activePrimary
                  .providerInstanceKey,
              state: 'DISCONNECTED',
              observedAt: FIXTURE_TIMESTAMPS.receivedAt,
              ...harness.qrPendingObservationEvidence,
            });

            expect(ctx.sessionLifecycle).toBeDefined();
            const pulledQr = await ctx.sessionLifecycle?.readQr({
              tenantId: identityAndAttributionFixtures.activePrimary.tenantId,
              connectionId:
                identityAndAttributionFixtures.activePrimary.connectionId,
              providerInstanceKey:
                identityAndAttributionFixtures.activePrimary
                  .providerInstanceKey,
            });
            expect(pulledQr?.kind).toBe('challenge');
            if (pulledQr?.kind === 'challenge') {
              expect(pulledQr.challenge).toMatchObject({
                tenantId: identityAndAttributionFixtures.activePrimary.tenantId,
                connectionId:
                  identityAndAttributionFixtures.activePrimary.connectionId,
                providerInstanceKey:
                  identityAndAttributionFixtures.activePrimary
                    .providerInstanceKey,
              });
              expect(pulledQr.challenge.qrData.trim().length).toBeGreaterThan(
                0,
              );
            }
          } else {
            const challenge = expectNormalizedQr(
              ctx.port.normalizeEvent(
                await authenticateScenario(ctx, {
                  kind: 'qr_challenge',
                  qrData: 'synthetic-qr-data-v1',
                  observedAt: FIXTURE_TIMESTAMPS.receivedAt,
                  expiresAt: FIXTURE_TIMESTAMPS.qrExpiresAt,
                }),
              ),
            );
            expect(challenge).toEqual({
              tenantId: identityAndAttributionFixtures.activePrimary.tenantId,
              connectionId:
                identityAndAttributionFixtures.activePrimary.connectionId,
              providerInstanceKey:
                identityAndAttributionFixtures.activePrimary
                  .providerInstanceKey,
              qrData: 'synthetic-qr-data-v1',
              observedAt: FIXTURE_TIMESTAMPS.receivedAt,
              expiresAt: FIXTURE_TIMESTAMPS.qrExpiresAt,
            });
          }
        }
      });

      it('ignores retired, stale_binding, mismatched-instance and ambiguous assignments without producing a command', async () => {
        const ctx = harness.createContext();

        const retired = ctx.port.normalizeEvent(
          await authenticateScenario(
            ctx,
            { kind: 'inbound_text_without_phone' },
            identityAndAttributionFixtures.retired,
          ),
        );
        const stale = ctx.port.normalizeEvent(
          await authenticateScenario(
            ctx,
            { kind: 'inbound_text_without_phone' },
            identityAndAttributionFixtures.staleBinding,
          ),
        );
        const mismatchedInstance = ctx.port.normalizeEvent(
          await authenticateScenario(
            ctx,
            { kind: 'inbound_with_mismatched_instance_key' },
            identityAndAttributionFixtures.activePrimary,
          ),
        );
        const ambiguous = ctx.port.normalizeEvent(
          await authenticateScenario(
            ctx,
            { kind: 'inbound_text_without_phone' },
            identityAndAttributionFixtures.ambiguous,
          ),
        );

        expect(retired).toMatchObject({
          kind: 'ignored',
          reason: 'retired_connection',
        });
        expect(stale).toMatchObject({
          kind: 'ignored',
          reason: 'stale_binding',
        });
        expect(mismatchedInstance).toMatchObject({
          kind: 'ignored',
          reason: 'stale_binding',
        });
        expect(ambiguous).toMatchObject({
          kind: 'ignored',
          reason: 'ambiguous_assignment',
        });
      });

      it('ignores events without stable message/sender/delivery identity and unsupported provider events', async () => {
        const ctx = harness.createContext();

        const missingMsgId = ctx.port.normalizeEvent(
          await authenticateScenario(ctx, {
            kind: 'inbound_missing_provider_message_id',
          }),
        );
        const missingSender = ctx.port.normalizeEvent(
          await authenticateScenario(ctx, {
            kind: 'inbound_missing_sender_id',
          }),
        );
        const missingDeliveryId = ctx.port.normalizeEvent(
          await authenticateScenario(ctx, {
            kind: 'delivery_missing_message_id',
          }),
        );
        const unsupported = ctx.port.normalizeEvent(
          await authenticateScenario(ctx, {
            kind: 'unsupported_provider_event',
          }),
        );

        expect(missingMsgId).toMatchObject({
          kind: 'ignored',
          reason: 'missing_stable_identity',
        });
        expect(missingSender).toMatchObject({
          kind: 'ignored',
          reason: 'missing_stable_identity',
        });
        expect(missingDeliveryId).toMatchObject({
          kind: 'ignored',
          reason: 'missing_stable_identity',
        });
        expect(unsupported).toMatchObject({
          kind: 'ignored',
          reason: 'unsupported_event',
        });
      });
    });

    describe('4. External sender identity with explicit scope and optional verified phone (T-2)', () => {
      it('accepts inbound messages both with verified E.164 phone and without phone', async () => {
        const ctx = harness.createContext();

        const withPhone = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'inbound_text_with_verified_phone',
            }),
          ),
        );
        const withoutPhone = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'inbound_text_without_phone',
            }),
          ),
        );

        expect(withPhone.sender).toEqual({
          provider: ctx.port.capabilities.provider,
          providerInstanceKey:
            identityAndAttributionFixtures.activePrimary.providerInstanceKey,
          connectionId:
            identityAndAttributionFixtures.activePrimary.connectionId,
          externalSenderId:
            identityAndAttributionFixtures.senders.withVerifiedPhone
              .externalSenderId,
          verifiedPhoneE164:
            identityAndAttributionFixtures.senders.withVerifiedPhone
              .verifiedPhoneE164,
        });

        expect(withoutPhone.sender.externalSenderId).toBe(
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        );
        expect(withoutPhone.sender.verifiedPhoneE164).toBeUndefined();
      });

      it('preserves explicit connection and tenant scope even when externalSenderId matches across connections', async () => {
        const ctx = harness.createContext();

        const first = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(
              ctx,
              {
                kind: 'inbound_for_shared_sender_id',
                providerMessageId: 'wamid-scope-1',
              },
              identityAndAttributionFixtures.activePrimary,
            ),
          ),
        );
        const second = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(
              ctx,
              {
                kind: 'inbound_for_shared_sender_id',
                providerMessageId: 'wamid-scope-2',
              },
              identityAndAttributionFixtures.activeOtherTenant,
            ),
          ),
        );

        expect(first.sender.externalSenderId).toBe(
          second.sender.externalSenderId,
        );
        expect(first.tenantId).not.toBe(second.tenantId);
        expect(first.sender.connectionId).not.toBe(second.sender.connectionId);
        expect(first.sender.providerInstanceKey).not.toBe(
          second.sender.providerInstanceKey,
        );
      });
    });

    describe('5. Differentiated timestamps (providerSentAt vs receivedAt)', () => {
      it('preserves valid providerSentAt separately from trusted receivedAt and omits invalid providerSentAt', async () => {
        const ctx = harness.createContext();

        const valid = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'inbound_with_provider_sent_at',
              providerSentAt: FIXTURE_TIMESTAMPS.providerSentAt,
            }),
          ),
        );
        expect(valid.providerSentAt).toBe(FIXTURE_TIMESTAMPS.providerSentAt);
        expect(valid.receivedAt).toBe(FIXTURE_TIMESTAMPS.receivedAt);

        for (const providerSentAt of [
          'not-a-valid-timestamp',
          '2026-02-30T14:00:00.000Z',
        ]) {
          const invalid = expectNormalizedMessage(
            ctx.port.normalizeEvent(
              await authenticateScenario(ctx, {
                kind: 'inbound_with_invalid_provider_sent_at',
                providerSentAt,
              }),
            ),
          );

          expect(invalid.providerSentAt).toBeUndefined();
          expect(invalid.receivedAt).toBe(FIXTURE_TIMESTAMPS.receivedAt);
        }
      });
    });

    describe('6. Duplicates, replay, out-of-order and contradictory delivery updates', () => {
      it('normalizes duplicate inbound replays purely and deterministically without hidden adapter deduplication', async () => {
        const ctx = harness.createContext();

        const first = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(
              ctx,
              { kind: 'inbound_text_without_phone' },
              identityAndAttributionFixtures.activePrimary,
              FIXTURE_TIMESTAMPS.receivedAt,
            ),
          ),
        );
        const replay = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(
              ctx,
              { kind: 'inbound_text_without_phone' },
              identityAndAttributionFixtures.activePrimary,
              FIXTURE_TIMESTAMPS.replayReceivedAt,
            ),
          ),
        );

        expect(first.providerMessageId).toBe(replay.providerMessageId);
        expect(first.receivedAt).toBe(FIXTURE_TIMESTAMPS.receivedAt);
        expect(replay.receivedAt).toBe(FIXTURE_TIMESTAMPS.replayReceivedAt);
      });

      it('passes through out-of-order and contradictory delivery updates without reordering or dropping them', async () => {
        const ctx = harness.createContext();

        const readFirst = expectNormalizedDelivery(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'delivery_update',
              providerMessageId: 'wamid-out-1',
              state: 'READ',
              occurredAt: FIXTURE_TIMESTAMPS.readOccurredAt,
            }),
          ),
        );
        const deliveredLater = expectNormalizedDelivery(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'delivery_update',
              providerMessageId: 'wamid-out-1',
              state: 'DELIVERED',
              occurredAt: FIXTURE_TIMESTAMPS.deliveryOccurredAt,
            }),
          ),
        );
        const supportsDefinitiveFailure =
          harness.supportsDefinitiveDeliveryFailure ?? true;

        if (supportsDefinitiveFailure) {
          const contradictoryFailed = expectNormalizedDelivery(
            ctx.port.normalizeEvent(
              await authenticateScenario(ctx, {
                kind: 'delivery_update',
                providerMessageId: 'wamid-out-1',
                state: 'FAILED',
                occurredAt: FIXTURE_TIMESTAMPS.failedOccurredAt,
                failureEvidence: 'uncertain',
                failureCode: 'late_ack_error',
              }),
            ),
          );

          expect(readFirst.state).toBe('READ');
          expect(deliveredLater.state).toBe('DELIVERED');
          expect(contradictoryFailed).toMatchObject({
            state: 'FAILED',
            failureEvidence: 'uncertain',
            failureCode: 'late_ack_error',
          });
        } else {
          const contradictoryFailed = expectNormalizedDelivery(
            ctx.port.normalizeEvent(
              await authenticateScenario(ctx, {
                kind: 'delivery_update',
                providerMessageId: 'wamid-out-1',
                state: 'FAILED',
                occurredAt: FIXTURE_TIMESTAMPS.failedOccurredAt,
                failureEvidence: 'uncertain',
              }),
            ),
          );

          expect(readFirst.state).toBe('READ');
          expect(deliveredLater.state).toBe('DELIVERED');
          expect(contradictoryFailed).toMatchObject({
            state: 'FAILED',
            failureEvidence: 'uncertain',
          });
        }
      });
    });

    describe('7. Direction vs authorship, self-echoes and ambiguous outbound events (D2)', () => {
      it('distinguishes inbound customer, API self-echo, native human, ambiguous and unresolved outbound', async () => {
        const ctx = harness.createContext();

        const customer = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'inbound_text_without_phone',
            }),
          ),
        );
        const apiEcho = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, { kind: 'outbound_api_echo' }),
          ),
        );
        const nativeHuman = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'outbound_confirmed_native_human',
            }),
          ),
        );
        const ambiguous = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, { kind: 'outbound_ambiguous' }),
          ),
        );
        const unresolved = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'outbound_insufficient_signal',
            }),
          ),
        );

        expect(customer).toMatchObject({
          direction: 'INBOUND',
          author: 'CUSTOMER',
          technicalOrigin: 'customer_inbound',
          authorshipEvidence: 'customer_inbound_signal',
        });

        // Self-echo is NEVER classified as HUMAN and NEVER assumed to be AI.
        expect(apiEcho).toMatchObject({
          direction: 'OUTBOUND',
          author: 'UNRESOLVED',
          technicalOrigin: 'api_echo',
          authorshipEvidence: 'provider_confirmed_self_echo',
        });

        if (ctx.port.capabilities.nativeHumanDetection === 'unsupported') {
          expect(nativeHuman.author).not.toBe('HUMAN');
        } else {
          expect(nativeHuman).toMatchObject({
            direction: 'OUTBOUND',
            author: 'HUMAN',
            technicalOrigin: 'native_client',
            authorshipEvidence: 'provider_confirmed_native_human',
          });
        }

        expect(ambiguous).toMatchObject({
          direction: 'OUTBOUND',
          author: 'AMBIGUOUS',
          technicalOrigin: 'unknown',
          authorshipEvidence: 'provider_ambiguous_outbound',
        });

        expect(unresolved).toMatchObject({
          direction: 'OUTBOUND',
          author: 'UNRESOLVED',
          technicalOrigin: 'unknown',
          authorshipEvidence: 'insufficient_provider_signal',
        });
      });
    });

    describe('7b. Contradictory inbound and self-echo signals', () => {
      it('never turns a contradictory event into a customer command', async () => {
        const ctx = harness.createContext();

        const message = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'inbound_contradicting_self_echo',
            }),
          ),
        );

        expect(['UNRESOLVED', 'AMBIGUOUS']).toContain(message.author);
        expect(message.authorshipEvidence).not.toBe('customer_inbound_signal');
        expect(message.technicalOrigin).not.toBe('customer_inbound');
      });
    });

    describe('8. Send correlation and accepted/rejected/unknown without implicit resend (D3)', () => {
      it('preserves correlationRef and originating connection across accepted, rejected and unknown with exactly one attempt each', async () => {
        const ctx = harness.createContext();
        const acceptedCmd = normalizationAndTransportFixtures.sendTextCommand({
          attemptId: 'att-acc',
          correlationRef: 'corr-acc',
        });
        const rejectedCmd = normalizationAndTransportFixtures.sendTextCommand({
          attemptId: 'att-rej',
          correlationRef: 'corr-rej',
        });
        const unknownCmd = normalizationAndTransportFixtures.sendTextCommand({
          attemptId: 'att-unk',
          correlationRef: 'corr-unk',
        });

        ctx.scriptSendOutcome({
          kind: 'accepted',
          providerMessageId: 'wamid-acc-1',
          correlationRef: 'corr-acc',
          acceptedAt: FIXTURE_TIMESTAMPS.acceptedAt,
        });
        ctx.scriptSendOutcome({
          kind: 'rejected',
          correlationRef: 'corr-rej',
          rejection: { code: 'invalid_recipient' },
        });
        ctx.scriptSendOutcome({
          kind: 'unknown',
          correlationRef: 'corr-unk',
          failure: { code: 'timeout' },
        });

        const accepted = await ctx.port.sendText(acceptedCmd);
        const rejected = await ctx.port.sendText(rejectedCmd);
        const unknown = await ctx.port.sendText(unknownCmd);

        expect(accepted).toEqual({
          kind: 'accepted',
          providerMessageId: 'wamid-acc-1',
          correlationRef: 'corr-acc',
          acceptedAt: FIXTURE_TIMESTAMPS.acceptedAt,
        });
        expect(rejected).toEqual({
          kind: 'rejected',
          correlationRef: 'corr-rej',
          rejection: { code: 'invalid_recipient' },
        });
        expect(unknown).toMatchObject({
          kind: 'unknown',
          correlationRef: 'corr-unk',
          failure: expect.objectContaining({ code: 'timeout' }),
        });

        // No implicit resend on unknown/timeout and no connection reroute.
        const recorded = ctx.getRecordedSends();
        expect(recorded).toHaveLength(3);
        expect(recorded.map((cmd) => cmd.correlationRef)).toEqual([
          'corr-acc',
          'corr-rej',
          'corr-unk',
        ]);
        for (const cmd of recorded) {
          expect(cmd.connectionId).toBe(
            identityAndAttributionFixtures.activePrimary.connectionId,
          );
          expect(cmd.providerInstanceKey).toBe(
            identityAndAttributionFixtures.activePrimary.providerInstanceKey,
          );
        }
      });
    });

    describe('9. Status recovery and explicit failure evidence (D3)', () => {
      it('distinguishes definitive vs uncertain FAILED (defaulting conservatively to uncertain) and never resends during recoverStatus', async () => {
        const ctx = harness.createContext();
        const primary = identityAndAttributionFixtures.activePrimary;

        const supportsDefinitiveFailure =
          harness.supportsDefinitiveDeliveryFailure ?? true;

        if (supportsDefinitiveFailure) {
          const definitiveWebhook = expectNormalizedDelivery(
            ctx.port.normalizeEvent(
              await authenticateScenario(ctx, {
                kind: 'delivery_update',
                providerMessageId: 'wamid-fail-def',
                state: 'FAILED',
                occurredAt: FIXTURE_TIMESTAMPS.failedOccurredAt,
                failureEvidence: 'definitive',
                failureCode: 'recipient_blocked',
              }),
            ),
          );
          expect(definitiveWebhook).toMatchObject({
            state: 'FAILED',
            failureEvidence: 'definitive',
            failureCode: 'recipient_blocked',
          });
        } else {
          // Providers without verifiable terminal failure codes (e.g. WAHA `ack: -1`)
          // must never promote insufficient failure signals to `'definitive'`.
          const providerErrorWebhook = expectNormalizedDelivery(
            ctx.port.normalizeEvent(
              await authenticateScenario(ctx, {
                kind: 'delivery_update',
                providerMessageId: 'wamid-fail-def',
                state: 'FAILED',
                occurredAt: FIXTURE_TIMESTAMPS.failedOccurredAt,
                failureEvidence: 'uncertain',
              }),
            ),
          );
          expect(providerErrorWebhook).toMatchObject({
            state: 'FAILED',
            failureEvidence: 'uncertain',
          });
          expect(providerErrorWebhook.failureEvidence).not.toBe('definitive');
        }

        const conservativeUncertainWebhook = expectNormalizedDelivery(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'delivery_update',
              providerMessageId: 'wamid-fail-no-proof',
              state: 'FAILED',
              occurredAt: FIXTURE_TIMESTAMPS.failedOccurredAt,
            }),
          ),
        );
        expect(conservativeUncertainWebhook).toMatchObject({
          state: 'FAILED',
          failureEvidence: 'uncertain',
        });

        if (!ctx.port.capabilities.statusRecovery) {
          expect(
            await ctx.port.recoverStatus(
              normalizationAndTransportFixtures.recoverStatusCommand({
                correlationRef: 'corr-no-recovery',
                providerMessageId: undefined,
              }),
            ),
          ).toEqual({ kind: 'unsupported', reason: 'capability_unavailable' });
          expect(ctx.getRecordedSends()).toHaveLength(0);
          return;
        }

        const baseScope = {
          tenantId: primary.tenantId,
          connectionId: primary.connectionId,
          providerInstanceKey: primary.providerInstanceKey,
        };
        if (supportsDefinitiveFailure) {
          ctx.scriptStatusRecovery(
            {
              ...baseScope,
              correlationRef: 'corr-def',
              providerMessageId: 'wamid-rec-def',
            },
            {
              kind: 'known',
              state: 'FAILED',
              failureEvidence: 'definitive',
              failureCode: 'invalid_destination',
              providerMessageId: 'wamid-rec-def',
              observedAt: FIXTURE_TIMESTAMPS.failedOccurredAt,
            },
          );
        }
        ctx.scriptStatusRecovery(
          {
            ...baseScope,
            correlationRef: 'corr-unc',
            providerMessageId: 'wamid-rec-unc',
          },
          {
            kind: 'known',
            state: 'FAILED',
            failureEvidence: 'uncertain',
            providerMessageId: 'wamid-rec-unc',
            observedAt: FIXTURE_TIMESTAMPS.failedOccurredAt,
          },
        );
        ctx.scriptStatusRecovery(
          {
            ...baseScope,
            correlationRef: 'corr-deliv',
            providerMessageId: 'wamid-rec-deliv',
          },
          {
            kind: 'known',
            state: 'DELIVERED',
            providerMessageId: 'wamid-rec-deliv',
            observedAt: FIXTURE_TIMESTAMPS.deliveryOccurredAt,
          },
        );
        ctx.scriptStatusRecovery(
          {
            ...baseScope,
            correlationRef: 'corr-unres-no-id',
          },
          {
            kind: 'unresolved',
            reason: 'pending',
          },
        );

        if (supportsDefinitiveFailure) {
          expect(
            await ctx.port.recoverStatus(
              normalizationAndTransportFixtures.recoverStatusCommand({
                correlationRef: 'corr-def',
                providerMessageId: 'wamid-rec-def',
              }),
            ),
          ).toMatchObject({
            kind: 'known',
            state: 'FAILED',
            failureEvidence: 'definitive',
          });
        }
        expect(
          await ctx.port.recoverStatus(
            normalizationAndTransportFixtures.recoverStatusCommand({
              correlationRef: 'corr-unc',
              providerMessageId: 'wamid-rec-unc',
            }),
          ),
        ).toMatchObject({
          kind: 'known',
          state: 'FAILED',
          failureEvidence: 'uncertain',
        });
        expect(
          await ctx.port.recoverStatus(
            normalizationAndTransportFixtures.recoverStatusCommand({
              correlationRef: 'corr-deliv',
              providerMessageId: 'wamid-rec-deliv',
            }),
          ),
        ).toMatchObject({
          kind: 'known',
          state: 'DELIVERED',
        });
        // Recovery after an `unknown` send that never received a providerMessageId.
        expect(
          await ctx.port.recoverStatus(
            normalizationAndTransportFixtures.recoverStatusCommand({
              correlationRef: 'corr-unres-no-id',
              providerMessageId: undefined,
            }),
          ),
        ).toEqual({
          kind: 'unresolved',
          reason: 'pending',
        });

        expect(ctx.getRecordedSends()).toHaveLength(0);
      });
    });

    describe('10. Required flow media (image/pdf), isolation and unsupported content', () => {
      it('normalizes image and pdf references, flags unsupported content, isolates media by connection/tenant and honors capability', async () => {
        const ctx = harness.createContext();
        const primary = identityAndAttributionFixtures.activePrimary;

        const imageMsg = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, { kind: 'inbound_image_media' }),
          ),
        );
        const pdfMsg = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, { kind: 'inbound_pdf_media' }),
          ),
        );
        const unsupportedMsg = expectNormalizedMessage(
          ctx.port.normalizeEvent(
            await authenticateScenario(ctx, {
              kind: 'inbound_unsupported_content',
            }),
          ),
        );

        expect(imageMsg.content).toMatchObject({
          kind: 'image',
          mediaRef: 'media-receipt-jpg-1',
          declaredMimeType: 'image/jpeg',
        });
        expect(pdfMsg.content).toMatchObject({
          kind: 'pdf',
          mediaRef: 'media-receipt-pdf-1',
          declaredMimeType: 'application/pdf',
        });
        expect(unsupportedMsg.content).toMatchObject({
          kind: 'unsupported',
        });

        if (!ctx.port.capabilities.inboundMediaDownload) {
          expect(
            await ctx.port.readMessageMedia(
              normalizationAndTransportFixtures.readMediaCommand({
                mediaRef: 'media-receipt-jpg-1',
              }),
            ),
          ).toEqual({ kind: 'unsupported', reason: 'capability_unavailable' });
          return;
        }

        const primaryScope = {
          tenantId: primary.tenantId,
          connectionId: primary.connectionId,
          providerInstanceKey: primary.providerInstanceKey,
        };
        ctx.seedMediaAsset(
          { ...primaryScope, mediaRef: 'media-receipt-jpg-1' },
          {
            declaredMimeType: 'image/jpeg',
            bytes: normalizationAndTransportFixtures.sampleImageBytes,
          },
        );
        ctx.seedMediaAsset(
          { ...primaryScope, mediaRef: 'media-receipt-pdf-1' },
          {
            declaredMimeType: 'application/pdf',
            bytes: normalizationAndTransportFixtures.samplePdfBytes,
          },
        );
        ctx.scriptMediaFailure(
          { ...primaryScope, mediaRef: 'media-unavailable' },
          { code: 'unavailable', retryAfterMs: 1000 },
        );

        const imageBytes = await ctx.port.readMessageMedia(
          normalizationAndTransportFixtures.readMediaCommand({
            mediaRef: 'media-receipt-jpg-1',
          }),
        );
        const pdfBytes = await ctx.port.readMessageMedia(
          normalizationAndTransportFixtures.readMediaCommand({
            mediaRef: 'media-receipt-pdf-1',
          }),
        );
        const tooLarge = await ctx.port.readMessageMedia(
          normalizationAndTransportFixtures.readMediaCommand({
            mediaRef: 'media-receipt-pdf-1',
            maxBytes: 2,
          }),
        );
        const failed = await ctx.port.readMessageMedia(
          normalizationAndTransportFixtures.readMediaCommand({
            mediaRef: 'media-unavailable',
          }),
        );
        const crossTenant = await ctx.port.readMessageMedia(
          normalizationAndTransportFixtures.readMediaCommand({
            tenantId: identityAndAttributionFixtures.activeOtherTenant.tenantId,
            connectionId:
              identityAndAttributionFixtures.activeOtherTenant.connectionId,
            providerInstanceKey:
              identityAndAttributionFixtures.activeOtherTenant
                .providerInstanceKey,
            mediaRef: 'media-receipt-jpg-1',
          }),
        );
        const crossConnectionSameTenant = await ctx.port.readMessageMedia(
          normalizationAndTransportFixtures.readMediaCommand({
            tenantId:
              identityAndAttributionFixtures.activeSecondarySameTenant.tenantId,
            connectionId:
              identityAndAttributionFixtures.activeSecondarySameTenant
                .connectionId,
            providerInstanceKey:
              identityAndAttributionFixtures.activeSecondarySameTenant
                .providerInstanceKey,
            mediaRef: 'media-receipt-jpg-1',
          }),
        );

        expect(imageBytes).toEqual({
          kind: 'bytes',
          declaredMimeType: 'image/jpeg',
          bytes: normalizationAndTransportFixtures.sampleImageBytes,
        });
        expect(pdfBytes).toEqual({
          kind: 'bytes',
          declaredMimeType: 'application/pdf',
          bytes: normalizationAndTransportFixtures.samplePdfBytes,
        });
        expect(tooLarge).toMatchObject({
          kind: 'failed',
          failure: expect.objectContaining({ code: 'payload_too_large' }),
        });
        expect(failed).toMatchObject({
          kind: 'failed',
          failure: expect.objectContaining({
            code: 'unavailable',
            retryAfterMs: 1000,
          }),
        });
        expect(crossTenant).toMatchObject({
          kind: 'failed',
          failure: expect.objectContaining({ code: 'not_found' }),
        });
        expect(crossConnectionSameTenant).toMatchObject({
          kind: 'failed',
          failure: expect.objectContaining({ code: 'not_found' }),
        });
      });
    });
  });
}
