// Provider-neutral internal outbound port of `messaging` (MSG-02 #111).
// Plain TypeScript only: zero NestJS, Drizzle, Express, provider SDK or foreign
// module imports. Not exported as an HTTP contract in `@agendoxa/shared`.

export type MessagingContractVersion = 'v1';

/** Opaque provider identifier declared by an adapter (never a hardcoded MVP enum). */
export type MessagingProviderId = string;

/** UTC RFC 3339 timestamp string (CON-03 §2). */
export type UtcInstant = string;

/** Default maximum allowed webhook body size in bytes (256 KiB). */
export const DEFAULT_WEBHOOK_MAX_BODY_BYTES = 262_144;

export type SessionLifecycleMode = 'qr_managed' | 'provider_managed';

export type NativeHumanDetectionStatus =
  'qualified' | 'unqualified' | 'unsupported';

export type WebhookAuthenticationKind =
  'cryptographic_signature' | 'authenticated_transport' | 'simulated_double';

/**
 * Explicit capabilities declared by a concrete messaging adapter.
 * Consumers degrade safely when optional capabilities are absent instead of
 * assuming provider-specific guarantees.
 */
export interface MessagingProviderCapabilities {
  readonly provider: MessagingProviderId;
  readonly sessionLifecycle: SessionLifecycleMode;
  readonly inboundMediaDownload: boolean;
  readonly statusRecovery: boolean;
  /**
   * Reliable detection of native human WhatsApp replies is a commercial-pilot
   * gate qualified live in MSG-03; doubles must never declare `qualified`.
   */
  readonly nativeHumanDetection: NativeHumanDetectionStatus;
  readonly webhookAuthenticationKind: WebhookAuthenticationKind;
  readonly supportedMediaMimeTypes: readonly RequiredMediaMimeType[];
}

export type IntegrationFailureCode =
  | 'timeout'
  | 'unavailable'
  | 'rate_limited'
  | 'invalid_response'
  | 'unsupported'
  | 'authentication_failed'
  | 'not_found'
  | 'payload_too_large';

/**
 * Technical provider/transport failure. Never exposes raw secrets, provider
 * payloads, stacks or credentials in `detail`.
 */
export interface IntegrationFailure {
  readonly code: IntegrationFailureCode;
  readonly retryAfterMs?: number;
  readonly detail?: string;
}

/**
 * Opaque server-side reference to a connection's webhook credential material.
 * Kept separate from CRM sessions and outbound provider API keys.
 */
export interface WebhookCredentialRef {
  readonly credentialRef: string;
}

export type WebhookHeaders = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

/**
 * Trusted backend assignment resolved for the incoming webhook before any body
 * inspection. Tenant attribution comes exclusively from this assignment, never
 * from payload body fields, display names, unverified phones or model output.
 */
export type TrustedConnectionAssignment =
  | {
      readonly status: 'active' | 'paused';
      readonly tenantId: string;
      readonly connectionId: string;
      readonly providerInstanceKey: string;
    }
  | {
      readonly status: 'retired';
      readonly connectionId: string;
      readonly providerInstanceKey: string;
      readonly tenantId?: string;
    }
  | {
      readonly status: 'stale_binding';
      readonly providerInstanceKey: string;
      readonly connectionId?: string;
    }
  | {
      readonly status: 'ambiguous';
      readonly providerInstanceKey: string;
    };

export interface VerifyWebhookIngressInput {
  /** Exact raw HTTP body bytes before JSON parsing; check size without copying. */
  readonly rawBody: Uint8Array;
  readonly headers: WebhookHeaders;
  readonly credential: WebhookCredentialRef;
  readonly assignment: TrustedConnectionAssignment;
  /** Trusted backend ingress timestamp (UTC RFC 3339). */
  readonly receivedAt: UtcInstant;
  /** Optional size cap in bytes; defaults to `DEFAULT_WEBHOOK_MAX_BODY_BYTES`. */
  readonly maxBodyBytes?: number;
}

/**
 * Type-only brand enforcing that `normalizeEvent` only receives webhook input
 * that crossed the raw-body authentication boundary (`verifyWebhookIngress`).
 */
export declare const AUTHENTICATED_WEBHOOK_INGRESS: unique symbol;

export interface AuthenticatedWebhookIngress {
  readonly [AUTHENTICATED_WEBHOOK_INGRESS]: true;
  readonly provider: MessagingProviderId;
  readonly assignment: TrustedConnectionAssignment;
  readonly receivedAt: UtcInstant;
  /** Payload decoded once after size check and raw-body authentication. */
  readonly parsedPayload: unknown;
  readonly authenticationKind: WebhookAuthenticationKind;
}

export type WebhookIngressRejectionReason =
  | 'payload_too_large'
  | 'missing_credentials'
  | 'invalid_signature'
  | 'malformed_payload';

export type WebhookIngressVerificationResult =
  | {
      readonly kind: 'authenticated';
      readonly ingress: AuthenticatedWebhookIngress;
    }
  | {
      readonly kind: 'rejected';
      readonly reason: WebhookIngressRejectionReason;
      readonly maxBodyBytes?: number;
      readonly actualBytes?: number;
    };

/**
 * External sender identity scoped strictly to one authenticated connection and
 * provider installation. Never equivalent across providers/engines/connections,
 * and never derived from or merged by display name.
 */
export interface ExternalSenderIdentity {
  readonly provider: MessagingProviderId;
  readonly providerInstanceKey: string;
  readonly connectionId: string;
  /** Stable opaque sender identifier within this connection's scope (e.g. JID, LID, opaque ID). */
  readonly externalSenderId: string;
  /**
   * Optional E.164 phone number, present only when verified by the adapter.
   * Absence is valid (roadmap T-2).
   */
  readonly verifiedPhoneE164?: string;
  /**
   * Sanitized WhatsApp profile name ("apodo", push name) of a customer inbound
   * message. Untrusted text for addressing and CRM display only: never part of
   * identity, matching, linking or authorization (BR-CLI-01).
   */
  readonly displayName?: string;
}

export type MessageDirection = 'INBOUND' | 'OUTBOUND';

/**
 * Observable authorship reported from provider-side signals alone.
 * Durable outbound correlation (distinguishing AI vs CRM operator vs native
 * human) and handoff belong to `messaging` (MSG-05/07), not the adapter.
 */
export type ObservableMessageAuthor =
  'CUSTOMER' | 'AI' | 'HUMAN' | 'AMBIGUOUS' | 'UNRESOLVED';

/**
 * Technical origin reported by the provider, kept strictly separate from
 * `author` and `direction` (e.g. `api_echo` may originate from AI or a CRM
 * operator, so it does not automatically imply `AI` or `HUMAN`).
 */
export type ProviderTechnicalOrigin =
  | 'customer_inbound'
  | 'api_echo'
  | 'native_client'
  | 'provider_system'
  | 'unknown';

/**
 * Provider-side evidentiary basis supporting `author`.
 * Preserves uncertainty and prevents treating self-echoes or bare direction
 * flags as confirmed human intervention or AI authorship.
 */
export type AuthorshipEvidence =
  | 'customer_inbound_signal'
  | 'provider_confirmed_self_echo'
  | 'provider_confirmed_native_human'
  | 'provider_ambiguous_outbound'
  | 'insufficient_provider_signal';

export type RequiredMediaKind = 'image' | 'pdf';

export type RequiredMediaMimeType =
  'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export type NormalizedMessageContent =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: RequiredMediaKind;
      /** Provider-scoped opaque media reference fetched later through `readMessageMedia`. */
      readonly mediaRef: string;
      /** Provider-declared MIME type (untrusted until validated on downloaded bytes per INT-DM-09). */
      readonly declaredMimeType: string;
      readonly caption?: string;
    }
  | {
      readonly kind: 'unsupported';
      readonly providerContentType: string;
    };

export interface NormalizedMessage {
  readonly version: MessagingContractVersion;
  readonly tenantId: string;
  readonly connectionId: string;
  readonly provider: MessagingProviderId;
  readonly providerInstanceKey: string;
  readonly providerMessageId: string;
  readonly sender: ExternalSenderIdentity;
  readonly direction: MessageDirection;
  readonly author: ObservableMessageAuthor;
  readonly technicalOrigin: ProviderTechnicalOrigin;
  readonly authorshipEvidence: AuthorshipEvidence;
  /**
   * Provider-reported send time (UTC RFC 3339) when present and valid.
   * Kept strictly separate from `receivedAt`; omitted when absent or invalid.
   */
  readonly providerSentAt?: UtcInstant;
  /** Trusted backend ingress timestamp (UTC RFC 3339). */
  readonly receivedAt: UtcInstant;
  readonly quotedProviderMessageId?: string;
  readonly content: NormalizedMessageContent;
}

export type FailureEvidence = 'definitive' | 'uncertain';

export type NonFailedDeliveryState =
  'ACCEPTED' | 'DELIVERED' | 'READ' | 'UNKNOWN';

export type DeliveryState = NonFailedDeliveryState | 'FAILED';

export interface DeliveryUpdateBase {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  readonly providerMessageId: string;
  readonly providerEventId?: string;
  readonly occurredAt: UtcInstant;
  readonly receivedAt: UtcInstant;
}

/**
 * Normalized post-acceptance delivery observation.
 * Discriminated union guarantees `failureEvidence` is mandatory when
 * `state === 'FAILED'` and disallowed for all other states.
 */
export type DeliveryUpdate =
  | (DeliveryUpdateBase & {
      readonly state: NonFailedDeliveryState;
      readonly failureEvidence?: never;
      readonly failureCode?: never;
    })
  | (DeliveryUpdateBase & {
      readonly state: 'FAILED';
      readonly failureEvidence: FailureEvidence;
      readonly failureCode?: string;
    });

export type ConnectionState = 'CONNECTED' | 'DISCONNECTED';

/**
 * Provider restriction evidence (BR-CH-08). `unknown` is the absence of
 * evidence (missing field, failed read, bare status): it never clears a
 * restriction and never starts one.
 */
export type RestrictionEvidence = 'active' | 'ended' | 'unknown';

/** Provider cap on messages to new contacts (BR-CH-12). */
export type CapEvidence = 'capped' | 'clear' | 'unknown';

/** Provider warning level before a cap; informational only. */
export type WarningEvidence = 'none' | 'first' | 'second';

/**
 * Whether the device is linked to the account. `unlinked` is observed while the
 * session needs a QR; `linked` only when the provider reports a working,
 * authenticated session.
 */
export type PairingEvidence = 'linked' | 'unlinked' | 'unknown';

/**
 * Neutral restriction, pairing, cap and warning evidence. Every field is
 * optional: an adapter reports only what the provider actually stated.
 */
export interface ConnectionSignals {
  readonly restriction?: RestrictionEvidence;
  /** Informational provider end instant of an active restriction; never clears by itself. */
  readonly restrictionEndsAt?: UtcInstant;
  /**
   * The provider banned the number for a while, reported with
   * `restriction: 'active'`. `endsAt` is absent when the provider gave no
   * usable duration.
   */
  readonly temporaryBan?: { readonly endsAt?: UtcInstant };
  /** The provider reported that the device was logged out (needs relink). */
  readonly loggedOut?: boolean;
  readonly pairing?: PairingEvidence;
  readonly cap?: CapEvidence;
  readonly warning?: WarningEvidence;
}

export interface ConnectionObservation extends ConnectionSignals {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  readonly state: ConnectionState;
  /**
   * True when the provider reported signals without a usable status: `state`
   * is then a placeholder and must not change the stored connection status.
   */
  readonly stateUnknown?: boolean;
  /**
   * Instant the observed fact is valid for. For polls this is the instant the
   * read started, so a slow read cannot look newer than a later webhook.
   */
  readonly observedAt: UtcInstant;
}

export interface QrChallenge {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  /** Server-only channel-setup payload; never enters LLM context or checkpoints. */
  readonly qrData: string;
  readonly observedAt: UtcInstant;
  readonly expiresAt?: UtcInstant;
}

export type NormalizedProviderEvent =
  | { readonly kind: 'message'; readonly message: NormalizedMessage }
  | { readonly kind: 'delivery'; readonly update: DeliveryUpdate }
  | { readonly kind: 'connection'; readonly observation: ConnectionObservation }
  | { readonly kind: 'qr'; readonly challenge: QrChallenge };

export type IgnoredEventReason =
  | 'retired_connection'
  | 'stale_binding'
  | 'ambiguous_assignment'
  | 'missing_stable_identity'
  | 'unsupported_event';

export type NormalizeEventResult =
  | {
      readonly kind: 'normalized';
      readonly event: NormalizedProviderEvent;
    }
  | {
      readonly kind: 'ignored';
      readonly reason: IgnoredEventReason;
      readonly providerEventName?: string;
    };

export interface SendTextCommand {
  readonly tenantId: string;
  /** Originating connection of the conversation; adapters must never reroute. */
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  readonly conversationId: string;
  readonly dispatchId: string;
  readonly attemptId: string;
  /** Backend-issued correlation reference preserved across uncertain sends and recovery. */
  readonly correlationRef: string;
  /** External recipient identifier scoped to `connectionId`. */
  readonly recipientExternalId: string;
  readonly text: string;
  readonly authorizationRevision: string;
}

export type SendRejectionCode =
  | 'invalid_recipient'
  | 'connection_not_ready'
  | 'rate_limited'
  | 'invalid_request';

export interface SendRejection {
  readonly code: SendRejectionCode;
  readonly retryAfterMs?: number;
  readonly detail?: string;
}

/**
 * Transport outcome of one submitted send attempt.
 * - `accepted`: provider accepted submission (does NOT mean delivered).
 * - `rejected`: definitive evidence the provider did not accept submission.
 * - `unknown`: uncertain outcome (timeout, disconnect, invalid response); never resend blindly.
 *
 * Reply suppression belongs to `messaging` dispatch control, never to transport.
 */
export type SendOutcome =
  | {
      readonly kind: 'accepted';
      readonly providerMessageId: string;
      readonly correlationRef: string;
      readonly acceptedAt: UtcInstant;
      readonly signals?: ConnectionSignals;
    }
  | {
      readonly kind: 'rejected';
      readonly rejection: SendRejection;
      readonly correlationRef: string;
      readonly signals?: ConnectionSignals;
    }
  | {
      readonly kind: 'unknown';
      readonly correlationRef: string;
      readonly failure: IntegrationFailure;
      /**
       * A restriction signal alongside the outcome. It does not prove the
       * message was not submitted: the outcome stays `unknown` unless the
       * provider definitively refused.
       */
      readonly signals?: ConnectionSignals;
    };

export interface ReadMessageMediaCommand {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  readonly providerMessageId: string;
  readonly externalSenderId: string;
  readonly mediaRef: string;
  readonly maxBytes?: number;
}

export type ReadMessageMediaResult =
  | {
      readonly kind: 'bytes';
      /** Provider-declared MIME type; callers must still validate bytes/bounds per INT-DM-09. */
      readonly declaredMimeType: string;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: 'unsupported';
      readonly reason: 'capability_unavailable';
    }
  | {
      readonly kind: 'failed';
      readonly failure: IntegrationFailure;
    };

export interface RecoverStatusCommand {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  readonly correlationRef: string;
  readonly providerMessageId?: string;
}

export type RecoverStatusResult =
  | {
      readonly kind: 'known';
      readonly state: NonFailedDeliveryState;
      readonly providerMessageId?: string;
      readonly observedAt: UtcInstant;
      readonly failureEvidence?: never;
      readonly failureCode?: never;
    }
  | {
      readonly kind: 'known';
      readonly state: 'FAILED';
      readonly failureEvidence: FailureEvidence;
      readonly failureCode?: string;
      readonly providerMessageId?: string;
      readonly observedAt: UtcInstant;
    }
  | {
      readonly kind: 'unresolved';
      readonly reason: 'not_found' | 'pending' | 'ambiguous_provider_state';
    }
  | {
      readonly kind: 'unsupported';
      readonly reason: 'capability_unavailable';
    }
  | {
      readonly kind: 'failed';
      readonly failure: IntegrationFailure;
    };

/**
 * Core provider-neutral outbound messaging port required of every WhatsApp
 * adapter (WAHA/GOWS, YCloud, Meta Cloud API, test doubles).
 * Session/QR operations are segregated into `MessagingSessionLifecyclePort`.
 */
export interface MessagingTransportPort {
  readonly capabilities: MessagingProviderCapabilities;

  /**
   * Authenticates raw webhook bytes against headers and the connection's
   * trusted credential reference, enforces `maxBodyBytes`, parses JSON once,
   * and returns an `AuthenticatedWebhookIngress` bound to `assignment`.
   */
  verifyWebhookIngress(
    input: VerifyWebhookIngressInput,
  ): Promise<WebhookIngressVerificationResult>;

  /**
   * Pure, synchronous, deterministic translation from authenticated webhook
   * ingress into a neutral provider event or explicit ignore reason.
   * Performs no persistence queries, no network I/O, no durable deduplication,
   * no durable outbound correlation and no handoff decisions.
   */
  normalizeEvent(ingress: AuthenticatedWebhookIngress): NormalizeEventResult;

  /**
   * Submits a single conversational text attempt on the originating connection.
   * Never reroutes, never suppresses, and never retries implicitly on uncertain
   * outcomes.
   */
  sendText(command: SendTextCommand): Promise<SendOutcome>;

  /**
   * Downloads required flow media (`image` / `pdf`) by trusted reference.
   * Returns `{ kind: 'unsupported', reason: 'capability_unavailable' }` when
   * `capabilities.inboundMediaDownload` is `false`.
   */
  readMessageMedia(
    command: ReadMessageMediaCommand,
  ): Promise<ReadMessageMediaResult>;

  /**
   * Queries provider status for a prior send using its correlation reference
   * and optional `providerMessageId`. Never submits a new message.
   * Returns `{ kind: 'unsupported', reason: 'capability_unavailable' }` when
   * `capabilities.statusRecovery` is `false`.
   */
  recoverStatus(command: RecoverStatusCommand): Promise<RecoverStatusResult>;
}

export const MESSAGING_TRANSPORT_PORT = Symbol('MESSAGING_TRANSPORT_PORT');
