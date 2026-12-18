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
import {
  CentralizedCustomerToolExecutor,
  type CustomerToolExecutor,
} from '../src/modules/agent/tools/index.js';
import { FakeCustomerAuthorityResolver } from './doubles/agent-authority.double.js';
import {
  FakeAvailabilityReadPort,
  FakeServiceCatalogReadPort,
} from './doubles/agent-read-facades.double.js';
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
const SERVICE_ID = '99999999-9999-4999-8999-999999999991';
const RESOURCE_1 = '88888888-8888-4888-8888-888888888881';
const RESOURCE_2 = '88888888-8888-4888-8888-888888888882';
const expectedServicesOutcome = {
  kind: 'ok',
  tool: 'listServices',
  value: {
    items: [
      { id: SERVICE_ID, name: 'Corte', durationMinutes: 30, price: '8000.00' },
    ],
  },
} as const;
const profile = (name: 'direct' | 'tools') =>
  ({ provider: 'fake', model: 'scripted-v1', profile: name }) as const;
const timeout = { kind: 'failed', failure: { code: 'timeout' } };
const unavailable = { kind: 'failed', failure: { code: 'unavailable' } };

function makeTools(options?: { authority?: FakeCustomerAuthorityResolver }): {
  authority: FakeCustomerAuthorityResolver;
  tools: CustomerToolExecutor;
} {
  const authority =
    options?.authority ??
    new FakeCustomerAuthorityResolver([
      {
        tenantId: replyBatch.context.tenantId,
        connectionId: replyBatch.context.connectionId,
        scope: { kind: 'RESTRICTED', resourceIds: [RESOURCE_1] },
        activeRequesters: [replyBatch.context.requesterId],
      },
    ]);
  const tools = new CentralizedCustomerToolExecutor({
    authority,
    ports: {
      serviceCatalog: new FakeServiceCatalogReadPort([
        {
          tenantId: replyBatch.context.tenantId,
          id: SERVICE_ID,
          name: 'Corte',
          durationMinutes: 30,
          price: '8000.00',
          active: true,
          compatibleResourceIds: [RESOURCE_1],
          staffOnlyNotes: 'RUNTIME-INTERNAL-SENTINEL',
        },
      ]),
      availability: new FakeAvailabilityReadPort([]),
    },
  });
  return { authority, tools };
}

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

it('marks as conversational a reply that ran no tool or only catalog reads', async () => {
  await expect(
    runtime({ model: new ScriptedModel() }).execute(replyBatch),
  ).resolves.toMatchObject({ kind: 'reply_prepared', conversational: true });

  // A successful catalog read offers nothing and changes no dialogue state.
  const { tools } = makeTools();
  await expect(
    runtime({
      profile: profile('tools'),
      tools,
      model: new ScriptedModel(),
    }).execute(replyBatch),
  ).resolves.toMatchObject({ kind: 'reply_prepared', conversational: true });
});

it('does not mark as conversational a reply after any other tool sequence', async () => {
  const { tools } = makeTools();
  const search = {
    kind: 'proposal',
    proposal: {
      name: 'findFreeSlots',
      arguments: {
        serviceId: SERVICE_ID,
        resource: { mode: 'SPECIFIC', resourceId: RESOURCE_1 },
        from: '2026-12-10',
        to: '2026-12-10',
      },
    },
  } as const;
  const catalog = {
    kind: 'proposal',
    proposal: { name: 'listServices', arguments: {} },
  } as const;
  const refused = {
    ...search,
    proposal: {
      ...search.proposal,
      arguments: {
        ...search.proposal.arguments,
        resource: { mode: 'SPECIFIC', resourceId: RESOURCE_2 },
      },
    },
  } as const;

  for (const script of [
    [search],
    [catalog, search],
    [search, catalog],
    [refused],
  ] as const) {
    const outcome = await runtime({
      profile: profile('tools'),
      tools,
      model: new ScriptedModel(script),
    }).execute(replyBatch);
    expect(outcome).toMatchObject({ kind: 'reply_prepared' });
    expect(outcome).not.toHaveProperty('conversational');
  }
});

it.each(['open', 'expired'] as const)(
  'recovers a normalized checkpoint with an %s deadline',
  async (status) => {
    const checkpointer = new MemorySaver();
    const model = new ScriptedModel();
    const prepareDraft = vi.fn(() => DRAFT_ID);
    const { tools } = makeTools();
    const graph = compileConversationGraph(
      checkpointer,
      model,
      profile('tools'),
      now,
    );
    const config = threadRunConfig(
      conversationThreadKey(tenantId, conversationId),
      new AbortController().signal,
      { batch: replyBatch },
    );
    expect(config.durability).toBe('sync');
    expect(config.configurable).toEqual({
      thread_id: `v1:${tenantId}:${conversationId}`,
    });
    const deadlineMs = now() + 1_000;
    await graph.invoke(initialConversationState(replyBatch, deadlineMs), {
      ...config,
      interruptBefore: ['executeTool'],
    });

    const replay = runtime({
      checkpointer,
      model,
      tools,
      profile: profile('tools'),
      artifacts: { prepareDraft, prepareSummary: () => SUMMARY_ID },
      now: status === 'expired' ? () => deadlineMs : now,
    });
    const checkpoint = replay.readThread(
      tenantId.toUpperCase(),
      conversationId.toUpperCase(),
    );
    await expect(checkpoint).resolves.toMatchObject({
      next: ['executeTool'],
      values: {
        version: 3,
        batchId: replyBatch.batchId,
        pendingTool: { name: 'listServices', arguments: {} },
        deadlineMs,
        toolCalls: 0,
      },
    });
    expect(JSON.stringify(await checkpoint)).not.toContain(
      'RUNTIME-INTERNAL-SENTINEL',
    );
    await expect(replay.execute(replyBatch)).resolves.toEqual(unavailable);
    await expect(replay.execute(staleBatch)).resolves.toEqual(unavailable);
    await expect(replay.resume(staleBatch)).resolves.toEqual(unavailable);
    if (status === 'expired') {
      await expect(replay.resume(replyBatch)).resolves.toEqual(timeout);
      expect(prepareDraft).not.toHaveBeenCalled();
      return;
    }
    const resumed = await replay.resume(replyBatch);
    expect(resumed).not.toHaveProperty('conversational');
    expect(resumed).toMatchObject({
      kind: 'reply_prepared',
      draftId: DRAFT_ID,
    });
    expect(prepareDraft).toHaveBeenCalledExactlyOnceWith(
      replyBatch,
      expectedServicesOutcome,
    );
    expect(model.calls).toBe(2);
    await expect(replay.resume(replyBatch)).resolves.toEqual(unavailable);
    await runtime({ checkpointer }).execute({
      ...staleBatch,
      context: { ...replyBatch.context, conversationId: expiredBatch.batchId },
    });
    await expect(
      replay.readThread(tenantId, expiredBatch.batchId),
    ).resolves.toMatchObject({
      values: { batchId: staleBatch.batchId, toolCalls: 0, toolOutcome: null },
    });
    await expect(
      replay.readThread(tenantId, conversationId),
    ).resolves.toMatchObject({
      values: {
        batchId: replyBatch.batchId,
        toolCalls: 1,
        toolOutcome: { kind: 'ok', tool: 'listServices' },
      },
    });
    expect(
      JSON.stringify(await replay.readThread(tenantId, conversationId)),
    ).not.toContain('RUNTIME-INTERNAL-SENTINEL');
  },
);

it.each([
  { name: 'approvePaymentReview', arguments: {} },
  { name: 'escalateToHuman', arguments: { reason: 'REQUESTED', summary: 'x' } },
  { name: 'listServices', arguments: {}, draftId: 'forged-id' },
  {
    name: 'listServices',
    arguments: {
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
    /role-sentinel|permission-sentinel|approvePaymentReview|escalateToHuman|forged-id/,
  );
});

it('handles authority revocation, technical failure, business refusal, and v1 checkpoint safety (I3/D4A)', async () => {
  const { authority, tools } = makeTools();
  const prepareDraft = vi.fn(() => DRAFT_ID);

  // Business refusal (foreign specific resource) produces safe draft without leaking internals
  const foreignRes = runtime({
    profile: profile('tools'),
    tools,
    model: new ScriptedModel({
      kind: 'proposal',
      proposal: {
        name: 'findFreeSlots',
        arguments: {
          serviceId: SERVICE_ID,
          resource: { mode: 'SPECIFIC', resourceId: RESOURCE_2 },
          from: '2026-12-10',
          to: '2026-12-10',
        },
      },
    }),
    artifacts: { prepareDraft, prepareSummary: () => SUMMARY_ID },
  });
  await expect(foreignRes.execute(replyBatch)).resolves.toMatchObject({
    kind: 'reply_prepared',
    draftId: DRAFT_ID,
  });
  expect(prepareDraft).toHaveBeenCalledExactlyOnceWith(replyBatch, {
    kind: 'refused',
    tool: 'findFreeSlots',
    code: 'not_found',
  });

  // Connection pause, retirement, and AI disablement return superseded with no draft.
  // Takeover alone no longer denies reads; dispatch is controlled separately.
  for (const patch of [
    { paused: true },
    { paused: false, retired: true },
    { retired: false, globalAiEnabled: false },
  ]) {
    prepareDraft.mockClear();
    authority.patchConnection(
      replyBatch.context.tenantId,
      replyBatch.context.connectionId,
      patch,
    );
    await expect(
      runtime({
        profile: profile('tools'),
        tools,
        artifacts: { prepareDraft, prepareSummary: () => SUMMARY_ID },
      }).execute(replyBatch),
    ).resolves.toEqual({ kind: 'superseded' });
    expect(prepareDraft).not.toHaveBeenCalled();
  }

  // Unauthorized connection/requester fails closed as unavailable with no draft
  authority.patchConnection(
    replyBatch.context.tenantId,
    replyBatch.context.connectionId,
    { globalAiEnabled: true, activeRequesters: [] },
  );
  await expect(
    runtime({
      profile: profile('tools'),
      tools,
      artifacts: { prepareDraft, prepareSummary: () => SUMMARY_ID },
    }).execute(replyBatch),
  ).resolves.toEqual(unavailable);
  expect(prepareDraft).not.toHaveBeenCalled();

  // Authority technical failure returns failed: unavailable (distinct from business refusal)
  authority.patchConnection(
    replyBatch.context.tenantId,
    replyBatch.context.connectionId,
    { activeRequesters: [replyBatch.context.requesterId] },
  );
  authority.setTechnicalFailure('unavailable');
  await expect(
    runtime({
      profile: profile('tools'),
      tools,
      artifacts: { prepareDraft, prepareSummary: () => SUMMARY_ID },
    }).execute(replyBatch),
  ).resolves.toEqual(unavailable);
  expect(prepareDraft).not.toHaveBeenCalled();
  authority.setTechnicalFailure(null);

  // Legacy AGT-01 v1 checkpoint fails safely on resume without invoking model or tools
  const legacySaver = new MemorySaver();
  const threadId = conversationThreadKey(tenantId, conversationId);
  const retiredMetadata = {
    source: 'update' as const,
    step: 1,
    parents: {},
    agentBatchId: replyBatch.batchId,
    agentRetiredBatchId: replyBatch.batchId,
  };
  await legacySaver.put(
    { configurable: { thread_id: threadId, checkpoint_ns: '' } },
    {
      v: 4,
      id: 'legacy-v1-cp',
      ts: CLOCK,
      channel_values: {
        version: 1,
        batchId: replyBatch.batchId,
        controlRevision: replyBatch.context.controlRevision,
        deadlineMs: now() + 5_000,
        route: 'tool',
        operands: [2, 3],
      },
      channel_versions: {},
      versions_seen: {},
    },
    retiredMetadata,
  );
  const legacyModel = new ScriptedModel();
  const legacyRuntime = runtime({
    checkpointer: legacySaver,
    model: legacyModel,
    tools,
    profile: profile('tools'),
    artifacts: { prepareDraft, prepareSummary: () => SUMMARY_ID },
  });
  const before = await legacyRuntime.inspectThread(tenantId, conversationId);
  expect(before).toMatchObject({ retired: true, values: { version: 1 } });
  const executeTool = vi.spyOn(tools, 'execute');
  await expect(legacyRuntime.resume(replyBatch)).resolves.toEqual(unavailable);
  await expect(
    legacyRuntime.execute({
      ...replyBatch,
      batchId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa99',
    }),
  ).resolves.toEqual(unavailable);
  expect(legacyModel.calls).toBe(0);
  expect(executeTool).not.toHaveBeenCalled();
  expect(prepareDraft).not.toHaveBeenCalled();
  await expect(
    legacyRuntime.inspectThread(tenantId, conversationId),
  ).resolves.toEqual(before);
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

it('composes the configured fake profile fail-closed without external providers or wired tools', async () => {
  vi.stubEnv('AGENT_PROVIDER', 'fake');
  vi.stubEnv('AGENT_MODEL', 'scripted-v1');
  vi.stubEnv('AGENT_PROFILE', 'tools');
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
        profile('tools'),
        expect.any(AbortSignal),
        expect.objectContaining({ toolCalls: 0 }),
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

it('routes unrecoverable tool failures from updateState to handoff with cause tool_failure', async () => {
  const prepareSummary = vi.fn(() => SUMMARY_ID);
  const failingTools = {
    execute: vi.fn(async (_name, _args, meta) => ({
      kind: 'refused' as const,
      error: {
        code: 'external_dependency' as const,
        reason: 'tool_unavailable',
        requestId: meta.requestId,
      },
    })),
    executeProposal: vi.fn(),
  };
  const executor = runtime({
    model: new ScriptedModel({
      kind: 'proposal',
      proposal: { name: 'listServices', arguments: {} },
    }),
    tools: failingTools,
    profile: profile('tools'),
    artifacts: { prepareDraft: vi.fn(() => DRAFT_ID), prepareSummary },
  });
  await expect(executor.execute(replyBatch)).resolves.toEqual({
    kind: 'handed_off',
    summaryId: SUMMARY_ID,
  });
  expect(prepareSummary).toHaveBeenCalledExactlyOnceWith(
    replyBatch,
    'tool_failure',
  );
});
