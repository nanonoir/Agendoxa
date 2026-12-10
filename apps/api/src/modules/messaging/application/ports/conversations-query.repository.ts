// Outbound read-query port for CRM conversations inbox and message history
// (MSG-06 #115, OPE-05, API-DM-05 cursor pagination).
// Plain TypeScript only: zero NestJS or Drizzle imports.

import type {
  ConversationListQuery,
  ConversationPage,
  ConversationSummary,
  MessageItem,
  MessageListQuery,
  MessagePage,
} from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

export interface ConversationsQueryRepository {
  listConversations(
    scope: TransactionScope,
    tenantId: string,
    query: ConversationListQuery,
  ): Promise<ConversationPage>;

  getConversationById(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
  ): Promise<ConversationSummary | null>;

  listMessages(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    query: MessageListQuery,
  ): Promise<MessagePage | null>;

  getMessageItemById(
    scope: TransactionScope,
    tenantId: string,
    messageId: string,
  ): Promise<MessageItem | null>;
}

export const CONVERSATIONS_QUERY_REPOSITORY = Symbol(
  'CONVERSATIONS_QUERY_REPOSITORY',
);
