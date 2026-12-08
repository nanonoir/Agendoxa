import { MemorySaver } from '@langchain/langgraph';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  AgentModule,
  ConversationRuntimeFacade,
} from '../src/modules/agent/index.js';
import {
  compileConversationGraph,
  GraphConversationRuntime,
  initialConversationState,
  threadRunConfig,
  type GraphRuntimeOptions,
} from '../src/modules/agent/runtime/conversation-graph.js';
import { conversationThreadKey } from '../src/modules/agent/runtime/runtime-state.js';
import { ScriptedModel } from '../src/modules/agent/runtime/scripted-model.js';
import { probeConversationBatch } from './doubles/conversation-consumer.probe.js';
import {
  CLOCK,
  DRAFT_ID,
  REPLY_MESSAGE_ID,
  SUMMARY_ID,
  expiredBatch,
  replyBatch,
  staleBatch,
} from './doubles/scripted-conversation-runtime.fixtures.js';

const now = () => Date.parse(CLOCK);
const { tenantId, conversationId } = replyBatch.context;
const profile = (name: 'direct' | 'calculator') =>
  ({ provider: 'fake', model: 'scripted-v1', profile: name }) as const;
const timeout = { kind: 'failed', failure: { code: 'timeout' } };
const unavailable = { kind: 'failed', failure: { code: 'unavailable' } };

function runtime(extra: Partial<GraphRuntimeOptions> = {}) {
  return new GraphConversationRuntime({
    checkpointer: new MemorySaver(),
    profile: profile('direct'),
    artifacts: {
      prepareDraft: () => DRAFT_ID,
      prepareSummary: () => SUMMARY_ID,
    },
    now,
    ...extra,
  });
}

it('prepares a direct reply without calling the tool', async () => {
  const model = new ScriptedModel();
  const executor = runtime({ model });
  await expect(
    probeConversationBatch(new ConversationRuntimeFacade(executor), replyBatch),
  ).resolves.toEqual({
    disposition: 'draft',
    draftId: DRAFT_ID,
    sourceMessageIds: [REPLY_MESSAGE_ID],
  });
  expect(model.calls).toBe(1);
  await expect(
    executor.readThread(tenantId, conversationId),
  ).resolves.toMatchObject({
    values: { toolCalls: 0, route: 'reply' },
  });
});

it.each(['open', 'expired'] as const)(
  'recovers a normalized checkpoint with an %s deadline',
  async (status) => {
    const checkpointer = new MemorySaver();
    const model = new ScriptedModel();
    const prepareDraft = vi.fn(() => DRAFT_ID);
    const graph = compileConversationGraph(
      checkpointer,
      model,
      profile('calculator'),
      now,
    );
    const config = threadRunConfig(
      conversationThreadKey(tenantId, conversationId),
      new AbortController().signal,
    );
    expect(config.durability).toBe('sync');
    expect(config.configurable).toEqual({
      thread_id: `v1:${tenantId}:${conversationId}`,
    });
    const deadlineMs = now() + 1_000;
    await graph.invoke(initialConversationState(replyBatch, deadlineMs), {
      ...config,
      interruptBefore: ['tool'],
    });

    const replay = runtime({
      checkpointer,
      model,
      profile: profile('calculator'),
      artifacts: { prepareDraft, prepareSummary: () => SUMMARY_ID },
      now: status === 'expired' ? () => deadlineMs : now,
    });
    const checkpoint = replay.readThread(
      tenantId.toUpperCase(),
      conversationId.toUpperCase(),
    );
    await expect(checkpoint).resolves.toMatchObject({
      next: ['tool'],
      values: {
        batchId: replyBatch.batchId,
        operands: [2, 3],
        deadlineMs,
        toolCalls: 0,
      },
    });
    expect(JSON.stringify(await checkpoint)).not.toContain('demo_sum');
    await expect(replay.execute(replyBatch)).resolves.toEqual(unavailable);
    await expect(replay.execute(staleBatch)).resolves.toEqual(unavailable);
    await expect(replay.resume(staleBatch)).resolves.toEqual(unavailable);
    if (status === 'expired') {
      await expect(replay.resume(replyBatch)).resolves.toEqual(timeout);
      expect(prepareDraft).not.toHaveBeenCalled();
      return;
    }
    await expect(replay.resume(replyBatch)).resolves.toMatchObject({
      kind: 'reply_prepared',
      draftId: DRAFT_ID,
    });
    expect(prepareDraft).toHaveBeenCalledExactlyOnceWith(replyBatch, {
      sum: 5,
    });
    expect(model.calls).toBe(1);
    await expect(replay.resume(replyBatch)).resolves.toEqual(unavailable);
    await runtime({ checkpointer }).execute({
      ...staleBatch,
      context: { ...replyBatch.context, conversationId: expiredBatch.batchId },
    });
    await expect(
      replay.readThread(tenantId, expiredBatch.batchId),
    ).resolves.toMatchObject({
      values: { batchId: staleBatch.batchId, toolCalls: 0, toolSum: null },
    });
    await expect(
      replay.readThread(tenantId, conversationId),
    ).resolves.toMatchObject({
      values: { batchId: replyBatch.batchId, toolCalls: 1, toolSum: 5 },
    });
  },
);

it.each([
  { name: 'listServices', arguments: {} },
  { name: 'demo_sum', arguments: { left: 1, right: 1 }, draftId: 'forged-id' },
  {
    name: 'demo_sum',
    arguments: {
      left: 1,
      right: 1,
      role: 'role-sentinel',
      permissions: ['permission-sentinel'],
    },
  },
])('rejects invalid proposal %j without storing it', async (proposal) => {
  const prepareSummary = vi.fn(() => SUMMARY_ID);
  const executor = runtime({
    model: new ScriptedModel({ kind: 'proposal', proposal }),
    artifacts: { prepareDraft: () => DRAFT_ID, prepareSummary },
  });
  await expect(executor.execute(replyBatch)).resolves.toEqual({
    kind: 'handed_off',
    summaryId: SUMMARY_ID,
  });
  expect(prepareSummary).toHaveBeenCalledExactlyOnceWith(
    replyBatch,
    'invalid_response',
  );
  const stored = JSON.stringify(
    await executor.readThread(tenantId, conversationId),
  );
  expect(stored).toContain('"toolCalls":0');
  expect(stored).not.toMatch(
    /role-sentinel|permission-sentinel|listServices|forged-id/,
  );
});

it('hands off a model failure without storing the error', async () => {
  const executor = runtime({ model: new ScriptedModel({ kind: 'throw' }) });
  await expect(executor.execute(replyBatch)).resolves.toEqual({
    kind: 'handed_off',
    summaryId: SUMMARY_ID,
  });
  expect(
    JSON.stringify(await executor.readThread(tenantId, conversationId)),
  ).not.toContain('model-error-sentinel');
});

it.each(['deadline', 'caller'] as const)(
  'persists timeout after cancellation by %s',
  async (source) => {
    const model = new ScriptedModel({ kind: 'slow' });
    const caller = new AbortController();
    let modelSignal: AbortSignal | undefined;
    if (source === 'caller') {
      const interpret = model.interpret.bind(model);
      vi.spyOn(model, 'interpret').mockImplementation((resolved, signal) => {
        const pending = interpret(resolved, signal);
        modelSignal = signal;
        caller.abort();
        return pending;
      });
    }
    const executor = runtime({
      model,
      budgetMs: source === 'deadline' ? 30 : 30_000,
    });
    const started = Date.now();
    await expect(
      new ConversationRuntimeFacade(executor).runBatch(
        replyBatch,
        caller.signal,
      ),
    ).resolves.toEqual(timeout);
    expect(Date.now() - started).toBeLessThan(500);
    if (source === 'caller') expect(modelSignal?.aborted).toBe(true);
    expect(model.calls).toBe(1);
    await expect(
      executor.readThread(tenantId, conversationId),
    ).resolves.toMatchObject({
      next: [],
      values: { route: 'failed', failureCode: 'timeout', toolCalls: 0 },
    });
    await expect(executor.resume(replyBatch)).resolves.toEqual(timeout);
    expect(model.calls).toBe(1);
  },
);

it('rejects stale control and expired inputs before the model, and rechecks control before artifact creation', async () => {
  const model = new ScriptedModel();
  const prepareDraft = vi.fn(() => DRAFT_ID);
  const executor = runtime({
    model,
    control: ({ controlRevision }) =>
      controlRevision === replyBatch.context.controlRevision,
  });
  await expect(executor.execute(staleBatch)).resolves.toEqual({
    kind: 'superseded',
  });
  await expect(executor.execute(expiredBatch)).resolves.toEqual(timeout);
  expect(model.calls).toBe(0);

  const control = vi
    .fn()
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(true)
    .mockReturnValue(false);
  await expect(
    runtime({
      control,
      artifacts: { prepareDraft, prepareSummary: () => SUMMARY_ID },
    }).execute(replyBatch),
  ).resolves.toEqual({ kind: 'superseded' });
  expect(prepareDraft).not.toHaveBeenCalled();
});

it.each([new ScriptedModel(), new ScriptedModel({ kind: 'throw' })])(
  'fails closed when no owner supplies an artifact id',
  async (model) => {
    await expect(
      runtime({ artifacts: null, model }).execute(replyBatch),
    ).resolves.toEqual(unavailable);
  },
);

it('rejects unknown profile inputs before any model or provider call', () => {
  const model = new ScriptedModel();
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('provider'));
  try {
    expect(() =>
      runtime({ model, profile: { ...profile('direct'), provider: 'openai' } }),
    ).toThrow('Unknown agent profile');
    expect(() =>
      runtime({ model, profile: { ...profile('direct'), apiKey: 'secret' } }),
    ).toThrow('Unknown agent profile');
    expect(model.calls).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

it('resolves ConversationRuntimeFacade through AppModule without a database connection', async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(DATABASE_CONNECTION)
    .useValue({})
    .compile();
  try {
    expect(moduleRef.get(ConversationRuntimeFacade)).toBeInstanceOf(
      ConversationRuntimeFacade,
    );
  } finally {
    await moduleRef.close();
  }
});

it('composes the configured fake profile without external providers or artifact ids', async () => {
  vi.stubEnv('AGENT_PROVIDER', 'fake');
  vi.stubEnv('AGENT_MODEL', 'scripted-v1');
  vi.stubEnv('AGENT_PROFILE', 'calculator');
  const model = vi.spyOn(ScriptedModel.prototype, 'interpret');
  try {
    const moduleRef = await Test.createTestingModule({
      imports: [AgentModule],
    }).compile();
    try {
      const facade = moduleRef.get(ConversationRuntimeFacade);
      const open = { ...replyBatch, deadlineAt: '2099-01-01T00:00:00Z' };
      await expect(probeConversationBatch(facade, open)).resolves.toEqual({
        disposition: 'none',
        failureCode: 'unavailable',
      });
      expect(model).toHaveBeenCalledExactlyOnceWith(
        profile('calculator'),
        expect.any(AbortSignal),
      );
      await expect(
        facade.runBatch({ ...open, version: 2 } as unknown as typeof open),
      ).resolves.toEqual({ kind: 'failed', failure: { code: 'unsupported' } });
    } finally {
      await moduleRef.close();
    }
    vi.stubEnv('AGENT_PROFILE', 'unknown');
    await expect(
      Test.createTestingModule({ imports: [AgentModule] }).compile(),
    ).rejects.toThrow('Unknown agent profile');
  } finally {
    model.mockRestore();
    vi.unstubAllEnvs();
  }
});
