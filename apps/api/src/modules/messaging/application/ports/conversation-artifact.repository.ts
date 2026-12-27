// Outbound persistence port for prepared reply drafts and handoff summaries
// (AGT-02 I11). Plain TypeScript only: zero NestJS or Drizzle imports.

import type {
  ReplyPurpose,
  ReplyValidity,
} from '../../contracts/reply-validity.js';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

export type ConversationArtifactKind = 'REPLY_DRAFT' | 'HANDOFF_SUMMARY';

/** One conversation attempt: the batch under the control revision it ran with. */
export interface ConversationArtifactAttempt {
  readonly tenantId: string;
  readonly conversationId: string;
  readonly batchId: string;
  readonly controlRevision: string;
}

export interface NewConversationArtifact extends ConversationArtifactAttempt {
  readonly kind: ConversationArtifactKind;
  /** Opaque hash of the trusted batch the content was prepared for. */
  readonly batchFingerprint: string;
  readonly content: string;
  /** Present on offers and confirmations only. */
  readonly validity?: ReplyValidity;
  /** Reply drafts only. Absent on those prepared before paced sends. */
  readonly replyPurpose?: ReplyPurpose;
}

export interface ConversationArtifactRecord extends NewConversationArtifact {
  readonly id: string;
}

export interface ConversationArtifactRepository {
  /**
   * Stores the artifact unless its attempt and kind already have one, and
   * returns the stored row. An existing row is never overwritten: the caller
   * compares it with what it asked to store.
   */
  insertIfAbsent(
    scope: TransactionScope,
    artifact: NewConversationArtifact,
  ): Promise<ConversationArtifactRecord>;

  listForAttempt(
    scope: TransactionScope,
    attempt: ConversationArtifactAttempt,
  ): Promise<ConversationArtifactRecord[]>;
}

export const CONVERSATION_ARTIFACT_REPOSITORY = Symbol(
  'CONVERSATION_ARTIFACT_REPOSITORY',
);
