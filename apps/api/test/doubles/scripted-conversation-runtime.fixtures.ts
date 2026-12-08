import type {
  ConversationBatch,
  Instant,
  RuntimeOutcome,
} from '../../src/modules/agent/conversation-runtime.js';

/** Ids assigned here. The simulated runtime does not mint replacements. */
const TENANT_ID = '00000000-0000-4000-8000-0000000000a1';
const CONNECTION_ID = '00000000-0000-4000-8000-0000000000a2';
const CONVERSATION_ID = '00000000-0000-4000-8000-0000000000a3';
const REQUESTER_ID = '00000000-0000-4000-8000-0000000000a4';
export const REPLY_MESSAGE_ID = '00000000-0000-4000-8000-0000000000b1';
const REPLY_BATCH_ID = '00000000-0000-4000-8000-0000000000b2';
export const DRAFT_ID = '00000000-0000-4000-8000-0000000000b3';
const HANDOFF_MESSAGE_ID = '00000000-0000-4000-8000-0000000000c1';
const HANDOFF_BATCH_ID = '00000000-0000-4000-8000-0000000000c2';
export const SUMMARY_ID = '00000000-0000-4000-8000-0000000000c3';
const STALE_MESSAGE_ID = '00000000-0000-4000-8000-0000000000d1';
const STALE_BATCH_ID = '00000000-0000-4000-8000-0000000000d2';
export const STALE_DRAFT_ID = '00000000-0000-4000-8000-0000000000d3';
const EXPIRED_MESSAGE_ID = '00000000-0000-4000-8000-0000000000e1';
const EXPIRED_BATCH_ID = '00000000-0000-4000-8000-0000000000e2';
export const EXPIRED_DRAFT_ID = '00000000-0000-4000-8000-0000000000e3';
const FAILED_MESSAGE_ID = '00000000-0000-4000-8000-0000000000f1';
const FAILED_BATCH_ID = '00000000-0000-4000-8000-0000000000f2';
const UNASSIGNED_MESSAGE_ID = '00000000-0000-4000-8000-0000000000f4';
const UNASSIGNED_BATCH_ID = '00000000-0000-4000-8000-0000000000f5';
const CURRENT_CONTROL = 'messaging-generation-1';
const STALE_CONTROL = 'messaging-generation-0';
export const CLOCK: Instant = '2026-12-07T18:00:00Z';
const OPEN_DEADLINE: Instant = '2026-12-07T18:00:30Z';
const EXPIRED_DEADLINE: Instant = '2026-12-07T17:59:59Z';

export interface AssignedRun {
  expectedBatch: ConversationBatch;
  outcome: RuntimeOutcome;
}

function batch(
  batchId: string,
  messageId: string,
  controlRevision: string,
  deadlineAt: Instant,
): ConversationBatch {
  return {
    version: 1,
    batchId,
    deadlineAt,
    messageIds: [messageId],
    context: {
      tenantId: TENANT_ID,
      connectionId: CONNECTION_ID,
      conversationId: CONVERSATION_ID,
      requesterId: REQUESTER_ID,
      sourceMessageIds: [messageId],
      controlRevision,
    },
  };
}

const open = (batchId: string, messageId: string) =>
  batch(batchId, messageId, CURRENT_CONTROL, OPEN_DEADLINE);

export const replyBatch = open(REPLY_BATCH_ID, REPLY_MESSAGE_ID);
export const handoffBatch = open(HANDOFF_BATCH_ID, HANDOFF_MESSAGE_ID);
export const failedBatch = open(FAILED_BATCH_ID, FAILED_MESSAGE_ID);
export const unassignedBatch = open(UNASSIGNED_BATCH_ID, UNASSIGNED_MESSAGE_ID);
export const staleBatch = batch(
  STALE_BATCH_ID,
  STALE_MESSAGE_ID,
  STALE_CONTROL,
  OPEN_DEADLINE,
);
export const expiredBatch = batch(
  EXPIRED_BATCH_ID,
  EXPIRED_MESSAGE_ID,
  CURRENT_CONTROL,
  EXPIRED_DEADLINE,
);

/** Only matching batches can receive the assigned outcome. */
export const assignedRuns: Readonly<Record<string, AssignedRun>> = {
  [REPLY_BATCH_ID]: {
    expectedBatch: open(REPLY_BATCH_ID, REPLY_MESSAGE_ID),
    outcome: {
      kind: 'reply_prepared',
      draftId: DRAFT_ID,
      sourceMessageIds: [REPLY_MESSAGE_ID],
    },
  },
  [HANDOFF_BATCH_ID]: {
    expectedBatch: open(HANDOFF_BATCH_ID, HANDOFF_MESSAGE_ID),
    outcome: { kind: 'handed_off', summaryId: SUMMARY_ID },
  },
  [STALE_BATCH_ID]: {
    expectedBatch: open(STALE_BATCH_ID, STALE_MESSAGE_ID),
    outcome: {
      kind: 'reply_prepared',
      draftId: STALE_DRAFT_ID,
      sourceMessageIds: [STALE_MESSAGE_ID],
    },
  },
  [EXPIRED_BATCH_ID]: {
    expectedBatch: open(EXPIRED_BATCH_ID, EXPIRED_MESSAGE_ID),
    outcome: {
      kind: 'reply_prepared',
      draftId: EXPIRED_DRAFT_ID,
      sourceMessageIds: [EXPIRED_MESSAGE_ID],
    },
  },
  [FAILED_BATCH_ID]: {
    expectedBatch: open(FAILED_BATCH_ID, FAILED_MESSAGE_ID),
    outcome: { kind: 'failed', failure: { code: 'unavailable' } },
  },
};
