// Runs the reusable MSG-02 `MessagingTransportPort` conformance suite against
// the concrete WAHA/GOWS adapters (`WahaMessagingTransportAdapter` and
// `WahaSessionLifecycleAdapter`) using documented WAHA payloads and real
// HMAC-SHA512 signatures (MSG-03 #112, I4, Option C-A).
//
// Important boundary:
// - Uses `qrDeliveryMode: 'pull_only'` because WAHA emits `session.status:
//   SCAN_QR_CODE` without `qrData` and exposes QR payloads via `readQr()`.
// - Uses `supportsDefinitiveDeliveryFailure: false` because WAHA `ack: -1`
//   (`ERROR`) provides no terminal proof and must stay `failureEvidence: 'uncertain'`.
// - Offline conformance verifies contract compliance with documented payloads
//   and real HMAC only; live `INT-Q-05` qualification remains mandatory in I6.

import { describe, expect, it } from 'vitest';
import {
  WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER,
  WAHA_WEBHOOK_HMAC_HEADER,
  computeWahaWebhookHmacSha512,
} from '../../src/modules/messaging/adapters/in/webhook/waha-webhook-verifier.js';
import {
  InMemoryWebhookSecretResolver,
  validateWahaAdapterConfig,
} from '../../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WahaHttpClient } from '../../src/modules/messaging/adapters/out/waha/waha-http.client.js';
import { WahaMessagingTransportAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-messaging-transport.adapter.js';
import { WAHA_PROVIDER_ID } from '../../src/modules/messaging/adapters/out/waha/waha-pinning.js';
import { WahaSessionLifecycleAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-session-lifecycle.adapter.js';
import type {
  IntegrationFailure,
  RecoverStatusResult,
  SendOutcome,
  SendTextCommand,
} from '../../src/modules/messaging/application/ports/index.js';
import {
  runMessagingTransportConformanceSuite,
  type ConformanceMediaScope,
  type ConformanceRecoveryScope,
  type MessagingTransportConformanceContext,
  type MessagingTransportConformanceHarness,
} from './messaging-transport.conformance.js';
import {
  FIXTURE_TIMESTAMPS,
  identityAndAttributionFixtures,
  webhookAuthenticationFixtures,
  type ConformanceProviderEventScenario,
} from './messaging-transport.fixtures.js';

const utf8Encoder = new TextEncoder();
const WAHA_TEST_BASE_URL = 'http://127.0.0.1:3100';
const WAHA_TEST_API_KEY = 'waha-conformance-outbound-api-key';
const WAHA_TEST_WEBHOOK_SECRET = 'waha-conformance-inbound-hmac-secret-v1';
const SELF_WAHA_JID = '5491100000000@c.us';

function toWahaAck(
  state: 'ACCEPTED' | 'DELIVERED' | 'READ' | 'UNKNOWN' | 'FAILED',
): {
  readonly ack: number;
  readonly ackName: string;
} {
  switch (state) {
    case 'ACCEPTED':
      return { ack: 1, ackName: 'SERVER' };
    case 'DELIVERED':
      return { ack: 2, ackName: 'DEVICE' };
    case 'READ':
      return { ack: 3, ackName: 'READ' };
    case 'FAILED':
      return { ack: -1, ackName: 'ERROR' };
    case 'UNKNOWN':
      return { ack: 0, ackName: 'PENDING' };
  }
}

function buildWahaProviderPayload(
  scenario: ConformanceProviderEventScenario,
): Record<string, unknown> {
  const primarySession =
    identityAndAttributionFixtures.activePrimary.providerInstanceKey;

  switch (scenario.kind) {
    case 'inbound_text_with_verified_phone':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_5491112345678@s.whatsapp.net_PHONE1',
          from: identityAndAttributionFixtures.senders.withVerifiedPhone
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          body: 'Hola, quiero consultar horarios.',
          hasMedia: false,
        },
      };
    case 'inbound_text_without_phone':
      return {
        event: 'message.any',
        payload: {
          id: 'false_184729104829104@lid_LID1',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          body: 'Hola desde LID sin teléfono.',
          hasMedia: false,
        },
      };
    case 'inbound_with_quoted_message':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_184729104829104@lid_QUOTE1',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          body: 'Sí, confirmo ese horario.',
          hasMedia: false,
          replyTo: { id: scenario.quotedProviderMessageId },
        },
      };
    case 'inbound_with_spoofed_tenant_and_display_name':
      return {
        ...webhookAuthenticationFixtures.spoofedBodyAuthFields,
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_184729104829104@lid_SPOOF1',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          pushName: identityAndAttributionFixtures.spoofedDisplayName,
          body: 'Intento de suplantar tenant por body.',
          hasMedia: false,
        },
      };
    case 'inbound_with_mismatched_instance_key':
      return {
        event: 'message.any',
        session: 'inst-wrong-other-connection',
        payload: {
          id: 'false_184729104829104@lid_MISMATCH1',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          body: 'Instancia contradictoria.',
          hasMedia: false,
        },
      };
    case 'inbound_missing_provider_message_id':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          body: 'Sin ID estable.',
        },
      };
    case 'inbound_missing_sender_id':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_missing_sender_1',
          fromMe: false,
          body: 'Sin remitente estable.',
        },
      };
    case 'inbound_with_provider_sent_at':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_184729104829104@lid_TS1',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          timestamp: Date.parse(scenario.providerSentAt) / 1000,
          body: 'Comprobante a término.',
          hasMedia: false,
        },
      };
    case 'inbound_with_invalid_provider_sent_at':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_184729104829104@lid_TSBAD',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          timestamp: scenario.providerSentAt,
          body: 'Timestamp inválido del proveedor.',
          hasMedia: false,
        },
      };
    case 'inbound_for_shared_sender_id':
      return {
        event: 'message.any',
        payload: {
          id: scenario.providerMessageId,
          from: identityAndAttributionFixtures.senders
            .sharedExternalIdAcrossConnections.externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          body: 'Mensaje en conexión específica.',
          hasMedia: false,
        },
      };
    case 'outbound_api_echo':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'true_184729104829104@lid_ECHO1',
          from: SELF_WAHA_JID,
          to: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          fromMe: true,
          source: 'api',
          body: 'Eco de envío propio por API.',
          hasMedia: false,
        },
      };
    case 'inbound_contradicting_self_echo':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_184729104829104@lid_CONTRA1',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          source: 'api',
          body: 'Entrada que contradice un eco propio.',
          hasMedia: false,
        },
      };
    case 'outbound_confirmed_native_human':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'true_184729104829104@lid_HUMAN1',
          from: SELF_WAHA_JID,
          to: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          fromMe: true,
          source: 'app',
          body: 'Te atiendo personalmente.',
          hasMedia: false,
        },
      };
    case 'outbound_ambiguous':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'true_184729104829104@lid_AMB1',
          from: SELF_WAHA_JID,
          to: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          fromMe: true,
          source: 'unknown',
          body: 'Origen ambiguo.',
          hasMedia: false,
        },
      };
    case 'outbound_insufficient_signal':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'true_184729104829104@lid_UNR1',
          from: SELF_WAHA_JID,
          to: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          fromMe: true,
          body: 'Saliente sin señal suficiente.',
          hasMedia: false,
        },
      };
    case 'inbound_image_media':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_184729104829104@lid_IMG1',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          hasMedia: true,
          body: 'Comprobante transferencia',
          media: {
            url: `${WAHA_TEST_BASE_URL}/api/files/${primarySession}/media-receipt-jpg-1`,
            mimetype: 'image/jpeg',
            error: null,
          },
        },
      };
    case 'inbound_pdf_media':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_184729104829104@lid_PDF1',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          hasMedia: true,
          body: '',
          media: {
            url: `${WAHA_TEST_BASE_URL}/api/files/${primarySession}/media-receipt-pdf-1`,
            mimetype: 'application/pdf',
            error: null,
          },
        },
      };
    case 'inbound_unsupported_content':
      return {
        event: 'message.any',
        session: primarySession,
        payload: {
          id: 'false_184729104829104@lid_AUDIO1',
          from: identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
          to: SELF_WAHA_JID,
          fromMe: false,
          hasMedia: true,
          media: {
            url: `${WAHA_TEST_BASE_URL}/api/files/${primarySession}/audio-1.ogg`,
            mimetype: 'audio/ogg',
            error: null,
          },
        },
      };
    case 'delivery_update': {
      const ackInfo = toWahaAck(scenario.state);
      return {
        event: 'message.ack',
        session: primarySession,
        timestamp: Date.parse(scenario.occurredAt),
        payload: {
          id: scenario.providerMessageId,
          ack: ackInfo.ack,
          ackName: ackInfo.ackName,
        },
      };
    }
    case 'delivery_missing_message_id':
      return {
        event: 'message.ack',
        session: primarySession,
        payload: {
          ack: 2,
          ackName: 'DEVICE',
        },
      };
    case 'connection_observation':
      return {
        event: 'session.status',
        session: primarySession,
        timestamp: Date.parse(scenario.observedAt),
        payload: {
          status: scenario.state === 'CONNECTED' ? 'WORKING' : 'STOPPED',
        },
      };
    case 'qr_challenge':
      // Real documented WAHA webhook: `session.status: SCAN_QR_CODE` without `qrData`.
      return {
        event: 'session.status',
        session: primarySession,
        timestamp: Date.parse(scenario.observedAt),
        payload: {
          status: 'SCAN_QR_CODE',
        },
      };
    case 'unsupported_provider_event':
      return {
        event: 'presence.update',
        session: primarySession,
        payload: {
          status: 'composing',
        },
      };
  }
}

function createWahaConformanceContext(options: {
  readonly inboundMediaDownload: boolean;
  readonly statusRecovery: boolean;
}): MessagingTransportConformanceContext {
  const sessions = new Map<string, { status: string; qrValue: string }>();
  const queuedSendOutcomes: SendOutcome[] = [];
  const recordedSends: SendTextCommand[] = [];
  const mediaAssets = new Map<
    string,
    { readonly declaredMimeType: string; readonly bytes: Uint8Array }
  >();
  const mediaFailures = new Map<string, IntegrationFailure>();
  const recoveryResults = new Map<string, RecoverStatusResult>();

  const primary = identityAndAttributionFixtures.activePrimary;
  const paused = identityAndAttributionFixtures.pausedPrimary;
  const otherTenant = identityAndAttributionFixtures.activeOtherTenant;
  const secondarySameTenant =
    identityAndAttributionFixtures.activeSecondarySameTenant;
  const retired = identityAndAttributionFixtures.retired;
  const stale = identityAndAttributionFixtures.staleBinding;
  const ambiguous = identityAndAttributionFixtures.ambiguous;

  const secretResolver = new InMemoryWebhookSecretResolver(
    [
      primary,
      paused,
      otherTenant,
      secondarySameTenant,
      retired,
      stale,
      ambiguous,
    ].map((assignment) => ({
      credentialRef:
        webhookAuthenticationFixtures.primaryCredential.credentialRef,
      providerInstanceKey: assignment.providerInstanceKey,
      ...('connectionId' in assignment && assignment.connectionId
        ? { connectionId: assignment.connectionId }
        : {}),
      secret: { activeKey: WAHA_TEST_WEBHOOK_SECRET },
    })),
  );

  const fetchMock: typeof fetch = (input, init) => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const parsedUrl = new URL(urlStr);
    const method = (init?.method ?? 'GET').toUpperCase();
    const pathname = parsedUrl.pathname;

    // 1. Session lifecycle endpoints
    const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && sessionMatch?.[1]) {
      const sessionName = decodeURIComponent(sessionMatch[1]);
      const existing = sessions.get(sessionName);
      if (!existing) {
        return Promise.resolve(
          new Response(JSON.stringify({ message: 'Session not found' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ name: sessionName, status: existing.status }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
      );
    }

    if (method === 'PUT' && sessionMatch?.[1]) {
      const sessionName = decodeURIComponent(sessionMatch[1]);
      const existing = sessions.get(sessionName);
      if (!existing) {
        return Promise.resolve(
          new Response(JSON.stringify({ message: 'Session not found' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ name: sessionName, status: existing.status }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
      );
    }

    if (method === 'POST' && pathname === '/api/sessions') {
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as { name?: string })
          : {};
      const name = body.name ?? 'default';
      sessions.set(name, {
        status: 'SCAN_QR_CODE',
        qrValue: '2@waha-conformance-raw-qr-v1',
      });
      return Promise.resolve(
        new Response(JSON.stringify({ name, status: 'SCAN_QR_CODE' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    const qrMatch = /^\/api\/([^/]+)\/auth\/qr$/.exec(pathname);
    if (method === 'GET' && qrMatch?.[1]) {
      const sessionName = decodeURIComponent(qrMatch[1]);
      const existing = sessions.get(sessionName);
      if (!existing) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ value: existing.qrValue }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    // 2. Send text endpoint
    if (method === 'POST' && pathname === '/api/sendText') {
      const scripted = queuedSendOutcomes.shift();
      if (!scripted) {
        return Promise.resolve(
          new Response(JSON.stringify({ id: 'true_default_1' }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (scripted.kind === 'accepted') {
        return Promise.resolve(
          new Response(JSON.stringify({ id: scripted.providerMessageId }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (scripted.kind === 'rejected') {
        if (scripted.rejection.code === 'invalid_recipient') {
          return Promise.resolve(
            new Response(
              JSON.stringify({ message: 'ChatId not registered on WhatsApp' }),
              { status: 422, headers: { 'content-type': 'application/json' } },
            ),
          );
        }
        if (scripted.rejection.code === 'rate_limited') {
          return Promise.resolve(
            new Response(JSON.stringify({ message: 'Rate limited' }), {
              status: 429,
              headers: {
                'content-type': 'application/json',
                ...(scripted.rejection.retryAfterMs !== undefined
                  ? {
                      'retry-after': String(
                        Math.ceil(scripted.rejection.retryAfterMs / 1000),
                      ),
                    }
                  : {}),
              },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ message: 'Invalid request' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }

      if (scripted.failure.code === 'timeout') {
        return Promise.reject(new DOMException('timed out', 'TimeoutError'));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Server unavailable' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    // 3. Media download endpoint `/api/files/{session}/{filename}`
    const fileMatch = /^\/api\/files\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && fileMatch?.[1] && fileMatch[2]) {
      const sessionName = decodeURIComponent(fileMatch[1]);
      const mediaRef = decodeURIComponent(fileMatch[2]);
      const key = `${sessionName}::${mediaRef}`;
      const failure = mediaFailures.get(key);
      if (failure) {
        const status =
          failure.code === 'unavailable'
            ? 503
            : failure.code === 'rate_limited'
              ? 429
              : 404;
        return Promise.resolve(
          new Response(null, {
            status,
            headers:
              failure.retryAfterMs !== undefined
                ? {
                    'retry-after': String(
                      Math.ceil(failure.retryAfterMs / 1000),
                    ),
                  }
                : {},
          }),
        );
      }
      const asset = mediaAssets.get(key);
      if (!asset) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      return Promise.resolve(
        new Response(Buffer.from(asset.bytes), {
          status: 200,
          headers: { 'content-type': asset.declaredMimeType },
        }),
      );
    }

    // 4. Status recovery endpoint `/api/{session}/chats/{chatId}/messages/{messageId}`
    const recoveryMatch =
      /^\/api\/([^/]+)\/chats\/([^/]+)\/messages\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && recoveryMatch?.[1] && recoveryMatch[3]) {
      const sessionName = decodeURIComponent(recoveryMatch[1]);
      const messageId = decodeURIComponent(recoveryMatch[3]);
      const scripted = recoveryResults.get(`${sessionName}::${messageId}`);
      if (!scripted || scripted.kind === 'unresolved') {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      if (scripted.kind === 'known') {
        const ackInfo = toWahaAck(scripted.state);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: scripted.providerMessageId ?? messageId,
              ack: ackInfo.ack,
              ackName: ackInfo.ackName,
              timestamp: Date.parse(scripted.observedAt) / 1000,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 503 }));
    }

    return Promise.resolve(new Response(null, { status: 404 }));
  };

  const config = validateWahaAdapterConfig({
    baseUrl: WAHA_TEST_BASE_URL,
    apiKey: WAHA_TEST_API_KEY,
    inboundMediaDownload: options.inboundMediaDownload,
    statusRecovery: options.statusRecovery,
    webhookCallbackUrl: 'http://host.docker.internal:3199/webhooks/waha',
  });
  const httpClient = new WahaHttpClient({ config, fetchImpl: fetchMock });
  const rawTransport = new WahaMessagingTransportAdapter({
    config,
    httpClient,
    secretResolver,
    now: () => FIXTURE_TIMESTAMPS.acceptedAt,
  });
  const sessionLifecycle = new WahaSessionLifecycleAdapter({
    config,
    httpClient,
    secretResolver,
    now: () => FIXTURE_TIMESTAMPS.receivedAt,
  });

  // Pre-seed primary session in SCAN_QR_CODE when pull_only QR test runs without prior ensureInstance.
  const ensureSessionReadyForPullQr = (): void => {
    if (!sessions.has(primary.providerInstanceKey)) {
      sessions.set(primary.providerInstanceKey, {
        status: 'SCAN_QR_CODE',
        qrValue: '2@waha-conformance-raw-qr-v1',
      });
    }
  };

  // Thin wrapper only to observe `sendText` invocations for conformance assertion 8/9.
  const observedTransport: typeof rawTransport = Object.create(
    rawTransport,
  ) as typeof rawTransport;
  observedTransport.sendText = async (command: SendTextCommand) => {
    recordedSends.push(command);
    return rawTransport.sendText(command);
  };

  const observedLifecycle: typeof sessionLifecycle = Object.create(
    sessionLifecycle,
  ) as typeof sessionLifecycle;
  observedLifecycle.readQr = async (command) => {
    ensureSessionReadyForPullQr();
    return sessionLifecycle.readQr(command);
  };

  return {
    port: observedTransport,
    sessionLifecycle: observedLifecycle,
    encodeSignedWebhook(payload) {
      const rawBody = utf8Encoder.encode(JSON.stringify(payload));
      return {
        rawBody,
        headers: {
          [WAHA_WEBHOOK_HMAC_HEADER]: computeWahaWebhookHmacSha512(
            rawBody,
            WAHA_TEST_WEBHOOK_SECRET,
          ),
          [WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER]: 'sha512',
        },
      };
    },
    encodeUnsignedWebhook(payload) {
      return {
        rawBody: utf8Encoder.encode(JSON.stringify(payload)),
        headers: {},
      };
    },
    encodeInvalidSignatureWebhook(payload) {
      const rawBody = utf8Encoder.encode(JSON.stringify(payload));
      return {
        rawBody,
        headers: {
          [WAHA_WEBHOOK_HMAC_HEADER]: computeWahaWebhookHmacSha512(
            rawBody,
            'wrong-hmac-secret',
          ),
          [WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER]: 'sha512',
        },
      };
    },
    encodeRawSignedBytes(rawBytes) {
      return {
        rawBody: rawBytes,
        headers: {
          [WAHA_WEBHOOK_HMAC_HEADER]: computeWahaWebhookHmacSha512(
            rawBytes,
            WAHA_TEST_WEBHOOK_SECRET,
          ),
          [WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER]: 'sha512',
        },
      };
    },
    buildProviderPayload: buildWahaProviderPayload,
    scriptSendOutcome(outcome) {
      queuedSendOutcomes.push(outcome);
    },
    seedMediaAsset(scope: ConformanceMediaScope, asset) {
      mediaAssets.set(`${scope.providerInstanceKey}::${scope.mediaRef}`, asset);
    },
    scriptMediaFailure(scope: ConformanceMediaScope, failure) {
      mediaFailures.set(
        `${scope.providerInstanceKey}::${scope.mediaRef}`,
        failure,
      );
    },
    scriptStatusRecovery(scope: ConformanceRecoveryScope, result) {
      if (scope.providerMessageId) {
        recoveryResults.set(
          `${scope.providerInstanceKey}::${scope.providerMessageId}`,
          result,
        );
      }
    },
    getRecordedSends() {
      return recordedSends;
    },
  };
}

const wahaGowsConformanceHarness: MessagingTransportConformanceHarness = {
  suiteName: 'WahaMessagingTransportAdapter (WAHA 2026.11.1 / GOWS)',
  qrDeliveryMode: 'pull_only',
  connectedObservationEvidence: { pairing: 'linked' },
  qrPendingObservationEvidence: { pairing: 'unlinked' },
  supportsDefinitiveDeliveryFailure: false,
  createContext() {
    return createWahaConformanceContext({
      inboundMediaDownload: true,
      statusRecovery: true,
    });
  },
  createDegradedCapabilitiesContext() {
    return createWahaConformanceContext({
      inboundMediaDownload: false,
      statusRecovery: false,
    });
  },
};

runMessagingTransportConformanceSuite(wahaGowsConformanceHarness);

describe('WahaMessagingTransportAdapter capability gates (MSG-03 D5-A)', () => {
  it('declares cryptographic_signature and qualified nativeHumanDetection after approved live Q4', () => {
    const ctx = wahaGowsConformanceHarness.createContext();
    expect(ctx.port.capabilities).toEqual({
      provider: WAHA_PROVIDER_ID,
      sessionLifecycle: 'qr_managed',
      inboundMediaDownload: true,
      statusRecovery: true,
      nativeHumanDetection: 'qualified',
      webhookAuthenticationKind: 'cryptographic_signature',
      supportedMediaMimeTypes: [
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/pdf',
      ],
    });
  });
});
