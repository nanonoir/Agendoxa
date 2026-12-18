// Executes the reusable conformance suite against `FakeMessagingTransportDouble`
// in both `qr_managed` and `provider_managed` capability profiles, and verifies
// architectural import/export/build boundaries for MSG-02 (#111).

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DOUBLE_WEBHOOK_SIGNATURE_HEADER,
  FakeMessagingSessionLifecycleDouble,
  FakeMessagingTransportDouble,
  buildSimulatedWebhookSignature,
  type FakeMessagingTransportOptions,
} from '../doubles/messaging-transport.double.js';
import {
  runMessagingTransportConformanceSuite,
  type MessagingTransportConformanceContext,
  type MessagingTransportConformanceHarness,
} from './messaging-transport.conformance.js';
import {
  identityAndAttributionFixtures,
  webhookAuthenticationFixtures,
  type ConformanceProviderEventScenario,
} from './messaging-transport.fixtures.js';

const utf8Encoder = new TextEncoder();

function buildDoublePayload(
  scenario: ConformanceProviderEventScenario,
): Record<string, unknown> {
  switch (scenario.kind) {
    case 'inbound_text_with_verified_phone':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-phone-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withVerifiedPhone
            .externalSenderId,
        verifiedPhoneE164:
          identityAndAttributionFixtures.senders.withVerifiedPhone
            .verifiedPhoneE164,
        direction: 'INBOUND',
        contentType: 'text',
        text: 'Hola, quiero consultar horarios.',
      };
    case 'inbound_text_without_phone':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-lid-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'INBOUND',
        contentType: 'text',
        text: 'Hola desde LID sin teléfono.',
      };
    case 'inbound_with_quoted_message':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-quote-reply-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        quotedProviderMessageId: scenario.quotedProviderMessageId,
        direction: 'INBOUND',
        contentType: 'text',
        text: 'Sí, confirmo ese horario.',
      };
    case 'inbound_with_spoofed_tenant_and_display_name':
      return {
        ...webhookAuthenticationFixtures.spoofedBodyAuthFields,
        eventType: 'message',
        providerMessageId: 'wamid-spoof-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        displayName: identityAndAttributionFixtures.spoofedDisplayName,
        direction: 'INBOUND',
        contentType: 'text',
        text: 'Intento de suplantar tenant por body.',
      };
    case 'inbound_with_mismatched_instance_key':
      return {
        eventType: 'message',
        instanceKey: 'inst-wrong-other-connection',
        providerMessageId: 'wamid-mismatch-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'INBOUND',
        contentType: 'text',
        text: 'Instancia contradictoria.',
      };
    case 'inbound_missing_provider_message_id':
      return {
        eventType: 'message',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'INBOUND',
        contentType: 'text',
        text: 'Sin ID estable.',
      };
    case 'inbound_missing_sender_id':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-no-sender',
        direction: 'INBOUND',
        contentType: 'text',
        text: 'Sin remitente estable.',
      };
    case 'inbound_with_provider_sent_at':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-ts-valid',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'INBOUND',
        providerSentAt: scenario.providerSentAt,
        contentType: 'text',
        text: 'Comprobante a término.',
      };
    case 'inbound_with_invalid_provider_sent_at':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-ts-invalid',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'INBOUND',
        providerSentAt: scenario.providerSentAt,
        contentType: 'text',
        text: 'Timestamp inválido del proveedor.',
      };
    case 'inbound_for_shared_sender_id':
      return {
        eventType: 'message',
        providerMessageId: scenario.providerMessageId,
        externalSenderId:
          identityAndAttributionFixtures.senders
            .sharedExternalIdAcrossConnections.externalSenderId,
        direction: 'INBOUND',
        contentType: 'text',
        text: 'Mensaje en conexión específica.',
      };
    case 'outbound_api_echo':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-echo-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'OUTBOUND',
        technicalOrigin: 'api_echo',
        contentType: 'text',
        text: 'Eco de envío propio por API.',
      };
    case 'inbound_contradicting_self_echo':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-contradiction-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'INBOUND',
        technicalOrigin: 'api_echo',
        contentType: 'text',
        text: 'Entrada que contradice un eco propio.',
      };
    case 'outbound_confirmed_native_human':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-human-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'OUTBOUND',
        technicalOrigin: 'native_client',
        confirmedNativeHuman: true,
        contentType: 'text',
        text: 'Te atiendo personalmente.',
      };
    case 'outbound_ambiguous':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-ambiguous-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'OUTBOUND',
        technicalOrigin: 'ambiguous',
        contentType: 'text',
        text: 'Origen ambiguo.',
      };
    case 'outbound_insufficient_signal':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-unresolved-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'OUTBOUND',
        contentType: 'text',
        text: 'Saliente sin señal suficiente.',
      };
    case 'inbound_image_media':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-img-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'INBOUND',
        contentType: 'image',
        mediaRef: 'media-receipt-jpg-1',
        declaredMimeType: 'image/jpeg',
        caption: 'Comprobante transferencia',
      };
    case 'inbound_pdf_media':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-pdf-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'INBOUND',
        contentType: 'pdf',
        mediaRef: 'media-receipt-pdf-1',
        declaredMimeType: 'application/pdf',
      };
    case 'inbound_unsupported_content':
      return {
        eventType: 'message',
        providerMessageId: 'wamid-audio-1',
        externalSenderId:
          identityAndAttributionFixtures.senders.withoutPhoneLid
            .externalSenderId,
        direction: 'INBOUND',
        contentType: 'audio/ogg',
      };
    case 'delivery_update':
      return {
        eventType: 'delivery',
        providerMessageId: scenario.providerMessageId,
        state: scenario.state,
        occurredAt: scenario.occurredAt,
        ...(scenario.failureEvidence !== undefined
          ? { failureEvidence: scenario.failureEvidence }
          : {}),
        ...(scenario.failureCode !== undefined
          ? { failureCode: scenario.failureCode }
          : {}),
      };
    case 'delivery_missing_message_id':
      return {
        eventType: 'delivery',
        state: 'DELIVERED',
      };
    case 'connection_observation':
      return {
        eventType: 'connection',
        state: scenario.state,
        observedAt: scenario.observedAt,
      };
    case 'qr_challenge':
      return {
        eventType: 'qr',
        qrData: scenario.qrData,
        observedAt: scenario.observedAt,
        ...(scenario.expiresAt !== undefined
          ? { expiresAt: scenario.expiresAt }
          : {}),
      };
    case 'unsupported_provider_event':
      return {
        eventType: 'presence.update',
        status: 'composing',
      };
  }
}

function createDoubleContext(
  options: FakeMessagingTransportOptions,
): MessagingTransportConformanceContext {
  const double = new FakeMessagingTransportDouble(options);
  const sessionLifecycle =
    double.capabilities.sessionLifecycle === 'qr_managed'
      ? new FakeMessagingSessionLifecycleDouble()
      : undefined;

  return {
    port: double,
    ...(sessionLifecycle !== undefined ? { sessionLifecycle } : {}),
    encodeSignedWebhook(payload, credential) {
      return {
        rawBody: utf8Encoder.encode(JSON.stringify(payload)),
        headers: {
          [DOUBLE_WEBHOOK_SIGNATURE_HEADER]: buildSimulatedWebhookSignature(
            credential.credentialRef,
          ),
        },
      };
    },
    encodeUnsignedWebhook(payload) {
      return {
        rawBody: utf8Encoder.encode(JSON.stringify(payload)),
        headers: {},
      };
    },
    encodeInvalidSignatureWebhook(payload, credential) {
      return {
        rawBody: utf8Encoder.encode(JSON.stringify(payload)),
        headers: {
          [DOUBLE_WEBHOOK_SIGNATURE_HEADER]: `sim:wrong-${credential.credentialRef}`,
        },
      };
    },
    encodeRawSignedBytes(rawBytes, credential) {
      return {
        rawBody: rawBytes,
        headers: {
          [DOUBLE_WEBHOOK_SIGNATURE_HEADER]: buildSimulatedWebhookSignature(
            credential.credentialRef,
          ),
        },
      };
    },
    buildProviderPayload: buildDoublePayload,
    scriptSendOutcome(outcome) {
      double.scriptSendOutcomes(outcome);
    },
    seedMediaAsset(scope, asset) {
      double.seedMediaAsset(scope, asset);
    },
    scriptMediaFailure(scope, failure) {
      double.scriptMediaFailure(scope, failure);
    },
    scriptStatusRecovery(scope, result) {
      double.scriptStatusRecovery(scope, result);
    },
    getRecordedSends() {
      return double.recordedSends.map((entry) => entry.command);
    },
  };
}

const qrManagedDoubleHarness: MessagingTransportConformanceHarness = {
  suiteName: 'FakeMessagingTransportDouble (qr_managed)',
  createContext() {
    return createDoubleContext({
      provider: 'fake-qr-double',
      capabilities: {
        sessionLifecycle: 'qr_managed',
        inboundMediaDownload: true,
        statusRecovery: true,
        nativeHumanDetection: 'unqualified',
      },
    });
  },
  createDegradedCapabilitiesContext() {
    return createDoubleContext({
      provider: 'fake-qr-double',
      capabilities: {
        sessionLifecycle: 'qr_managed',
        inboundMediaDownload: false,
        statusRecovery: false,
        nativeHumanDetection: 'unsupported',
      },
    });
  },
};

const providerManagedDoubleHarness: MessagingTransportConformanceHarness = {
  suiteName: 'FakeMessagingTransportDouble (provider_managed · minimal)',
  createContext() {
    return createDoubleContext({
      provider: 'fake-cloud-double',
      capabilities: {
        sessionLifecycle: 'provider_managed',
        inboundMediaDownload: false,
        statusRecovery: false,
        nativeHumanDetection: 'unsupported',
      },
    });
  },
};

runMessagingTransportConformanceSuite(qrManagedDoubleHarness);
runMessagingTransportConformanceSuite(providerManagedDoubleHarness);

describe('MSG-02 architectural import, export and build boundaries', () => {
  const portFiles = [
    '../../src/modules/messaging/application/ports/messaging-transport.port.ts',
    '../../src/modules/messaging/application/ports/messaging-session-lifecycle.port.ts',
    '../../src/modules/messaging/application/ports/messaging-presence.port.ts',
    '../../src/modules/messaging/application/ports/messaging-contacts.port.ts',
    '../../src/modules/messaging/application/ports/index.ts',
  ];

  it.each(portFiles)(
    '%s stays plain TypeScript with zero framework, DB, SDK or foreign-module imports',
    (relativeFile) => {
      const source = readFileSync(
        new URL(relativeFile, import.meta.url),
        'utf8',
      );
      const codeWithoutComments = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      const importSpecifiers = [
        ...codeWithoutComments.matchAll(
          /\b(?:import|export)\b[^'"]*from\s+['"]([^'"]+)['"]/g,
        ),
        ...codeWithoutComments.matchAll(/\bimport\s+['"]([^'"]+)['"]/g),
        ...codeWithoutComments.matchAll(
          /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
        ),
        ...codeWithoutComments.matchAll(
          /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
        ),
      ].map(([, specifier]) => specifier);

      for (const specifier of importSpecifiers) {
        expect(specifier).toMatch(
          /^\.\/messaging-(transport|session-lifecycle|presence|contacts)\.port\.js$/,
        );
      }

      // Guard against accidental framework/provider/foreign-module references in code.
      expect(codeWithoutComments).not.toMatch(
        /@nestjs\/|drizzle-orm|express|@agendoxa\/shared|@agendoxa\/database|pg-boss|langgraph|waha|evolution|ycloud/i,
      );
    },
  );

  it('keeps the authenticated ingress factory out of application-facing exports', async () => {
    const barrel =
      await import('../../src/modules/messaging/application/ports/index.js');

    expect(Object.keys(barrel)).not.toContain(
      'createAuthenticatedWebhookIngress',
    );
  });

  it('lets only messaging inbound adapters and specs import the ingress factory', () => {
    const sourceRoot = new URL('../../src/', import.meta.url);
    const offenders = readdirSync(sourceRoot, {
      recursive: true,
      encoding: 'utf8',
    })
      .map((file) => file.replaceAll('\\', '/'))
      .filter(
        (file) =>
          file.endsWith('.ts') &&
          !file.endsWith('.spec.ts') &&
          !file.startsWith('modules/messaging/adapters/in/'),
      )
      .filter((file) =>
        /['"][^'"]*authenticated-webhook-ingress\.factory(?:\.js)?['"]/.test(
          readFileSync(new URL(file, sourceRoot), 'utf8'),
        ),
      );

    expect(offenders).toEqual([]);
  });

  it('does not export the internal messaging port from @agendoxa/shared', () => {
    const sharedIndex = readFileSync(
      new URL('../../../../packages/shared/src/index.ts', import.meta.url),
      'utf8',
    );

    const forbiddenExports = [
      'MessagingTransportPort',
      'MessagingSessionLifecyclePort',
      'MessagingPresencePort',
      'MESSAGING_TRANSPORT_PORT',
      'MESSAGING_SESSION_LIFECYCLE_PORT',
      'MESSAGING_PRESENCE_PORT',
      'AuthenticatedWebhookIngress',
      'NormalizedMessage',
      'SendTextCommand',
      'SendOutcome',
      'DeliveryUpdate',
    ];

    for (const symbolName of forbiddenExports) {
      expect(sharedIndex).not.toContain(symbolName);
    }
  });

  it('excludes test doubles, fixtures and conformance suites from apps/api production build config', () => {
    const buildConfig = JSON.parse(
      readFileSync(
        new URL('../../tsconfig.build.json', import.meta.url),
        'utf8',
      ),
    ) as { include?: string[]; exclude?: string[] };

    expect(buildConfig.include).toEqual(['src']);
    expect(buildConfig.exclude).toEqual(
      expect.arrayContaining(['test', '**/*spec.ts']),
    );
  });

  it('never allows FakeMessagingTransportDouble to claim live cryptographic auth or qualified native human detection', () => {
    const double = new FakeMessagingTransportDouble();
    expect(double.capabilities.webhookAuthenticationKind).toBe(
      'simulated_double',
    );
    expect(double.capabilities.nativeHumanDetection).not.toBe('qualified');
  });
});
