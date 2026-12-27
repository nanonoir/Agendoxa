// Durable state of the per-number reply queue (design msg-waha §B). Every
// method is tenant-scoped except the owner-level reconciliation lists, which
// return identifiers only and are re-verified inside a tenant transaction.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { ConfirmationAction } from '../../contracts/confirmation-reply.js';
import type { PacingContact, PacingStart } from './reply-pacing-policy.port.js';

export const REPLY_QUEUE_REPOSITORY = Symbol('REPLY_QUEUE_REPOSITORY');

export interface ReplyWaitRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly queuedAt: Date;
  readonly inboundGeneration: number;
  readonly controlRevision: string;
  readonly quietUntil: Date;
}

/** A waiting conversation that is not busy and whose grouping is current. */
export interface QueuedReply {
  readonly id: string;
  readonly conversationId: string;
  readonly externalIdentityId: string;
  readonly customerId: string | null;
  readonly queuedAt: Date;
  readonly quietUntil: Date;
  readonly urgentUntil: Date | null;
  readonly regeneration: boolean;
  readonly known: boolean;
  /** Ambiguity suspension: its reply is suppressed, so nothing is ever sent. */
  readonly suspended: boolean;
}

export interface QueueConnectionState {
  readonly lifecycle: 'ACTIVE' | 'PAUSED' | 'RETIRED';
  readonly status: string;
  readonly aiEnabled: boolean;
  readonly restricted: boolean;
  readonly newContactsCapped: boolean;
  readonly slowStartUntil: Date | null;
}

export interface PacingRecord {
  readonly wakeGeneration: number;
  readonly wakeDueAt: Date | null;
  readonly knownStreak: number;
  readonly nextSendAt: Date | null;
}

export interface DueDispatch {
  readonly tenantId: string;
  readonly dispatchId: string;
}

/** A send that counts for spacing and for the first-contact ceiling. */
export interface ReplySendActivity {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly externalIdentityId: string;
  readonly kind: 'SUBMISSION' | 'NATIVE';
  readonly occurredAt: Date;
  readonly firstContact: boolean;
  readonly gapMs: number;
  readonly batchId?: string | null;
  readonly dispatchId?: string;
  readonly attemptId?: string;
  readonly providerMessageId?: string;
}

export interface ConnectionRef {
  readonly tenantId: string;
  readonly connectionId: string;
}

export interface ReplyQueueRepository {
  /** Inserts a wait or refreshes it; the queue position never moves back. */
  upsertWait(
    scope: TransactionScope,
    input: ConnectionRef & {
      readonly conversationId: string;
      readonly queuedAt: Date;
      readonly inboundGeneration: number;
      readonly controlRevision: string;
      readonly quietUntil: Date;
      /** Serve before the ordinary backlog; never cleared by a later upsert. */
      readonly regeneration?: boolean;
      readonly now: Date;
    },
  ): Promise<void>;
  findWaitForUpdate(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    conversationId: string,
  ): Promise<ReplyWaitRecord | null>;
  deleteWait(
    scope: TransactionScope,
    tenantId: string,
    waitId: string,
  ): Promise<void>;
  hasWaits(scope: TransactionScope, ref: ConnectionRef): Promise<boolean>;
  listQueued(
    scope: TransactionScope,
    ref: ConnectionRef,
  ): Promise<QueuedReply[]>;
  /** Stores the urgency hint of every listed conversation (null clears it). */
  setUrgency(
    scope: TransactionScope,
    ref: ConnectionRef,
    hints: ReadonlyMap<string, Date | null>,
  ): Promise<void>;
  /** Earliest live confirmation presented to each conversation. */
  listPendingConfirmationExpiries(
    scope: TransactionScope,
    tenantId: string,
    conversationIds: readonly string[],
    now: Date,
  ): Promise<ReadonlyMap<string, Date>>;
  readConnectionState(
    scope: TransactionScope,
    ref: ConnectionRef,
    lock?: 'share',
  ): Promise<QueueConnectionState | null>;
  /** Creates the pacing row if needed and locks it. Lock it LAST. */
  lockPacing(
    scope: TransactionScope,
    ref: ConnectionRef,
    now: Date,
  ): Promise<PacingRecord>;
  readPacing(
    scope: TransactionScope,
    ref: ConnectionRef,
  ): Promise<PacingRecord | null>;
  updatePacing(
    scope: TransactionScope,
    ref: ConnectionRef,
    patch: {
      readonly wakeGeneration?: number;
      readonly wakeDueAt?: Date | null;
      readonly knownStreak?: number;
      readonly nextStartAt?: Date;
      readonly nextSendAt?: Date;
      readonly now: Date;
    },
  ): Promise<void>;
  listStarts(
    scope: TransactionScope,
    ref: ConnectionRef,
    since: Date,
  ): Promise<PacingStart[]>;
  recordAdmission(
    scope: TransactionScope,
    input: ConnectionRef & {
      readonly externalIdentityId: string;
      readonly batchId: string;
      readonly occurredAt: Date;
      readonly firstContact: boolean;
      readonly immediate: boolean;
      readonly gapMs: number;
      readonly queuedAt: Date;
    },
  ): Promise<void>;
  /** Releases the capacity of an admission that never generated anything. */
  deleteAdmission(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
  ): Promise<{ readonly queuedAt: Date | null } | null>;
  /** Returns a never-started batch's messages to the unbatched state. */
  dissolveBatch(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
  ): Promise<void>;

  /** First contacts actually sent since then; rejected ones do not count. */
  listFirstContactSends(
    scope: TransactionScope,
    ref: ConnectionRef,
    since: Date,
  ): Promise<PacingContact[]>;
  /** False when this attempt or native message was already recorded. */
  recordSend(
    scope: TransactionScope,
    input: ReplySendActivity,
  ): Promise<boolean>;
  /** Proven not sent: the attempt releases its first-contact use. */
  markSendRejected(
    scope: TransactionScope,
    tenantId: string,
    attemptId: string,
  ): Promise<void>;
  /** The presented challenge, only while it can still be answered. */
  findLiveConfirmation(
    scope: TransactionScope,
    tenantId: string,
    confirmationId: string,
    now: Date,
  ): Promise<{ readonly action: ConfirmationAction } | null>;
  /**
   * Unsent paced replies that are overdue on a number able to send: their job
   * was lost or a restriction held them.
   */
  listDueDispatches(before: Date, limit?: number): Promise<DueDispatch[]>;
  /** Numbers with waits whose wake is absent or overdue. */
  listStalledQueues(
    overdueBefore: Date,
    limit?: number,
  ): Promise<ConnectionRef[]>;
  /**
   * `READY` batches left without a live job: never started ones, and recovered
   * ones on a number that is not restricted.
   */
  listUnclaimedReadyBatches(
    updatedBefore: Date,
    limit?: number,
  ): Promise<
    ReadonlyArray<{ readonly tenantId: string; readonly batchId: string }>
  >;
}
