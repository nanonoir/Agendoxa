// Outbound ports for confirmation reply attribution (AGT-02 Q3, INT-Q-03).
// Plain TypeScript only. No persistent adapter exists yet.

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
  readonly action: ConfirmationAction;
  /** Terms as presented to the customer. */
  readonly termsFingerprint: string;
  /** Backend-rendered text; the dispatched body must be exactly this. */
  readonly presentedText: string;
  readonly dispatchId: string;
  readonly expiresAt: Date;
  readonly consumed: boolean;
}

export interface ConfirmationChallengePort {
  findInScope(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly challengeId: string },
  ): Promise<ConfirmationChallenge | null>;

  /** Fingerprint of the terms in force now; null if the action no longer applies. */
  readCurrentTermsFingerprint(
    scope: TransactionScope,
    challenge: ConfirmationChallenge,
  ): Promise<string | null>;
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

/** A dispatch joined with the outbound message it produced. */
export interface ConfirmationChallengeDelivery {
  readonly dispatch: Pick<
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
    key: {
      readonly tenantId: string;
      readonly conversationId: string;
      readonly batchId: string;
    },
  ): Promise<readonly ConfirmationBatchMessage[]>;

  findDelivery(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly dispatchId: string },
  ): Promise<ConfirmationChallengeDelivery | null>;
}
