import type {
  ConversationBatch,
  ConversationRuntimePort,
  IntegrationFailureCode,
  RuntimeOutcome,
} from '../../src/modules/agent/conversation-runtime.js';

/** A held result. The probe never sends it. */
export type PreparedHold =
  | {
      disposition: 'draft';
      draftId: string;
      sourceMessageIds: readonly string[];
    }
  | { disposition: 'handoff'; summaryId: string }
  | { disposition: 'none'; failureCode?: IntegrationFailureCode };

function hold(outcome: RuntimeOutcome): PreparedHold {
  switch (outcome.kind) {
    case 'reply_prepared':
      return {
        disposition: 'draft',
        draftId: outcome.draftId,
        sourceMessageIds: outcome.sourceMessageIds,
      };
    case 'handed_off':
      return { disposition: 'handoff', summaryId: outcome.summaryId };
    case 'superseded':
      return { disposition: 'none' };
    case 'failed':
      return { disposition: 'none', failureCode: outcome.failure.code };
  }
}

/** Reads one batch outcome for a future owner. It does not claim or persist. */
export function probeConversationBatch(
  runtime: ConversationRuntimePort,
  batch: ConversationBatch,
): Promise<PreparedHold> {
  return runtime.runBatch(batch).then(hold);
}
