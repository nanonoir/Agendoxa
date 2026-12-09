import type {
  ConversationBatch,
  ConversationBatchExecutor,
  Instant,
  RuntimeOutcome,
} from '../../src/modules/agent/conversation-runtime.js';
import { instantMicros } from '../../src/modules/agent/contracts/conversation-runtime.js';
import {
  assignedRuns,
  CLOCK,
  type AssignedRun,
} from './scripted-conversation-runtime.fixtures.js';

function sameIds(actual: string[], expected: string[]): boolean {
  return (
    actual.length === expected.length &&
    expected.every((id, i) => id === actual[i])
  );
}

function matchesBatch(batch: ConversationBatch, expected: ConversationBatch) {
  const { context } = batch;
  return (
    context.tenantId === expected.context.tenantId &&
    context.connectionId === expected.context.connectionId &&
    context.conversationId === expected.context.conversationId &&
    context.requesterId === expected.context.requesterId &&
    sameIds(batch.messageIds, expected.messageIds) &&
    sameIds(context.sourceMessageIds, expected.context.sourceMessageIds)
  );
}

/**
 * Simulated runtime. Artifact ids come only from the fixture. A mismatch is
 * `unavailable`; stale control on a matching batch is `superseded`; a deadline at or
 * before the clock is `timeout`. Those three carry no draft or summary id.
 */
export class ScriptedConversationRuntime implements ConversationBatchExecutor {
  readonly batchIds: string[] = [];

  constructor(
    private readonly runs: Readonly<Record<string, AssignedRun>> = assignedRuns,
    private readonly clock: Instant = CLOCK,
  ) {}

  execute(batch: ConversationBatch): Promise<RuntimeOutcome> {
    this.batchIds.push(batch.batchId);
    const assigned = this.runs[batch.batchId];
    if (!assigned || !matchesBatch(batch, assigned.expectedBatch)) {
      return Promise.resolve({
        kind: 'failed',
        failure: { code: 'unavailable' },
      });
    }
    const { controlRevision } = assigned.expectedBatch.context;
    if (batch.context.controlRevision !== controlRevision) {
      return Promise.resolve({ kind: 'superseded' });
    }
    const deadline = instantMicros(batch.deadlineAt);
    const now = instantMicros(this.clock);
    if (deadline === undefined || now === undefined) {
      return Promise.resolve({
        kind: 'failed',
        failure: { code: 'invalid_response' },
      });
    }
    if (deadline <= now) {
      return Promise.resolve({ kind: 'failed', failure: { code: 'timeout' } });
    }
    return Promise.resolve(structuredClone(assigned.outcome));
  }
}
