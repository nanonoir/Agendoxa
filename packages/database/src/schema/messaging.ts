import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { resources } from './catalog.js';
import { customers } from './customers.js';
import { tenantMemberships, tenants } from './identity.js';

export const channelProvider = pgEnum('channel_provider', ['WAHA']);

export const channelScopeKind = pgEnum('channel_scope_kind', [
  'GENERAL',
  'RESOURCES',
]);

export const channelLifecycle = pgEnum('channel_lifecycle', [
  'ACTIVE',
  'PAUSED',
  'RETIRED',
]);

export const channelConnectionStatus = pgEnum('channel_connection_status', [
  'CONNECTED',
  'AWAITING_QR',
  'DISCONNECTED',
  'FAILED',
]);

/**
 * Where a sender's display name came from: the business phone's saved contact
 * name (`ADDRESS_BOOK`, "agendado") or the sender's own WhatsApp profile name
 * (`PUSH_NAME`, "apodo"). Never identity (BR-CLI-01).
 */
export const channelDisplayNameSource = pgEnum('channel_display_name_source', [
  'ADDRESS_BOOK',
  'PUSH_NAME',
]);

export const conversationControlMode = pgEnum('conversation_control_mode', [
  'AI',
  'HUMAN',
]);

export const conversationHandoffKind = pgEnum('conversation_handoff_kind', [
  'NONE',
  'TIMED',
  'INDEFINITE',
]);

export const messageDirection = pgEnum('message_direction', [
  'INBOUND',
  'OUTBOUND',
]);

export const messageAuthorKind = pgEnum('message_author_kind', [
  'CUSTOMER',
  'AI',
  'HUMAN',
  'AMBIGUOUS',
  'UNRESOLVED',
  'SYSTEM',
]);

export const messageContentKind = pgEnum('message_content_kind', [
  'TEXT',
  'IMAGE',
  'PDF',
  'UNSUPPORTED',
]);

export const timelinessBasis = pgEnum('timeliness_basis', [
  'PROVIDER_SENT_AT',
  'RECEIVED_AT',
]);

export const conversationBatchStatus = pgEnum('conversation_batch_status', [
  'READY',
  'RUNNING',
  'COMPLETED',
  'SUPERSEDED',
  'HANDED_OFF',
  'FAILED',
]);

export const conversationArtifactKind = pgEnum('conversation_artifact_kind', [
  'REPLY_DRAFT',
  'HANDOFF_SUMMARY',
]);

export const outboundSourceKind = pgEnum('outbound_source_kind', [
  'AI_REPLY',
  'CRM_MANUAL',
]);

export const outboundDispatchStatus = pgEnum('outbound_dispatch_status', [
  'PENDING_SEND',
  'SUBMITTING',
  'ACCEPTED',
  'DELIVERED',
  'READ',
  'REJECTED',
  'FAILED_DEFINITIVE',
  'FAILED_UNCERTAIN',
  'UNKNOWN',
  'SUPPRESSED',
]);

/**
 * WhatsApp channel connections per tenant (MSG-04, ADR-0002, ADR-0003).
 * Installation-wide uniqueness of phone_number and (provider, provider_instance_key)
 * is enforced across ACTIVE and PAUSED rows; RETIRED preserves history and frees both.
 */
export const channelConnections = pgTable(
  'channel_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    label: text('label').notNull(),
    provider: channelProvider('provider').notNull().default('WAHA'),
    providerInstanceKey: text('provider_instance_key').notNull(),
    phoneNumber: text('phone_number').notNull(),
    scopeKind: channelScopeKind('scope_kind').notNull(),
    lifecycle: channelLifecycle('lifecycle').notNull().default('ACTIVE'),
    connectionStatus: channelConnectionStatus('connection_status')
      .notNull()
      .default('AWAITING_QR'),
    lastErrorCode: text('last_error_code'),
    isPublic: boolean('is_public').notNull().default(true),
    aiEnabled: boolean('ai_enabled').notNull().default(true),
    handoffPresetMinutes: integer('handoff_preset_minutes')
      .notNull()
      .default(30),
    ambiguitySuspensionEnabled: boolean('ambiguity_suspension_enabled')
      .notNull()
      .default(true),
    webhookCredentialRef: text('webhook_credential_ref').notNull(),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    lastConnectedAt: timestamp('last_connected_at', { withTimezone: true }),
    /**
     * Provider restriction episode (BR-CH-08–13). `last_error_code =
     * 'PROVIDER_RESTRICTED'` holds exactly while `restricted_at` is set,
     * independently of status and lifecycle.
     */
    restrictedAt: timestamp('restricted_at', { withTimezone: true }),
    /** Informational provider end; never clears the restriction by itself. */
    restrictedUntil: timestamp('restricted_until', { withTimezone: true }),
    /**
     * Reported end of a temporary ban; the session is not restarted before it.
     * Deliberately outside the consistency check: a previous API that releases
     * a restriction does not write this column.
     */
    bannedUntil: timestamp('banned_until', { withTimezone: true }),
    /** Logged out during the episode: only a confirmed new pairing clears it. */
    requiresRelink: boolean('requires_relink').notNull().default(false),
    /** Instant of the logout that latched `requires_relink`. */
    loggedOutAt: timestamp('logged_out_at', { withTimezone: true }),
    /** Bumped on every restriction transition; guards stale clears. */
    restrictionRevision: integer('restriction_revision').notNull().default(0),
    /** Bumped when a confirmed new pairing replaces the old one. */
    pairingGeneration: integer('pairing_generation').notNull().default(0),
    /** Provider cap: only first contacts are blocked (BR-CH-12). */
    newContactsCapped: boolean('new_contacts_capped').notNull().default(false),
    /** Provider warning before a cap: FIRST or SECOND; notice only. */
    warningCode: text('warning_code'),
    restrictionEndedAt: timestamp('restriction_ended_at', {
      withTimezone: true,
    }),
    /** Slow start after an explicit end or a relink; consumed by delivery B. */
    slowStartUntil: timestamp('slow_start_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('channel_connections_tenant_id_id_key').on(t.tenantId, t.id),
    check(
      'channel_connections_restriction_consistent',
      sql`(${t.restrictedAt} IS NOT NULL) = COALESCE(${t.lastErrorCode} = 'PROVIDER_RESTRICTED', false) AND (${t.restrictedAt} IS NOT NULL OR (${t.restrictedUntil} IS NULL AND ${t.requiresRelink} = false AND ${t.loggedOutAt} IS NULL)) AND (${t.requiresRelink} = false OR ${t.loggedOutAt} IS NOT NULL)`,
    ),
    check(
      'channel_connections_restriction_counters',
      sql`${t.restrictionRevision} >= 0 AND ${t.pairingGeneration} >= 0 AND (${t.warningCode} IS NULL OR ${t.warningCode} IN ('FIRST', 'SECOND'))`,
    ),
    index('channel_connections_tenant_lifecycle_idx').on(
      t.tenantId,
      t.lifecycle,
    ),
    index('channel_connections_provider_instance_idx').on(
      t.provider,
      t.providerInstanceKey,
    ),
    uniqueIndex('channel_connections_active_paused_phone_key')
      .on(t.phoneNumber)
      .where(sql`${t.lifecycle} IN ('ACTIVE', 'PAUSED')`),
    uniqueIndex('channel_connections_active_paused_instance_key')
      .on(t.provider, t.providerInstanceKey)
      .where(sql`${t.lifecycle} IN ('ACTIVE', 'PAUSED')`),
    check(
      'channel_connections_label_length',
      sql`length(trim(${t.label})) > 0 AND length(trim(${t.label})) <= 80`,
    ),
    check(
      'channel_connections_phone_e164',
      sql`${t.phoneNumber} ~ '^[+][1-9][0-9]{1,14}$'`,
    ),
    check(
      'channel_connections_instance_not_blank',
      sql`length(trim(${t.providerInstanceKey})) > 0`,
    ),
    check(
      'channel_connections_credential_ref_not_blank',
      sql`length(trim(${t.webhookCredentialRef})) > 0`,
    ),
    check(
      'channel_connections_handoff_preset_valid',
      sql`${t.handoffPresetMinutes} IN (15, 30, 60)`,
    ),
    check(
      'channel_connections_lifecycle_timestamps',
      sql`(${t.lifecycle} = 'ACTIVE' AND ${t.pausedAt} IS NULL AND ${t.retiredAt} IS NULL) OR (${t.lifecycle} = 'PAUSED' AND ${t.pausedAt} IS NOT NULL AND ${t.retiredAt} IS NULL) OR (${t.lifecycle} = 'RETIRED' AND ${t.retiredAt} IS NOT NULL)`,
    ),
  ],
);

/** Resource scope assignments for RESOURCES-scoped connections (same-tenant FKs). */
export const channelConnectionResources = pgTable(
  'channel_connection_resources',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    resourceId: uuid('resource_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.connectionId, t.resourceId] }),
    index('channel_connection_resources_tenant_conn_idx').on(
      t.tenantId,
      t.connectionId,
    ),
    foreignKey({
      name: 'channel_connection_resources_conn_same_tenant_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'channel_connection_resources_res_same_tenant_fk',
      columns: [t.tenantId, t.resourceId],
      foreignColumns: [resources.tenantId, resources.id],
    }).onDelete('restrict'),
  ],
);

/**
 * Server-only encrypted webhook HMAC credentials per connection with bounded
 * key rotation window (ND-6A, ADR-0002). Separated from `channel_connections`
 * so portability and CRM projections never touch secret material.
 */
export const channelConnectionCredentials = pgTable(
  'channel_connection_credentials',
  {
    connectionId: uuid('connection_id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    credentialRef: text('credential_ref').notNull(),
    activeSecretEncrypted: text('active_secret_encrypted').notNull(),
    previousSecretEncrypted: text('previous_secret_encrypted'),
    previousSecretExpiresAt: timestamp('previous_secret_expires_at', {
      withTimezone: true,
    }),
    rotatedAt: timestamp('rotated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'channel_connection_credentials_conn_same_tenant_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }).onDelete('restrict'),
    check(
      'channel_connection_credentials_rotation_bounded',
      sql`${t.previousSecretEncrypted} IS NULL OR ${t.previousSecretExpiresAt} IS NOT NULL`,
    ),
  ],
);

/**
 * Scoped external sender identities (T-2, BR-CLI-01/05).
 * Phone is optional and stored only when verified by provider evidence;
 * never linked or merged by display name.
 */
export const channelExternalIdentities = pgTable(
  'channel_external_identities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    provider: channelProvider('provider').notNull().default('WAHA'),
    externalSenderId: text('external_sender_id').notNull(),
    verifiedPhoneE164: text('verified_phone_e164'),
    customerId: uuid('customer_id'),
    /** Sanitized WhatsApp name for addressing and CRM display only (BR-CLI-01). */
    displayName: text('display_name'),
    displayNameSource: channelDisplayNameSource('display_name_source'),
    /** When the name or its source last changed. Not the lookup clock. */
    displayNameUpdatedAt: timestamp('display_name_updated_at', {
      withTimezone: true,
    }),
    /** Last saved-name lookup attempt; drives the refresh selection only. */
    savedNameCheckedAt: timestamp('saved_name_checked_at', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('channel_external_identities_tenant_id_id_key').on(t.tenantId, t.id),
    unique('channel_external_identities_tenant_conn_id_key').on(
      t.tenantId,
      t.connectionId,
      t.id,
    ),
    unique('channel_external_identities_conn_sender_key').on(
      t.connectionId,
      t.externalSenderId,
    ),
    index('channel_external_identities_tenant_customer_idx').on(
      t.tenantId,
      t.customerId,
    ),
    foreignKey({
      name: 'channel_external_identities_conn_same_tenant_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'channel_external_identities_customer_same_tenant_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }).onDelete('restrict'),
    check(
      'channel_external_identities_sender_not_blank',
      sql`length(trim(${t.externalSenderId})) > 0`,
    ),
    check(
      'channel_external_identities_phone_e164',
      sql`${t.verifiedPhoneE164} IS NULL OR ${t.verifiedPhoneE164} ~ '^[+][1-9][0-9]{1,14}$'`,
    ),
    check(
      'channel_external_identities_display_name_valid',
      sql`(${t.displayName} IS NULL AND ${t.displayNameSource} IS NULL) OR (${t.displayName} IS NOT NULL AND ${t.displayNameSource} IS NOT NULL AND length(trim(${t.displayName})) > 0 AND length(${t.displayName}) <= 80)`,
    ),
  ],
);

/**
 * Contacts this connection has confirmably written to (BR-CH-12): the evidence
 * that separates a "first contact" from a known one when the provider caps new
 * contacts. Written only from an accepted API submission or a confirmed native
 * reply; never inferred from inbound traffic, CRM membership or another number.
 */
export const connectionReplyContacts = pgTable(
  'connection_reply_contacts',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    externalIdentityId: uuid('external_identity_id').notNull(),
    /** Earliest confirmed outbound instant. */
    firstOutboundAt: timestamp('first_outbound_at', {
      withTimezone: true,
    }).notNull(),
    /** `ACCEPTED_SEND`, `NATIVE_REPLY` or the one-off `BACKFILL_*` variants. */
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.connectionId, t.externalIdentityId] }),
    index('connection_reply_contacts_tenant_conn_idx').on(
      t.tenantId,
      t.connectionId,
    ),
    foreignKey({
      name: 'connection_reply_contacts_identity_same_conn_fk',
      columns: [t.tenantId, t.connectionId, t.externalIdentityId],
      foreignColumns: [
        channelExternalIdentities.tenantId,
        channelExternalIdentities.connectionId,
        channelExternalIdentities.id,
      ],
    }).onDelete('restrict'),
    check(
      'connection_reply_contacts_source_valid',
      sql`${t.source} IN ('ACCEPTED_SEND', 'NATIVE_REPLY', 'BACKFILL_ACCEPTED', 'BACKFILL_NATIVE')`,
    ),
  ],
);

/**
 * Conversations keyed by (connection_id, external_sender_id) with independent
 * handoff, ambiguity suspension, routing revision and batching state (MSG-05/06/07).
 */
export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    externalIdentityId: uuid('external_identity_id').notNull(),
    externalSenderId: text('external_sender_id').notNull(),
    customerId: uuid('customer_id'),
    controlMode: conversationControlMode('control_mode')
      .notNull()
      .default('AI'),
    handoffKind: conversationHandoffKind('handoff_kind')
      .notNull()
      .default('NONE'),
    handoffExpiresAt: timestamp('handoff_expires_at', { withTimezone: true }),
    handoffGeneration: integer('handoff_generation').notNull().default(0),
    takenOverByMembershipId: uuid('taken_over_by_membership_id'),
    lastHumanReplyAt: timestamp('last_human_reply_at', { withTimezone: true }),
    lastHandbackAt: timestamp('last_handback_at', { withTimezone: true }),
    ambiguitySuspended: boolean('ambiguity_suspended').notNull().default(false),
    ambiguitySuspendedAt: timestamp('ambiguity_suspended_at', {
      withTimezone: true,
    }),
    ambiguityReason: text('ambiguity_reason'),
    escalationReason: text('escalation_reason'),
    escalationSummary: text('escalation_summary'),
    controlRevision: integer('control_revision').notNull().default(1),
    inboundGeneration: integer('inbound_generation').notNull().default(0),
    groupJobId: uuid('group_job_id'),
    aiReturnJobId: uuid('ai_return_job_id'),
    activeBatchId: uuid('active_batch_id'),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('conversations_tenant_id_id_key').on(t.tenantId, t.id),
    unique('conversations_tenant_conn_id_key').on(
      t.tenantId,
      t.connectionId,
      t.id,
    ),
    unique('conversations_conn_sender_key').on(
      t.connectionId,
      t.externalSenderId,
    ),
    index('conversations_tenant_last_msg_idx').on(
      t.tenantId,
      t.lastMessageAt,
      t.id,
    ),
    index('conversations_tenant_conn_idx').on(t.tenantId, t.connectionId),
    foreignKey({
      name: 'conversations_conn_same_tenant_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversations_identity_same_tenant_fk',
      columns: [t.tenantId, t.externalIdentityId],
      foreignColumns: [
        channelExternalIdentities.tenantId,
        channelExternalIdentities.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversations_customer_same_tenant_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversations_takeover_member_same_tenant_fk',
      columns: [t.tenantId, t.takenOverByMembershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('restrict'),
    check(
      'conversations_handoff_state_consistent',
      sql`(${t.controlMode} = 'AI' AND ${t.handoffKind} = 'NONE' AND ${t.handoffExpiresAt} IS NULL) OR (${t.controlMode} = 'HUMAN' AND ${t.handoffKind} = 'TIMED' AND ${t.handoffExpiresAt} IS NOT NULL) OR (${t.controlMode} = 'HUMAN' AND ${t.handoffKind} = 'INDEFINITE' AND ${t.handoffExpiresAt} IS NULL)`,
    ),
    check(
      'conversations_ambiguity_consistent',
      sql`(${t.ambiguitySuspended} = false AND ${t.ambiguitySuspendedAt} IS NULL) OR (${t.ambiguitySuspended} = true AND ${t.ambiguitySuspendedAt} IS NOT NULL)`,
    ),
    check(
      'conversations_revisions_nonnegative',
      sql`${t.controlRevision} >= 1 AND ${t.handoffGeneration} >= 0 AND ${t.inboundGeneration} >= 0`,
    ),
  ],
);

/** Durable 5s-grouped conversation batches for LangGraph execution (MSG-05/07). */
export const conversationBatches = pgTable(
  'conversation_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    inboundGeneration: integer('inbound_generation').notNull(),
    controlRevision: text('control_revision').notNull(),
    messageIds: jsonb('message_ids').$type<string[]>().notNull(),
    status: conversationBatchStatus('status').notNull().default('READY'),
    claimId: uuid('claim_id'),
    draftId: uuid('draft_id'),
    draftText: text('draft_text'),
    summaryId: uuid('summary_id'),
    failureCode: text('failure_code'),
    /** Runtime budget; unset until the first claim (design msg-waha §B). */
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    /** First claim. A recovered run keeps it, with its original budget. */
    startedAt: timestamp('started_at', { withTimezone: true }),
    /** Set when the batch was admitted by the reply queue of its number. */
    admissionId: uuid('admission_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('conversation_batches_tenant_id_id_key').on(t.tenantId, t.id),
    unique('conversation_batches_conv_gen_key').on(
      t.conversationId,
      t.inboundGeneration,
    ),
    unique('conversation_batches_tenant_conv_id_key').on(
      t.tenantId,
      t.conversationId,
      t.id,
    ),
    index('conversation_batches_tenant_conv_status_idx').on(
      t.tenantId,
      t.conversationId,
      t.status,
    ),
    foreignKey({
      name: 'conversation_batches_conn_same_tenant_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversation_batches_conv_same_tenant_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('restrict'),
  ],
);

/**
 * Prepared reply drafts and handoff summaries (AGT-02 I11), independent of the
 * agent checkpoint saver. One immutable row per attempt key: a replay reads it
 * back and never overwrites it.
 */
export const conversationArtifacts = pgTable(
  'conversation_artifacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    conversationId: uuid('conversation_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    kind: conversationArtifactKind('kind').notNull(),
    controlRevision: text('control_revision').notNull(),
    batchFingerprint: text('batch_fingerprint').notNull(),
    content: text('content').notNull(),
    /** Validity reference of an offer or confirmation draft. */
    validity: jsonb('validity'),
    /** Null on summaries and on drafts prepared before paced sends. */
    replyPurpose: text('reply_purpose'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'conversation_artifacts_reply_purpose_valid',
      sql`${t.replyPurpose} IS NULL OR ${t.replyPurpose} IN ('CONVERSATIONAL', 'OFFER', 'CONFIRMATION', 'RESULT')`,
    ),
    unique('conversation_artifacts_tenant_conv_batch_id_key').on(
      t.tenantId,
      t.conversationId,
      t.batchId,
      t.id,
    ),
    unique('conversation_artifacts_attempt_key').on(
      t.tenantId,
      t.conversationId,
      t.batchId,
      t.kind,
      t.controlRevision,
    ),
    foreignKey({
      name: 'conversation_artifacts_batch_same_conv_fk',
      columns: [t.tenantId, t.conversationId, t.batchId],
      foreignColumns: [
        conversationBatches.tenantId,
        conversationBatches.conversationId,
        conversationBatches.id,
      ],
    }).onDelete('restrict'),
    check(
      'conversation_artifacts_content_bounded',
      sql`length(trim(${t.content})) > 0 AND length(${t.content}) <= 4096`,
    ),
  ],
);

/** Persisted inbound and outbound conversation messages (MSG-05/06/07). */
export const messages = pgTable(
  'messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    direction: messageDirection('direction').notNull(),
    authorKind: messageAuthorKind('author_kind').notNull(),
    technicalOrigin: text('technical_origin').notNull(),
    authorshipEvidence: text('authorship_evidence').notNull(),
    authorMembershipId: uuid('author_membership_id'),
    providerMessageId: text('provider_message_id'),
    quotedProviderMessageId: text('quoted_provider_message_id'),
    contentKind: messageContentKind('content_kind').notNull(),
    body: text('body'),
    mediaRef: text('media_ref'),
    declaredMimeType: text('declared_mime_type'),
    providerContentType: text('provider_content_type'),
    providerSentAt: timestamp('provider_sent_at', { withTimezone: true }),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    timelinessInstant: timestamp('timeliness_instant', {
      withTimezone: true,
    }).notNull(),
    timelinessBasis: timelinessBasis('timeliness_basis').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    eligibleForAi: boolean('eligible_for_ai').notNull().default(false),
    batchId: uuid('batch_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('messages_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('messages_conn_provider_msg_key')
      .on(t.connectionId, t.providerMessageId)
      .where(sql`${t.providerMessageId} IS NOT NULL`),
    index('messages_tenant_conv_occurred_idx').on(
      t.tenantId,
      t.conversationId,
      t.occurredAt,
      t.id,
    ),
    index('messages_conv_unbatched_idx')
      .on(t.tenantId, t.conversationId, t.occurredAt)
      .where(sql`${t.eligibleForAi} = true AND ${t.batchId} IS NULL`),
    foreignKey({
      name: 'messages_conn_same_tenant_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'messages_conv_same_tenant_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'messages_author_member_same_tenant_fk',
      columns: [t.tenantId, t.authorMembershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'messages_batch_same_tenant_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [conversationBatches.tenantId, conversationBatches.id],
    }).onDelete('restrict'),
  ],
);

/**
 * Outbound conversational dispatch attempts (MSG-05/06/07, ADR-0003).
 * Keeps suppression decisions strictly separate from transport outcomes,
 * enforces one submission per attemptId, and supports uncertain reconciliation.
 */
export const outboundDispatches = pgTable(
  'outbound_dispatches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    messageId: uuid('message_id'),
    batchId: uuid('batch_id'),
    sourceKind: outboundSourceKind('source_kind').notNull(),
    authorMembershipId: uuid('author_membership_id'),
    recipientExternalId: text('recipient_external_id').notNull(),
    body: text('body').notNull(),
    attemptId: uuid('attempt_id').notNull().unique(),
    correlationRef: uuid('correlation_ref').notNull().unique(),
    authorizationRevision: text('authorization_revision').notNull(),
    dispatchStatus: outboundDispatchStatus('dispatch_status')
      .notNull()
      .default('PENDING_SEND'),
    suppressionReason: text('suppression_reason'),
    rejectionCode: text('rejection_code'),
    providerMessageId: text('provider_message_id'),
    needsAttention: boolean('needs_attention').notNull().default(false),
    deliveryContradiction: boolean('delivery_contradiction')
      .notNull()
      .default(false),
    idempotencyKey: text('idempotency_key'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    lastStatusAt: timestamp('last_status_at', { withTimezone: true }),
    /** Counts paced reschedules; a job of an older generation does nothing. */
    sendGeneration: integer('send_generation').notNull().default(0),
    /** Earliest send set at preparation (typing minimum). */
    notBefore: timestamp('not_before', { withTimezone: true }),
    /** Null outside paced AI replies. */
    replyPurpose: text('reply_purpose'),
    /** What must still hold for an offer or confirmation to be sent. */
    validityRef: jsonb('validity_ref'),
    /** Time from the claim of the turn to the prepared reply. */
    generationMs: integer('generation_ms'),
    /** Similar-reply check, done once at the first otherwise eligible send. */
    similarityCheckedAt: timestamp('similarity_checked_at', {
      withTimezone: true,
    }),
    /** Extra wait sampled by that check; zero is a negative check. */
    extraDelayMs: integer('extra_delay_ms'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'outbound_dispatches_reply_purpose_valid',
      sql`${t.replyPurpose} IS NULL OR ${t.replyPurpose} IN ('CONVERSATIONAL', 'OFFER', 'CONFIRMATION', 'RESULT', 'HANDOFF_CLOSING')`,
    ),
    check(
      'outbound_dispatches_send_counters',
      sql`${t.sendGeneration} >= 0 AND (${t.generationMs} IS NULL OR ${t.generationMs} >= 0)`,
    ),
    check(
      'outbound_dispatches_similarity_valid',
      sql`(${t.similarityCheckedAt} IS NULL) = (${t.extraDelayMs} IS NULL) AND (${t.extraDelayMs} IS NULL OR ${t.extraDelayMs} >= 0)`,
    ),
    unique('outbound_dispatches_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('outbound_dispatches_conn_provider_msg_key')
      .on(t.connectionId, t.providerMessageId)
      .where(sql`${t.providerMessageId} IS NOT NULL`),
    uniqueIndex('outbound_dispatches_idempotency_key')
      .on(t.tenantId, t.conversationId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    index('outbound_dispatches_tenant_conv_idx').on(
      t.tenantId,
      t.conversationId,
      t.createdAt,
    ),
    index('outbound_dispatches_recent_replies_idx')
      .on(t.tenantId, t.connectionId, t.submittedAt)
      .where(
        sql`${t.sourceKind} = 'AI_REPLY' AND ${t.dispatchStatus} IN ('ACCEPTED', 'DELIVERED', 'READ')`,
      ),
    index('outbound_dispatches_status_idx').on(
      t.tenantId,
      t.dispatchStatus,
      t.updatedAt,
    ),
    foreignKey({
      name: 'outbound_dispatches_conn_same_tenant_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'outbound_dispatches_conv_same_tenant_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [conversations.tenantId, conversations.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'outbound_dispatches_msg_same_tenant_fk',
      columns: [t.tenantId, t.messageId],
      foreignColumns: [messages.tenantId, messages.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'outbound_dispatches_batch_same_tenant_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [conversationBatches.tenantId, conversationBatches.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'outbound_dispatches_author_same_tenant_fk',
      columns: [t.tenantId, t.authorMembershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('restrict'),
    check(
      'outbound_dispatches_suppression_reason_required',
      sql`${t.dispatchStatus} <> 'SUPPRESSED' OR ${t.suppressionReason} IS NOT NULL`,
    ),
    check(
      'outbound_dispatches_source_author_consistent',
      sql`(${t.sourceKind} = 'CRM_MANUAL' AND ${t.authorMembershipId} IS NOT NULL) OR (${t.sourceKind} = 'AI_REPLY' AND ${t.authorMembershipId} IS NULL)`,
    ),
  ],
);

/**
 * Serialization point of a number's reply queue (design msg-waha §B). Locked
 * LAST by every admission; rolling usage lives in `connection_reply_activity`.
 */
export const connectionPacing = pgTable(
  'connection_pacing',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    /** Monotonic; a wake job with an older generation does nothing. */
    wakeGeneration: integer('wake_generation').notNull().default(0),
    wakeDueAt: timestamp('wake_due_at', { withTimezone: true }),
    /** Known contacts admitted since the last new one. */
    knownStreak: integer('known_streak').notNull().default(0),
    nextStartAt: timestamp('next_start_at', { withTimezone: true }),
    /** Spacing of actual submissions; written by the send reservation. */
    nextSendAt: timestamp('next_send_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.connectionId] }),
    foreignKey({
      name: 'connection_pacing_conn_same_tenant_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }).onDelete('restrict'),
    check(
      'connection_pacing_counters',
      sql`${t.wakeGeneration} >= 0 AND ${t.knownStreak} >= 0`,
    ),
  ],
);

/**
 * Conversations waiting for their turn before the AI starts (BR-AGT-07). Their
 * messages stay eligible and unbatched; admission or a person's intervention
 * removes the row.
 */
export const conversationReplyWaits = pgTable(
  'conversation_reply_waits',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    /** Queue position; never moved by later messages. */
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull(),
    inboundGeneration: integer('inbound_generation').notNull(),
    controlRevision: text('control_revision').notNull(),
    quietUntil: timestamp('quiet_until', { withTimezone: true }).notNull(),
    /** Earliest live hold or confirmation expiry; a hint, never a permission. */
    urgentUntil: timestamp('urgent_until', { withTimezone: true }),
    regenerationPriority: boolean('regeneration_priority')
      .notNull()
      .default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('conversation_reply_waits_conversation_key').on(
      t.tenantId,
      t.connectionId,
      t.conversationId,
    ),
    index('conversation_reply_waits_queue_idx').on(
      t.tenantId,
      t.connectionId,
      t.queuedAt,
      t.id,
    ),
    index('conversation_reply_waits_due_idx').on(
      t.tenantId,
      t.connectionId,
      t.quietUntil,
    ),
    foreignKey({
      name: 'conversation_reply_waits_conv_same_conn_fk',
      columns: [t.tenantId, t.connectionId, t.conversationId],
      foreignColumns: [
        conversations.tenantId,
        conversations.connectionId,
        conversations.id,
      ],
    }).onDelete('restrict'),
  ],
);

/**
 * Rolling pacing usage of a number: admissions (and, later, submissions and
 * native replies). Holds no message body and no phone number.
 */
export const connectionReplyActivity = pgTable(
  'connection_reply_activity',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    connectionId: uuid('connection_id').notNull(),
    externalIdentityId: uuid('external_identity_id').notNull(),
    /** `ADMISSION`, `SUBMISSION` or `NATIVE`. */
    kind: text('kind').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    firstContact: boolean('first_contact').notNull(),
    /** Started within the immediate allowance rather than after a gap. */
    immediate: boolean('immediate').notNull().default(false),
    /** Spacing sampled for the contact just served. */
    gapMs: integer('gap_ms').notNull(),
    /** Position of the wait, to restore it if the admission is abandoned. */
    queuedAt: timestamp('queued_at', { withTimezone: true }),
    outcome: text('outcome'),
    batchId: uuid('batch_id'),
    dispatchId: uuid('dispatch_id'),
    attemptId: uuid('attempt_id'),
    providerMessageId: text('provider_message_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('connection_reply_activity_window_idx').on(
      t.tenantId,
      t.connectionId,
      t.occurredAt,
    ),
    index('connection_reply_activity_identity_idx').on(
      t.tenantId,
      t.connectionId,
      t.externalIdentityId,
    ),
    uniqueIndex('connection_reply_activity_admission_key')
      .on(t.batchId)
      .where(sql`${t.kind} = 'ADMISSION'`),
    uniqueIndex('connection_reply_activity_submission_key')
      .on(t.attemptId)
      .where(sql`${t.kind} = 'SUBMISSION'`),
    uniqueIndex('connection_reply_activity_native_key')
      .on(t.connectionId, t.providerMessageId)
      .where(sql`${t.kind} = 'NATIVE'`),
    foreignKey({
      name: 'connection_reply_activity_identity_same_conn_fk',
      columns: [t.tenantId, t.connectionId, t.externalIdentityId],
      foreignColumns: [
        channelExternalIdentities.tenantId,
        channelExternalIdentities.connectionId,
        channelExternalIdentities.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'connection_reply_activity_batch_same_tenant_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [conversationBatches.tenantId, conversationBatches.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'connection_reply_activity_dispatch_same_tenant_fk',
      columns: [t.tenantId, t.dispatchId],
      foreignColumns: [outboundDispatches.tenantId, outboundDispatches.id],
    }).onDelete('restrict'),
    check(
      'connection_reply_activity_valid',
      sql`${t.kind} IN ('ADMISSION', 'SUBMISSION', 'NATIVE') AND ${t.gapMs} >= 0`,
    ),
  ],
);
