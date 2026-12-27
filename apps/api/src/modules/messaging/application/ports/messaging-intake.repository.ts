// Outbound persistence port for durable intake, batching, delivery correlation,
// outbound dispatches, and restart reconciliation (MSG-05/07).
// Plain TypeScript only: zero NestJS or Drizzle imports.

import type {
  ReplyPurpose,
  ReplyValidity,
} from '../../contracts/reply-validity.js';
import type {
  ChannelConnectionStatus,
  ChannelLifecycle,
  ConversationControlMode,
  ConversationHandoffKind,
  HandoffPresetMinutes,
  MessageAuthorKind,
  MessageContentKind,
  MessageDirection,
  OutboundDispatchStatus,
} from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type {
  DeliveryState,
  FailureEvidence,
} from './messaging-transport.port.js';

export interface ConversationRowState {
  readonly id: string;
  readonly tenantId: string;
  readonly connectionId: string;
  readonly externalIdentityId: string;
  readonly externalSenderId: string;
  readonly customerId: string | null;
  readonly controlMode: ConversationControlMode;
  readonly handoffKind: ConversationHandoffKind;
  readonly handoffExpiresAt: Date | null;
  readonly handoffGeneration: number;
  readonly takenOverByMembershipId: string | null;
  readonly lastHumanReplyAt: Date | null;
  readonly lastHandbackAt: Date | null;
  readonly ambiguitySuspended: boolean;
  readonly ambiguitySuspendedAt: Date | null;
  readonly ambiguityReason: string | null;
  readonly escalationReason: string | null;
  readonly escalationSummary: string | null;
  readonly controlRevision: number;
  readonly inboundGeneration: number;
  readonly groupJobId: string | null;
  readonly aiReturnJobId: string | null;
  readonly activeBatchId: string | null;
  readonly lastMessageAt: Date | null;
}

export interface TenantAiState {
  readonly aiEnabled: boolean;
  readonly aiDisabledUntil: Date | null;
}

export interface PersistedMessageRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly direction: MessageDirection;
  readonly authorKind: MessageAuthorKind;
  readonly providerMessageId: string | null;
  readonly occurredAt: Date;
  readonly receivedAt: Date;
}

export type InsertMessageOutcome =
  | { readonly kind: 'stored'; readonly message: PersistedMessageRecord }
  | { readonly kind: 'duplicate'; readonly messageId: string };

export interface ConversationBatchRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly inboundGeneration: number;
  readonly controlRevision: string;
  readonly messageIds: readonly string[];
  readonly status:
    'READY' | 'RUNNING' | 'COMPLETED' | 'SUPERSEDED' | 'HANDED_OFF' | 'FAILED';
  readonly claimId: string | null;
  readonly draftId: string | null;
  readonly draftText: string | null;
  readonly summaryId: string | null;
  readonly failureCode: string | null;
  /** Unset until the first claim starts the runtime budget. */
  readonly deadlineAt: Date | null;
  readonly startedAt: Date | null;
  /** Set when the reply queue of the number admitted this turn. */
  readonly admissionId: string | null;
}

export interface OutboundDispatchRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly batchId: string | null;
  readonly sourceKind: 'AI_REPLY' | 'CRM_MANUAL';
  readonly authorMembershipId: string | null;
  readonly recipientExternalId: string;
  readonly body: string;
  readonly attemptId: string;
  readonly correlationRef: string;
  readonly authorizationRevision: string;
  readonly dispatchStatus: OutboundDispatchStatus;
  readonly suppressionReason: string | null;
  readonly rejectionCode: string | null;
  readonly providerMessageId: string | null;
  readonly needsAttention: boolean;
  readonly deliveryContradiction: boolean;
  readonly idempotencyKey: string | null;
  readonly submittedAt: Date | null;
  readonly lastStatusAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** Paced reschedules so far; identifies the current send job. */
  readonly sendGeneration: number;
  readonly notBefore: Date | null;
  /** Null outside paced AI replies. */
  readonly replyPurpose: ReplyPurpose | null;
  readonly validityRef: ReplyValidity | null;
  /** Set once by the similar-reply check of a paced automatic reply. */
  readonly similarityCheckedAt: Date | null;
  readonly extraDelayMs: number | null;
}

/** Paced send decision taken inside the claim transaction. */
export type SubmissionGate = (input: {
  readonly dispatch: OutboundDispatchRecord;
  readonly conversation: ConversationRowState;
}) => Promise<
  | { readonly kind: 'send' }
  | { readonly kind: 'defer' }
  | {
      readonly kind: 'suppress';
      readonly reason: string;
      /** Nothing else will answer the customer: a person must look. */
      readonly needsAttention?: boolean;
    }
>;

export type ClaimDispatchResult =
  | {
      readonly kind: 'ready_to_submit';
      readonly dispatch: OutboundDispatchRecord;
      readonly providerInstanceKey: string;
    }
  | {
      readonly kind: 'suppressed';
      readonly dispatch: OutboundDispatchRecord;
      readonly reason: string;
    }
  | {
      readonly kind: 'already_terminal_or_inflight';
      readonly dispatch: OutboundDispatchRecord;
    }
  | {
      readonly kind: 'blocked_manual';
      readonly reason:
        | 'connection_paused'
        | 'connection_retired'
        | 'connection_not_ready'
        | 'connection_restricted'
        | 'new_contacts_capped';
    }
  /** Stays `PENDING_SEND`: too early, or the number is restricted. */
  | {
      readonly kind: 'deferred';
      readonly dispatch: OutboundDispatchRecord;
    }
  | { readonly kind: 'not_found' };

export interface DueRecoveryTarget {
  readonly tenantId: string;
  readonly dispatchId: string;
}

export interface DueConversationGroupTarget {
  readonly tenantId: string;
  readonly conversationId: string;
  readonly inboundGeneration: number;
  readonly dueAt: Date;
}

export interface DueHandoffExpiryTarget {
  readonly tenantId: string;
  readonly conversationId: string;
  readonly handoffGeneration: number;
  readonly dueAt: Date;
}

export interface DueBatchRecoveryTarget {
  readonly tenantId: string;
  readonly conversationId: string;
  readonly batchId: string;
  readonly claimId: string | null;
}

export interface MessagingIntakeRepository {
  readTenantAiState(
    scope: TransactionScope,
    tenantId: string,
  ): Promise<TenantAiState>;

  updateTenantAiEnabled(
    scope: TransactionScope,
    tenantId: string,
    enabled: boolean,
    now: Date,
  ): Promise<TenantAiState>;

  findConversationBySenderForUpdate(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    externalSenderId: string,
  ): Promise<ConversationRowState | null>;

  findOrCreateConversationForUpdate(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly externalIdentityId: string;
      readonly externalSenderId: string;
      readonly customerId: string | null;
      readonly now: Date;
    },
  ): Promise<ConversationRowState>;

  findConversationForUpdate(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
  ): Promise<ConversationRowState | null>;

  findOutboundDispatchByProviderMessageId(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    providerMessageId: string,
  ): Promise<OutboundDispatchRecord | null>;

  findMessageIdByProviderMessageId(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    providerMessageId: string,
  ): Promise<string | null>;

  /**
   * Provider IDs of the conversation's inbound messages received up to the
   * latest of `messageIds`, including earlier ones that were never batched.
   * Newest first, at most 50.
   */
  listInboundProviderMessageIds(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    messageIds: readonly string[],
  ): Promise<string[]>;

  /** Same as above, up to now: the conversation's latest inbound messages. */
  listLatestInboundProviderMessageIds(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
  ): Promise<string[]>;

  insertMessage(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly conversationId: string;
      readonly direction: MessageDirection;
      readonly authorKind: MessageAuthorKind;
      readonly technicalOrigin: string;
      readonly authorshipEvidence: string;
      readonly authorMembershipId?: string | null;
      readonly providerMessageId?: string | null;
      readonly quotedProviderMessageId?: string | null;
      readonly contentKind: MessageContentKind;
      readonly body?: string | null;
      readonly mediaRef?: string | null;
      readonly declaredMimeType?: string | null;
      readonly providerContentType?: string | null;
      readonly providerSentAt?: Date | null;
      readonly receivedAt: Date;
      readonly timelinessInstant: Date;
      readonly timelinessBasis: 'PROVIDER_SENT_AT' | 'RECEIVED_AT';
      readonly occurredAt: Date;
      readonly eligibleForAi: boolean;
    },
  ): Promise<InsertMessageOutcome>;

  updateConversationState(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    patch: {
      readonly customerId?: string | null;
      readonly controlMode?: ConversationControlMode;
      readonly handoffKind?: ConversationHandoffKind;
      readonly handoffExpiresAt?: Date | null;
      readonly handoffGeneration?: number;
      readonly takenOverByMembershipId?: string | null;
      readonly lastHumanReplyAt?: Date | null;
      readonly lastHandbackAt?: Date | null;
      readonly ambiguitySuspended?: boolean;
      readonly ambiguitySuspendedAt?: Date | null;
      readonly ambiguityReason?: string | null;
      readonly escalationReason?: string | null;
      readonly escalationSummary?: string | null;
      readonly controlRevision?: number;
      readonly inboundGeneration?: number;
      readonly groupJobId?: string | null;
      readonly aiReturnJobId?: string | null;
      readonly activeBatchId?: string | null;
      readonly lastMessageAt?: Date | null;
      readonly now: Date;
    },
  ): Promise<ConversationRowState>;

  /**
   * Atomically groups all unbatched `eligibleForAi = true` messages for
   * `(conversationId, expectedGeneration)` into a `conversation_batches` row.
   */
  createReadyBatchForGeneration(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly conversationId: string;
      readonly expectedGeneration: number;
      readonly controlRevision: string;
      readonly deadlineAt?: Date;
      readonly admissionId?: string;
      readonly now: Date;
    },
  ): Promise<ConversationBatchRecord | null>;

  findBatchById(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
  ): Promise<ConversationBatchRecord | null>;

  findNextReadyBatchForConversation(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
  ): Promise<ConversationBatchRecord | null>;

  /**
   * Atomically clears `eligible_for_ai = false` on unbatched messages so
   * pre-takeover / pre-pause / pre-AI-disable messages can never be swept into
   * an AI batch after handback or re-enable (ADR-0003 permanent suppression).
   */
  suppressUnbatchedEligibleMessages(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly conversationId?: string;
      readonly connectionId?: string;
    },
  ): Promise<number>;

  updateBatchStatus(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
    patch: {
      readonly status: ConversationBatchRecord['status'];
      readonly claimId?: string;
      readonly draftId?: string | null;
      readonly draftText?: string | null;
      readonly summaryId?: string | null;
      readonly failureCode?: string | null;
      readonly startedAt?: Date;
      readonly deadlineAt?: Date;
      readonly now: Date;
    },
  ): Promise<void>;

  createOutboundDispatch(
    scope: TransactionScope,
    input: {
      readonly id: string;
      readonly tenantId: string;
      readonly connectionId: string;
      readonly conversationId: string;
      readonly messageId?: string | null;
      readonly batchId?: string | null;
      readonly sourceKind: 'AI_REPLY' | 'CRM_MANUAL';
      readonly authorMembershipId?: string | null;
      readonly recipientExternalId: string;
      readonly body: string;
      readonly attemptId: string;
      readonly correlationRef: string;
      readonly authorizationRevision: string;
      readonly idempotencyKey?: string | null;
      readonly notBefore?: Date | null;
      readonly replyPurpose?: ReplyPurpose | null;
      readonly validityRef?: ReplyValidity | null;
      readonly generationMs?: number | null;
      readonly now: Date;
    },
  ): Promise<OutboundDispatchRecord>;

  findOutboundDispatchByIdempotencyKey(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    idempotencyKey: string,
  ): Promise<OutboundDispatchRecord | null>;

  findOutboundDispatchById(
    scope: TransactionScope,
    tenantId: string,
    dispatchId: string,
  ): Promise<OutboundDispatchRecord | null>;

  /**
   * TX1 (Submission linearization point): locks connection + conversation +
   * dispatch, rechecks all applicable controls, and transitions either to
   * permanent `SUPPRESSED` or to `SUBMITTING` before any external I/O.
   */
  claimDispatchForSubmission(
    scope: TransactionScope,
    tenantId: string,
    dispatchId: string,
    now: Date,
    /** Present on paced numbers only. */
    gate?: SubmissionGate,
  ): Promise<ClaimDispatchResult>;

  /** Moves the send job of a still unsent dispatch to a new generation. */
  rescheduleDispatch(
    scope: TransactionScope,
    tenantId: string,
    dispatchId: string,
    input: {
      readonly sendGeneration: number;
      readonly notBefore: Date;
      readonly now: Date;
    },
  ): Promise<void>;

  /** TX2: records the transport result after `sendText` returns. */
  recordSubmissionOutcome(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly dispatchId: string;
      readonly outcome:
        | {
            readonly kind: 'accepted';
            readonly providerMessageId: string;
            readonly acceptedAt: Date;
          }
        | {
            readonly kind: 'rejected';
            readonly rejectionCode: string;
            readonly occurredAt: Date;
          }
        | {
            readonly kind: 'unknown';
            readonly occurredAt: Date;
          }
        | {
            readonly kind: 'failed_definitive';
            readonly rejectionCode: string;
            readonly occurredAt: Date;
          };
      readonly now: Date;
    },
  ): Promise<OutboundDispatchRecord>;

  /**
   * Bumps `updatedAt` on an unresolved `UNKNOWN` recovery attempt to pace
   * retries fairly, or transitions to terminal `FAILED_UNCERTAIN` once past
   * `terminalCutoff` (never triggering blind resends).
   */
  touchUnknownDispatchRecoveryAttempt(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly dispatchId: string;
      readonly now: Date;
      readonly terminalCutoff: Date;
    },
  ): Promise<OutboundDispatchRecord | null>;

  /** Monotonically reconciles a `message.ack` or `recoverStatus` observation. */
  applyDeliveryUpdate(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly providerMessageId?: string;
      readonly dispatchId?: string;
      readonly state: DeliveryState;
      readonly failureEvidence?: FailureEvidence;
      readonly occurredAt: Date;
      readonly now: Date;
    },
  ): Promise<OutboundDispatchRecord | null>;

  /** Reads connection metadata needed inside intake/handoff transactions. */
  readConnectionRuntimeControl(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
  ): Promise<{
    readonly id: string;
    readonly providerInstanceKey: string;
    readonly lifecycle: ChannelLifecycle;
    readonly status: ChannelConnectionStatus;
    readonly aiEnabled: boolean;
    readonly handoffPresetMinutes: HandoffPresetMinutes;
    readonly ambiguitySuspensionEnabled: boolean;
    /** A provider restriction episode is open: no AI, manual, presence or new run. */
    readonly restricted: boolean;
    /** The provider capped new contacts: first contacts are blocked (BR-CH-12). */
    readonly newContactsCapped: boolean;
  } | null>;

  /**
   * Whether this connection ever confirmably wrote to the contact (accepted
   * API send or confirmed native reply). Never inferred from inbound traffic.
   */
  isReplyContactKnown(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    externalIdentityId: string,
  ): Promise<boolean>;

  /** Records first-contact evidence; keeps the earliest instant. */
  recordKnownReplyContact(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly externalIdentityId: string;
      readonly at: Date;
      readonly source: 'ACCEPTED_SEND' | 'NATIVE_REPLY';
    },
  ): Promise<void>;

  // Owner-level reconciliation queries (return IDs only; re-verified inside tenant tx).
  listStuckSubmittingDispatches(
    cutoff: Date,
    limit?: number,
  ): Promise<DueRecoveryTarget[]>;
  listUnknownDispatchesForRecovery(
    cooldownBefore: Date,
    limit?: number,
  ): Promise<DueRecoveryTarget[]>;
  listStaleRunningBatches(
    staleBefore: Date,
    limit?: number,
  ): Promise<DueBatchRecoveryTarget[]>;
  listDueHandoffExpiries(
    now: Date,
    limit?: number,
  ): Promise<DueHandoffExpiryTarget[]>;
  /**
   * With `paced`, restricted numbers are included (their backlog waits in the
   * queue) and conversations that already hold a current wait are not.
   */
  listDueUngroupedConversations(
    quietBefore: Date,
    limit?: number,
    options?: { readonly paced?: boolean },
  ): Promise<DueConversationGroupTarget[]>;
}

export const MESSAGING_INTAKE_REPOSITORY = Symbol(
  'MESSAGING_INTAKE_REPOSITORY',
);
