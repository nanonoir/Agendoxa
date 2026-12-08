// Public entry of `agent` for I1. There is no Nest module here, so importing
// this file does not construct a runtime or register providers.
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
