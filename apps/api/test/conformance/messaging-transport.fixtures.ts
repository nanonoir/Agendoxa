// Synthetic fixtures for messaging transport conformance (MSG-02 #111).
// Deliberately split into three layers so tests never conflate webhook
// authentication, tenant/sender identity attribution, and event normalization:
//   1. `webhookAuthenticationFixtures` (simulated auth inputs; never proves real HMAC)
//   2. `identityAndAttributionFixtures` (trusted connection assignments & identity scope)
//   3. `normalizationAndTransportFixtures` (events, timestamps, media, sends, recovery)

import type {
  ReadMessageMediaCommand,
  RecoverStatusCommand,
  SendTextCommand,
  TrustedConnectionAssignment,
  UtcInstant,
  WebhookCredentialRef,
} from '../../src/modules/messaging/application/ports/index.js';

export const FIXTURE_TIMESTAMPS = {
  providerSentAt: '2026-12-07T14:00:00.000Z' as UtcInstant,
  receivedAt: '2026-12-07T14:00:04.000Z' as UtcInstant,
  replayReceivedAt: '2026-12-07T14:00:09.000Z' as UtcInstant,
  acceptedAt: '2026-12-07T14:01:00.000Z' as UtcInstant,
  deliveryOccurredAt: '2026-12-07T14:01:02.000Z' as UtcInstant,
  readOccurredAt: '2026-12-07T14:01:05.000Z' as UtcInstant,
  failedOccurredAt: '2026-12-07T14:01:08.000Z' as UtcInstant,
  qrExpiresAt: '2026-12-07T14:02:00.000Z' as UtcInstant,
} as const;

// ---------------------------------------------------------------------------
// Layer 1: Webhook authentication fixtures (raw-body & credential boundary)
// ---------------------------------------------------------------------------
export const webhookAuthenticationFixtures = {
  primaryCredential: {
    credentialRef: 'conn-primary-webhook-key-v1',
  } satisfies WebhookCredentialRef,
  blankCredential: {
    credentialRef: '   ',
  } satisfies WebhookCredentialRef,
  smallMaxBodyBytes: 32,
  spoofedBodyAuthFields: {
    apiKey: 'conn-primary-webhook-key-v1',
    secret: 'sim:conn-primary-webhook-key-v1',
    tenantId: 'tenant-spoofed-by-body',
    connectionId: 'conn-spoofed-by-body',
    phone: '+5491199999999',
  },
  malformedJsonRawBody: '{"eventType": "message", broken',
  nonObjectJsonPayloads: ['[]', 'null', '"primitive-string"'] as const,
  invalidUtf8Bytes: new Uint8Array([0xff, 0xfe, 0xfd]),
} as const;

// ---------------------------------------------------------------------------
// Layer 2: Identity & connection attribution fixtures
// ---------------------------------------------------------------------------
export const identityAndAttributionFixtures = {
  activePrimary: {
    status: 'active',
    tenantId: 'tenant-alpha',
    connectionId: 'conn-alpha-main',
    providerInstanceKey: 'inst-alpha-main',
  } satisfies TrustedConnectionAssignment,
  pausedPrimary: {
    status: 'paused',
    tenantId: 'tenant-alpha',
    connectionId: 'conn-alpha-paused',
    providerInstanceKey: 'inst-alpha-paused',
  } satisfies TrustedConnectionAssignment,
  activeSecondarySameTenant: {
    status: 'active',
    tenantId: 'tenant-alpha',
    connectionId: 'conn-alpha-branch-2',
    providerInstanceKey: 'inst-alpha-branch-2',
  } satisfies TrustedConnectionAssignment,
  activeOtherTenant: {
    status: 'active',
    tenantId: 'tenant-beta',
    connectionId: 'conn-beta-main',
    providerInstanceKey: 'inst-beta-main',
  } satisfies TrustedConnectionAssignment,
  retired: {
    status: 'retired',
    tenantId: 'tenant-alpha',
    connectionId: 'conn-alpha-retired',
    providerInstanceKey: 'inst-alpha-retired',
  } satisfies TrustedConnectionAssignment,
  staleBinding: {
    status: 'stale_binding',
    providerInstanceKey: 'inst-stale-ref',
    connectionId: 'conn-stale-ref',
  } satisfies TrustedConnectionAssignment,
  ambiguous: {
    status: 'ambiguous',
    providerInstanceKey: 'inst-ambiguous-ref',
  } satisfies TrustedConnectionAssignment,
  spoofedDisplayName: 'Juan Pérez (spoofed)',
  senders: {
    withVerifiedPhone: {
      externalSenderId: '5491112345678@s.whatsapp.net',
      verifiedPhoneE164: '+5491112345678',
    },
    withoutPhoneLid: {
      externalSenderId: '184729104829104@lid',
    },
    sharedExternalIdAcrossConnections: {
      externalSenderId: 'opaque-sender-777',
    },
  },
} as const;

// ---------------------------------------------------------------------------
// Layer 3: Event normalization, media, sending & recovery fixtures
// ---------------------------------------------------------------------------
export const normalizationAndTransportFixtures = {
  sampleImageBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  samplePdfBytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e]),
  sendTextCommand(overrides: Partial<SendTextCommand> = {}): SendTextCommand {
    return {
      tenantId: identityAndAttributionFixtures.activePrimary.tenantId,
      connectionId: identityAndAttributionFixtures.activePrimary.connectionId,
      providerInstanceKey:
        identityAndAttributionFixtures.activePrimary.providerInstanceKey,
      conversationId: 'conv-alpha-1',
      dispatchId: 'dispatch-alpha-1',
      attemptId: 'attempt-alpha-1',
      correlationRef: 'corr-alpha-1',
      recipientExternalId:
        identityAndAttributionFixtures.senders.withoutPhoneLid.externalSenderId,
      text: 'Hola, tu solicitud está en proceso.',
      authorizationRevision: 'ctrl-rev-1',
      ...overrides,
    };
  },
  readMediaCommand(
    overrides: Partial<ReadMessageMediaCommand> = {},
  ): ReadMessageMediaCommand {
    return {
      tenantId: identityAndAttributionFixtures.activePrimary.tenantId,
      connectionId: identityAndAttributionFixtures.activePrimary.connectionId,
      providerInstanceKey:
        identityAndAttributionFixtures.activePrimary.providerInstanceKey,
      providerMessageId: 'wamid-media-1',
      externalSenderId:
        identityAndAttributionFixtures.senders.withoutPhoneLid.externalSenderId,
      mediaRef: 'media-receipt-jpg-1',
      ...overrides,
    };
  },
  recoverStatusCommand(
    overrides: Partial<RecoverStatusCommand> = {},
  ): RecoverStatusCommand {
    return {
      tenantId: identityAndAttributionFixtures.activePrimary.tenantId,
      connectionId: identityAndAttributionFixtures.activePrimary.connectionId,
      providerInstanceKey:
        identityAndAttributionFixtures.activePrimary.providerInstanceKey,
      correlationRef: 'corr-alpha-1',
      providerMessageId: 'wamid-sent-1',
      ...overrides,
    };
  },
} as const;

/**
 * Provider-neutral event scenarios mapped by each adapter's conformance harness
 * into that adapter's wire payload format.
 */
export type ConformanceProviderEventScenario =
  | { readonly kind: 'inbound_text_with_verified_phone' }
  | { readonly kind: 'inbound_text_without_phone' }
  | {
      readonly kind: 'inbound_with_quoted_message';
      readonly quotedProviderMessageId: string;
    }
  | { readonly kind: 'inbound_with_spoofed_tenant_and_display_name' }
  | { readonly kind: 'inbound_with_mismatched_instance_key' }
  | { readonly kind: 'inbound_missing_provider_message_id' }
  | { readonly kind: 'inbound_missing_sender_id' }
  | {
      readonly kind: 'inbound_with_provider_sent_at';
      readonly providerSentAt: string;
    }
  | {
      readonly kind: 'inbound_with_invalid_provider_sent_at';
      readonly providerSentAt: string;
    }
  | { readonly kind: 'inbound_contradicting_self_echo' }
  | {
      readonly kind: 'inbound_for_shared_sender_id';
      readonly providerMessageId: string;
    }
  | { readonly kind: 'outbound_api_echo' }
  | { readonly kind: 'outbound_confirmed_native_human' }
  | { readonly kind: 'outbound_ambiguous' }
  | { readonly kind: 'outbound_insufficient_signal' }
  | { readonly kind: 'inbound_image_media' }
  | { readonly kind: 'inbound_pdf_media' }
  | { readonly kind: 'inbound_unsupported_content' }
  | {
      readonly kind: 'delivery_update';
      readonly providerMessageId: string;
      readonly state: 'ACCEPTED' | 'DELIVERED' | 'READ' | 'UNKNOWN' | 'FAILED';
      readonly occurredAt: UtcInstant;
      readonly failureEvidence?: 'definitive' | 'uncertain';
      readonly failureCode?: string;
    }
  | { readonly kind: 'delivery_missing_message_id' }
  | {
      readonly kind: 'connection_observation';
      readonly state: 'CONNECTED' | 'DISCONNECTED';
      readonly observedAt: UtcInstant;
    }
  | {
      readonly kind: 'qr_challenge';
      readonly qrData: string;
      readonly observedAt: UtcInstant;
      readonly expiresAt?: UtcInstant;
    }
  | { readonly kind: 'unsupported_provider_event' };
