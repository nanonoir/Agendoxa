import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ConversationRuntimeFacade,
  type ConversationBatch,
  type ConversationBatchExecutor,
} from '../../src/modules/agent/conversation-runtime.js';
import { probeConversationBatch } from './conversation-consumer.probe.js';
import { ScriptedConversationRuntime } from './scripted-conversation-runtime.js';
import {
  DRAFT_ID,
  EXPIRED_DRAFT_ID,
  REPLY_MESSAGE_ID,
  STALE_DRAFT_ID,
  SUMMARY_ID,
  expiredBatch,
  assignedRuns,
  failedBatch,
  handoffBatch,
  replyBatch,
  staleBatch,
  unassignedBatch,
} from './scripted-conversation-runtime.fixtures.js';

function simulatedRuntime() {
  const executor = new ScriptedConversationRuntime();
  return { executor, runtime: new ConversationRuntimeFacade(executor) };
}

describe('scripted conversation runtime', () => {
  it('replays the assigned draft and holds it without sending', async () => {
    const { runtime, executor } = simulatedRuntime();
    const held = {
      disposition: 'draft',
      draftId: DRAFT_ID,
      sourceMessageIds: [REPLY_MESSAGE_ID],
    };

    await expect(probeConversationBatch(runtime, replyBatch)).resolves.toEqual(
      held,
    );
    await expect(probeConversationBatch(runtime, replyBatch)).resolves.toEqual(
      held,
    );
    expect(executor.batchIds).toEqual([replyBatch.batchId, replyBatch.batchId]);
    expect(Object.keys(held).sort()).toEqual([
      'disposition',
      'draftId',
      'sourceMessageIds',
    ]);
  });

  it('holds the assigned handoff summary', async () => {
    const { runtime } = simulatedRuntime();

    await expect(
      probeConversationBatch(runtime, handoffBatch),
    ).resolves.toEqual({ disposition: 'handoff', summaryId: SUMMARY_ID });
  });

  it('drops an assigned draft on stale control or a passed deadline', async () => {
    const { runtime } = simulatedRuntime();
    await expect(runtime.runBatch(staleBatch)).resolves.toEqual({
      kind: 'superseded',
    });
    const stale = await probeConversationBatch(runtime, staleBatch);
    const expired = await probeConversationBatch(runtime, expiredBatch);

    expect(stale).toEqual({ disposition: 'none' });
    expect(expired).toEqual({ disposition: 'none', failureCode: 'timeout' });
    const encoded = JSON.stringify([stale, expired]);
    expect(encoded).not.toContain(STALE_DRAFT_ID);
    expect(encoded).not.toContain(EXPIRED_DRAFT_ID);
  });

  it('returns unavailable with no artifact when a run fails or is unassigned', async () => {
    const { runtime, executor } = simulatedRuntime();
    const failure = { disposition: 'none', failureCode: 'unavailable' };

    await expect(probeConversationBatch(runtime, failedBatch)).resolves.toEqual(
      failure,
    );
    await expect(
      probeConversationBatch(runtime, unassignedBatch),
    ).resolves.toEqual(failure);
    expect(executor.batchIds).toEqual([
      failedBatch.batchId,
      unassignedBatch.batchId,
    ]);
  });

  it.each([
    '2026-02-30T12:00:00Z',
    '2026-12-08T24:00:00Z',
    '2026-12-08T12:60:00Z',
    '2026-12-08T12:00:60Z',
  ])('rejects deadline %s before execution', async (deadlineAt) => {
    const { runtime, executor } = simulatedRuntime();
    await expect(
      runtime.runBatch({ ...replyBatch, deadlineAt }),
    ).resolves.toEqual({
      kind: 'failed',
      failure: { code: 'invalid_response' },
    });
    expect(executor.batchIds).toEqual([]);
  });

  it('only expires a deadline at or before the clock to the microsecond', async () => {
    const executor = new ScriptedConversationRuntime(
      assignedRuns,
      '2028-02-29T12:00:00.123450Z',
    );
    const runtime = new ConversationRuntimeFacade(executor);
    await expect(
      runtime.runBatch({
        ...replyBatch,
        deadlineAt: '2028-02-29T12:00:00.123451Z',
      }),
    ).resolves.toMatchObject({ kind: 'reply_prepared' });
    await expect(
      runtime.runBatch({
        ...replyBatch,
        deadlineAt: '2028-02-29T12:00:00.12345Z',
      }),
    ).resolves.toEqual({ kind: 'failed', failure: { code: 'timeout' } });
  });

  it('rejects an invalid batch before execution', async () => {
    const batches: ConversationBatch[] = [];
    const executor: ConversationBatchExecutor = {
      execute(batch) {
        batches.push(batch);
        return Promise.resolve({ kind: 'superseded' });
      },
    };
    const runtime = new ConversationRuntimeFacade(executor);
    const unknownField = {
      ...replyBatch,
      context: { ...replyBatch.context, role: 'admin' },
    } as ConversationBatch;

    await expect(runtime.runBatch(unknownField)).resolves.toEqual({
      kind: 'failed',
      failure: { code: 'invalid_response' },
    });
    await expect(
      runtime.runBatch({
        ...replyBatch,
        version: 2,
      } as unknown as ConversationBatch),
    ).resolves.toEqual({ kind: 'failed', failure: { code: 'unsupported' } });
    expect(batches).toEqual([]);
  });

  it.each([
    'tenantId',
    'conversationId',
    'sourceMessageIds',
    'messageIds',
  ] as const)(
    'does not replay an assigned draft when %s changes',
    async (field) => {
      const { runtime } = simulatedRuntime();
      const batch = { ...replyBatch, context: { ...replyBatch.context } };
      if (field === 'messageIds') batch.messageIds = failedBatch.messageIds;
      else if (field === 'sourceMessageIds')
        batch.context.sourceMessageIds = failedBatch.messageIds;
      else batch.context[field] = failedBatch.batchId;

      await expect(runtime.runBatch(batch)).resolves.toEqual({
        kind: 'failed',
        failure: { code: 'unavailable' },
      });
    },
  );

  it.each(['handed_off', 'failed'] as const)(
    'does not share assigned %s outcomes across executions',
    async (kind) => {
      const batch = kind === 'handed_off' ? handoffBatch : failedBatch;
      const outcome = await new ScriptedConversationRuntime().execute(batch);
      const expected = structuredClone(outcome);
      expect(outcome.kind).toBe(kind);
      if (outcome.kind === 'handed_off') outcome.summaryId = DRAFT_ID;
      if (outcome.kind === 'failed') outcome.failure.code = 'timeout';
      await expect(
        new ScriptedConversationRuntime().execute(batch),
      ).resolves.toEqual(expected);
    },
  );
});

describe('conversation runtime imports', () => {
  const files = [
    '../../src/modules/agent/conversation-runtime.ts',
    '../../src/modules/agent/conversation-runtime.facade.ts',
    '../../src/modules/agent/contracts/conversation-runtime.ts',
    './scripted-conversation-runtime.ts',
    './scripted-conversation-runtime.fixtures.ts',
    './conversation-consumer.probe.ts',
  ];

  it.each(files)('%s stays on the agent contract and the double', (file) => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/from '([^']+)'/g)].map(
      ([, specifier]) => specifier,
    );

    expect(source).not.toMatch(/randomUUID|Math\.random/);
    for (const specifier of specifiers) {
      expect(specifier).toMatch(
        /^(\.{1,2}\/)+(src\/modules\/agent\/(?:contracts\/)?conversation-runtime\.js|scripted-conversation-runtime(?:\.fixtures)?\.js|conversation-runtime(?:\.facade)?\.js|contracts\/conversation-runtime\.js)$/,
      );
      expect(specifier).not.toMatch(
        /langgraph|langchain|waha|evolution|openai|drizzle|database|nestjs|\bpg\b/,
      );
    }
  });
});
