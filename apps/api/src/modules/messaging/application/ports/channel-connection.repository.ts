// Outbound persistence port for channel connections, credentials, external
// sender identities, and public WhatsApp link projections (MSG-04).
// Plain TypeScript only: zero NestJS or Drizzle imports.

import type {
  ChannelConnectionStatus,
  ChannelLifecycle,
  ChannelProvider,
  ChannelScope,
  HandoffPresetMinutes,
  PublicWhatsappLink,
} from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { ContactDisplayNameSource } from '../../domain/contact-display-name.js';
import type {
  TrustedConnectionAssignment,
  WebhookCredentialRef,
} from './messaging-transport.port.js';

export type ConnectionErrorCode =
  'PROVIDER_UNAVAILABLE' | 'PROVIDER_RESTRICTED';

/**
 * Durable restriction episode and cap state of a connection (BR-CH-08–13).
 * `restrictedAt` is set exactly while `error === 'PROVIDER_RESTRICTED'`.
 */
export interface ConnectionRestrictionState {
  readonly restrictedAt: Date | null;
  /** Informational provider end; never clears the restriction by itself. */
  readonly restrictedUntil: Date | null;
  /**
   * Reported end of a temporary ban. Until then nothing may restart the session;
   * passing it only allows the QR request again.
   */
  readonly bannedUntil: Date | null;
  readonly requiresRelink: boolean;
  readonly loggedOutAt: Date | null;
  /** Bumped on every restriction transition; guards stale clears after external reads. */
  readonly restrictionRevision: number;
  readonly pairingGeneration: number;
  readonly newContactsCapped: boolean;
  readonly warningCode: 'FIRST' | 'SECOND' | null;
  readonly restrictionEndedAt: Date | null;
  /** Initialized on recovery; consumed by delivery B. */
  readonly slowStartUntil: Date | null;
}

export const NO_RESTRICTION: ConnectionRestrictionState = Object.freeze({
  restrictedAt: null,
  restrictedUntil: null,
  bannedUntil: null,
  requiresRelink: false,
  loggedOutAt: null,
  restrictionRevision: 0,
  pairingGeneration: 0,
  newContactsCapped: false,
  warningCode: null,
  restrictionEndedAt: null,
  slowStartUntil: null,
});

export interface ChannelConnectionRecord {
  /** Listing only: a paced reply or a wait is still pending. */
  readonly hasPendingReplies?: boolean;
  readonly id: string;
  readonly tenantId: string;
  readonly label: string;
  readonly provider: ChannelProvider;
  readonly providerInstanceKey: string;
  readonly number: string;
  readonly scope: ChannelScope;
  readonly lifecycle: ChannelLifecycle;
  readonly status: ChannelConnectionStatus;
  readonly error: ConnectionErrorCode | null;
  readonly restriction: ConnectionRestrictionState;
  readonly isPublic: boolean;
  readonly aiEnabled: boolean;
  readonly handoffPresetMinutes: HandoffPresetMinutes;
  readonly ambiguitySuspensionEnabled: boolean;
  readonly webhookCredentialRef: string;
  readonly pausedAt: string | null;
  readonly retiredAt: string | null;
  readonly lastConnectedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateChannelConnectionData {
  readonly id: string;
  readonly tenantId: string;
  readonly label: string;
  readonly provider: ChannelProvider;
  readonly providerInstanceKey: string;
  readonly phoneNumber: string;
  readonly scope: ChannelScope;
  readonly isPublic: boolean;
  readonly aiEnabled: boolean;
  readonly handoffPresetMinutes: HandoffPresetMinutes;
  readonly webhookCredentialRef: string;
  readonly activeSecretEncrypted: string;
  readonly now: Date;
}

export interface UpdateChannelConnectionData {
  readonly label?: string;
  readonly scope?: ChannelScope;
  readonly isPublic?: boolean;
  readonly now: Date;
}

export interface UpdateChannelConnectionControlsData {
  readonly aiEnabled?: boolean;
  readonly handoffPresetMinutes?: HandoffPresetMinutes;
  readonly ambiguitySuspensionEnabled?: boolean;
  readonly now: Date;
}

export interface ExternalIdentityRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly connectionId: string;
  readonly provider: ChannelProvider;
  readonly externalSenderId: string;
  readonly verifiedPhoneE164: string | null;
  readonly customerId: string | null;
  /** Untrusted WhatsApp name for addressing and CRM display only (BR-CLI-01). */
  readonly displayName: string | null;
  readonly displayNameSource: ContactDisplayNameSource | null;
  readonly displayNameUpdatedAt: Date | null;
  /** Last saved-name lookup attempt; independent of name writes. */
  readonly savedNameCheckedAt: Date | null;
}

/** An identity plus what its saved-name lookup needs (same tenant, same connection). */
export interface ExternalIdentityNameLookupTarget {
  readonly identityId: string;
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  readonly externalSenderId: string;
  /** False for retired connections or customers whose deletion was executed. */
  readonly eligible: boolean;
}

/** A sender that wrote and has not had its saved-name lookup refreshed lately. */
export interface ExternalIdentityNameRefreshCandidate {
  readonly identityId: string;
  readonly tenantId: string;
}

export type TrustedConnectionLookupResult =
  | {
      readonly kind: 'found';
      readonly assignment: TrustedConnectionAssignment;
      readonly credential: WebhookCredentialRef;
    }
  | { readonly kind: 'not_found' };

export interface ChannelConnectionRepository {
  listByTenant(
    scope: TransactionScope,
    tenantId: string,
  ): Promise<ChannelConnectionRecord[]>;

  findById(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
  ): Promise<ChannelConnectionRecord | null>;

  findByIdForUpdate(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
  ): Promise<ChannelConnectionRecord | null>;

  verifyActiveTenantResources(
    scope: TransactionScope,
    tenantId: string,
    resourceIds: readonly string[],
  ): Promise<boolean>;

  create(
    scope: TransactionScope,
    data: CreateChannelConnectionData,
  ): Promise<ChannelConnectionRecord>;

  updateConfig(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    data: UpdateChannelConnectionData,
  ): Promise<ChannelConnectionRecord>;

  updateControls(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    data: UpdateChannelConnectionControlsData,
  ): Promise<ChannelConnectionRecord>;

  updateLifecycle(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    next: {
      readonly lifecycle: ChannelLifecycle;
      readonly pausedAt: Date | null;
      readonly retiredAt: Date | null;
      readonly now: Date;
    },
  ): Promise<ChannelConnectionRecord>;

  /**
   * Unconditional status write that can never erase a restriction: while the
   * connection is restricted the stored error stays `PROVIDER_RESTRICTED`.
   * Observations go through `ConnectionObservationService` (the reducer).
   */
  updateConnectionStatus(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    next: {
      readonly status: ChannelConnectionStatus;
      readonly error: 'PROVIDER_UNAVAILABLE' | null;
      readonly lastConnectedAt?: Date;
      readonly now: Date;
    },
  ): Promise<ChannelConnectionRecord | null>;

  /**
   * Persists a reducer result atomically: status, error and the whole
   * restriction state of a connection the caller holds locked (`findByIdForUpdate`).
   */
  applyConnectionState(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    next: {
      readonly status: ChannelConnectionStatus;
      readonly error: ConnectionErrorCode | null;
      readonly restriction: ConnectionRestrictionState;
      readonly lastConnectedAt?: Date;
      readonly now: Date;
    },
  ): Promise<ChannelConnectionRecord | null>;

  /**
   * Owner-level bootstrap read for reconciliation: WAHA connections that are
   * connected or restricted (including disconnected restricted sessions),
   * ACTIVE or PAUSED, least recently updated first.
   */
  listConnectionsForObservation(limit: number): Promise<
    Array<{
      readonly tenantId: string;
      readonly connectionId: string;
      readonly providerInstanceKey: string;
      readonly restrictionRevision: number;
      readonly restricted: boolean;
      readonly newContactsCapped: boolean;
    }>
  >;

  rotateWebhookCredential(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    next: {
      readonly newCredentialRef: string;
      readonly newActiveSecretEncrypted: string;
      readonly previousSecretExpiresAt: Date;
      readonly now: Date;
    },
  ): Promise<{
    readonly credentialRef: string;
    readonly rotatedAt: string;
    readonly previousKeyExpiresAt: string;
  }>;

  /**
   * Bootstrap lookup for inbound webhooks (TEN-DM-07) before tenant scope exists.
   * Resolves assignment + credential ref strictly from backend records.
   */
  resolveForWebhookByConnectionId(
    connectionId: string,
  ): Promise<TrustedConnectionLookupResult>;

  resolveForWebhookByInstanceKey(
    provider: ChannelProvider,
    providerInstanceKey: string,
  ): Promise<TrustedConnectionLookupResult>;

  /** Public landing projection (WEB-01, BR-CH-02): active + public + connected only. */
  listPublicWhatsappLinks(
    tenantId: string,
    resourceId?: string,
  ): Promise<PublicWhatsappLink[]>;

  findExternalIdentityForUpdate(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    externalSenderId: string,
  ): Promise<ExternalIdentityRecord | null>;

  /** Scoped external sender identity persistence (T-2). */
  upsertExternalIdentity(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly provider: ChannelProvider;
      readonly externalSenderId: string;
      readonly verifiedPhoneE164?: string;
      readonly customerId?: string;
      /**
       * Sanitized push name ("apodo"). Stored as `PUSH_NAME`; never replaces an
       * `ADDRESS_BOOK` name. Callers omit it for deleted customers.
       */
      readonly pushName?: string;
      readonly now: Date;
    },
  ): Promise<ExternalIdentityRecord>;

  /** Lookup target for the saved-name job, or null if the identity is gone. */
  findExternalIdentityForNameLookup(
    scope: TransactionScope,
    tenantId: string,
    identityId: string,
  ): Promise<ExternalIdentityNameLookupTarget | null>;

  /**
   * Records a completed saved-name lookup. A `name` becomes the `ADDRESS_BOOK`
   * name (it wins over the push name); without one, only the lookup time is
   * stored and the push name stays. No-op when the customer's deletion was
   * executed. Returns false when nothing was written.
   */
  recordSavedNameLookup(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly identityId: string;
      readonly name?: string;
      readonly now: Date;
    },
  ): Promise<boolean>;

  /**
   * Cross-tenant bootstrap read for the periodic refresh: senders of ACTIVE
   * connections who wrote at least once and were not looked up since
   * `staleBefore`, least recently checked first, at most `limit`.
   */
  listIdentitiesDueForNameRefresh(
    staleBefore: Date,
    limit: number,
  ): Promise<ExternalIdentityNameRefreshCandidate[]>;
}

export const CHANNEL_CONNECTION_REPOSITORY = Symbol(
  'CHANNEL_CONNECTION_REPOSITORY',
);
