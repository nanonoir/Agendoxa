import {
  acceptConversationBatch,
  type ConversationBatch,
  type ConversationRuntimePort,
  type RuntimeOutcome,
} from './contracts/conversation-runtime.js';

/** Work behind the port. The I1 implementation is the test double. */
export interface ConversationBatchExecutor {
  execute(batch: ConversationBatch): Promise<RuntimeOutcome>;
}

/**
 * Entry a consumer calls for one claimed batch. It checks the CON-03 shape,
 * then delegates. It does not mint draft or summary ids and it does not send.
 */
export class ConversationRuntimeFacade implements ConversationRuntimePort {
  constructor(private readonly executor: ConversationBatchExecutor) {}

  runBatch(batch: ConversationBatch): Promise<RuntimeOutcome> {
    const accepted = acceptConversationBatch(batch);
    if (!accepted.ok) return Promise.resolve(accepted.outcome);
    return this.executor.execute(accepted.batch);
  }
}
