// Framework-free entry point for consumers of the contract and the test double.
export { ConversationRuntimeFacade } from './conversation-runtime.facade.js';
export type { ConversationBatchExecutor } from './conversation-runtime.facade.js';
export type {
  ConversationBatch,
  ConversationRuntimePort,
  CustomerContext,
  Instant,
  IntegrationFailure,
  IntegrationFailureCode,
  RuntimeOutcome,
} from './contracts/conversation-runtime.js';
