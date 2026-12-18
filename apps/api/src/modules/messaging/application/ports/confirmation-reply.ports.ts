// Outbound ports for confirmation evidence (AGT-02 Q3, INT-Q-03).
// Plain TypeScript only: zero NestJS or Drizzle imports.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { ConfirmationAction } from '../../contracts/confirmation-reply.js';
import type {
  OutboundDispatchRecord,
  PersistedMessageRecord,
} from './messaging-intake.repository.js';

/** A challenge the backend issued: what was asked, of whom and until when. */
export interface ConfirmationChallenge {
  readonly challengeId: string;
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterId: string;
  /** Batch whose run asked, hence the control revision it was asked under. */
  readonly batchId: string;
  readonly action: ConfirmationAction;
  /** Terms as presented to the customer. */
  readonly termsFingerprint: string;
  /** Backend-rendered text; the dispatched body must be exactly this. */
  readonly presentedText: string | null;
  readonly dispatchId: string | null;
  readonly expiresAt: Date;
  readonly consumed: boolean;
  readonly superseded: boolean;
  readonly lateAcceptanceId: string | null;
}

export interface ConfirmationChallengePort {
  findInScope(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly challengeId: string },
  ): Promise<ConfirmationChallenge | null>;
}

export interface ConfirmationRecord {
  readonly tenantId: string;
  readonly confirmationId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterId: string;
  /** Issuing batch. */
  readonly batchId: string;
  readonly action: ConfirmationAction;
  readonly termsFingerprint: string;
  readonly lateAcceptanceId: string | null;
  readonly lateNotice: string | null;
  readonly expiresAt: Date;
  readonly artifactId: string | null;
  readonly presentedText: string | null;
  readonly dispatchId: string | null;
  readonly supersededAt: Date | null;
  readonly consumedAt: Date | null;
}

export type NewConfirmationRecord = Omit<
  ConfirmationRecord,
  'artifactId' | 'presentedText' | 'dispatchId' | 'supersededAt' | 'consumedAt'
>;

export interface ConfirmationConversationKey {
  readonly tenantId: string;
  readonly conversationId: string;
}

export interface ConfirmationRepository {
  findById(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly confirmationId: string },
  ): Promise<ConfirmationRecord | null>;

  isLateAcceptanceUsed(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly lateAcceptanceId: string },
  ): Promise<boolean>;

  insert(scope: TransactionScope, record: NewConfirmationRecord): Promise<void>;

  /** Supersedes every unconsumed confirmation of the conversation. */
  supersedePending(
    scope: TransactionScope,
    key: ConfirmationConversationKey,
    at: Date,
  ): Promise<void>;

  bindPresentation(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly confirmationId: string },
    presentation: {
      readonly artifactId: string;
      readonly presentedText: string;
    },
  ): Promise<void>;

  /** The live, presented and still undispatched confirmation of a batch. */
  findUndispatched(
    scope: TransactionScope,
    key: ConfirmationConversationKey & { readonly batchId: string },
  ): Promise<ConfirmationRecord | null>;

  bindDispatch(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly confirmationId: string },
    dispatchId: string,
  ): Promise<void>;

  /** False when it was already consumed or superseded. */
  consume(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly confirmationId: string },
    consumption: {
      readonly operationId: string;
      readonly messageId: string;
      readonly at: Date;
    },
  ): Promise<boolean>;
}

export interface ConfirmationBatchMessage extends Omit<
  PersistedMessageRecord,
  'occurredAt'
> {
  readonly batchId: string | null;
  readonly contentKind: 'TEXT' | 'IMAGE' | 'PDF' | 'UNSUPPORTED';
  readonly body: string | null;
  readonly quotedProviderMessageId: string | null;
  /** Provider send time, or arrival time when the provider gave none. */
  readonly timelinessInstant: Date;
}

type DeliveredDispatch = Pick<
  OutboundDispatchRecord,
  | 'id'
  | 'tenantId'
  | 'connectionId'
  | 'conversationId'
  | 'messageId'
  | 'sourceKind'
  | 'body'
  | 'dispatchStatus'
  | 'deliveryContradiction'
  | 'providerMessageId'
  | 'submittedAt'
>;

/** A dispatch joined with the outbound message it produced. */
export interface ConfirmationChallengeDelivery {
  readonly dispatch: DeliveredDispatch;
  readonly message: Pick<
    PersistedMessageRecord,
    | 'id'
    | 'tenantId'
    | 'connectionId'
    | 'conversationId'
    | 'direction'
    | 'authorKind'
    | 'providerMessageId'
  >;
}

export interface ConfirmationEvidencePort {
  listBatchMessages(
    scope: TransactionScope,
    key: ConfirmationConversationKey & { readonly batchId: string },
  ): Promise<readonly ConfirmationBatchMessage[]>;

  findDelivery(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly dispatchId: string },
  ): Promise<ConfirmationChallengeDelivery | null>;

  /**
   * True when anything else was said in the conversation, by anyone, between
   * the challenge being sent and the reply. Either clock counts, and so does a
   * send whose outcome is unknown.
   */
  hasInterveningMessage(
    scope: TransactionScope,
    key: ConfirmationConversationKey & {
      readonly challengeDispatchId: string;
      readonly challengeMessageId: string;
      readonly challengeSentAt: Date;
      readonly replyMessageId: string;
      /** Every message of the replying batch; none of them intervenes. */
      readonly replyMessageIds?: readonly string[];
      readonly replySentAt: Date;
      readonly replyReceivedAt: Date;
    },
  ): Promise<boolean>;

  listBatchReplyDispatches(
    scope: TransactionScope,
    key: ConfirmationConversationKey & { readonly batchId: string },
  ): Promise<readonly DeliveredDispatch[]>;
}
