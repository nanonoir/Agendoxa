import { emptyCheckpoint, MemorySaver } from '@langchain/langgraph';
import { ExecutionCheckpointSaver } from '../src/modules/agent/infrastructure/checkpoints/execution-checkpoint-saver.js';
import {
  DurableConversationRuntime,
  type DurableRuntimeOptions,
} from '../src/modules/agent/runtime/durable-conversation-runtime.js';
import { conversationThreadKey } from '../src/modules/agent/runtime/runtime-state.js';
import { ScriptedModel } from '../src/modules/agent/runtime/scripted-model.js';
import { CentralizedCustomerToolExecutor } from '../src/modules/agent/tools/index.js';
import { FakeCustomerAuthorityResolver } from './doubles/agent-authority.double.js';
import { FakeServiceCatalogReadPort } from './doubles/agent-read-facades.double.js';
import { gate } from './fixtures/gate.js';
import {
  CLOCK,
  DRAFT_ID,
  replyBatch,
} from './doubles/scripted-conversation-runtime.fixtures.js';

const failed = { kind: 'failed', failure: { code: 'unavailable' } };
const superseded = { kind: 'superseded' };
const timeout = { kind: 'failed', failure: { code: 'timeout' } };

it('distinguishes two conversations with the same control revision', async () => {
  const blocked = {
    ...replyBatch,
    context: {
      ...replyBatch.context,
      conversationId: '469eaa3d-da57-4552-87b1-26683ba83b24',
    },
  };
  const prepareDraft = vi.fn(() => DRAFT_ID);
  const control = vi.fn(
    ({ conversationId }: Pick<typeof blocked.context, 'conversationId'>) =>
      conversationId === replyBatch.context.conversationId,
  );
  const runtime = new DurableConversationRuntime({
    resources: { saver: new MemorySaver(), close: () => Promise.resolve() },
    profile: { provider: 'fake', model: 'scripted-v1', profile: 'direct' },
    now: () => Date.parse(CLOCK),
    control,
    artifacts: { prepareDraft, prepareSummary: () => null },
  });
  try {
    await expect(runtime.execute(blocked)).resolves.toEqual(superseded);
    await expect(runtime.execute(replyBatch)).resolves.toMatchObject({
      kind: 'reply_prepared',
    });
    for (const { sourceMessageIds: _, ...scope } of [
      blocked.context,
      replyBatch.context,
    ]) {
      expect(control).toHaveBeenCalledWith(scope);
    }
    expect(prepareDraft).toHaveBeenCalledOnce();
  } finally {
    await runtime.shutdown();
  }
});

it('shares one budget across the durable and graph checkpoint reads', async () => {
  let now = Date.parse(CLOCK);
  class SlowRead extends MemorySaver {
    override getTuple(...args: Parameters<MemorySaver['getTuple']>) {
      now += 6;
      return super.getTuple(...args);
    }
  }
  const model = new ScriptedModel();
  const prepareDraft = vi.fn(() => DRAFT_ID);
  const runtime = new DurableConversationRuntime({
    resources: { saver: new SlowRead(), close: () => Promise.resolve() },
    profile: { provider: 'fake', model: 'scripted-v1', profile: 'direct' },
    now: () => now,
    budgetMs: 10,
    model,
    control: () => true,
    artifacts: { prepareDraft, prepareSummary: () => null },
  });
  try {
    await expect(runtime.execute(replyBatch)).resolves.toEqual({
      kind: 'failed',
      failure: { code: 'timeout' },
    });
    expect(model.calls).toBe(0);
    expect(prepareDraft).not.toHaveBeenCalled();
  } finally {
    await runtime.shutdown();
  }
});

it('returns timeout while a checkpoint write is blocked, without releasing its fence', async () => {
  const entered = gate();
  const release = gate();
  const persisted = vi.fn();
  class BlockedWriteSaver extends MemorySaver {
    override async put(...args: Parameters<MemorySaver['put']>) {
      if (args[2].source === 'input') {
        entered.resolve();
        await release.promise;
        const config = await super.put(...args);
        persisted();
        return config;
      }
      return super.put(...args);
    }
  }
  const close = vi.fn(() => Promise.resolve());
  const model = new ScriptedModel();
  const prepareDraft = vi.fn(() => DRAFT_ID);
  const runtime = new DurableConversationRuntime({
    resources: { saver: new BlockedWriteSaver(), close },
    profile: { provider: 'fake', model: 'scripted-v1', profile: 'direct' },
    now: () => Date.parse(CLOCK),
    budgetMs: 150,
    model,
    control: () => true,
    authorizePurge: () => true,
    artifacts: { prepareDraft, prepareSummary: () => null },
  });
  const work = runtime.execute(replyBatch);
  try {
    await entered.promise;
    await expect(work).resolves.toEqual(timeout);
    expect(persisted).not.toHaveBeenCalled();
    await expect(runtime.execute(newer)).resolves.toEqual(failed);
    await expect(runtime.resume(replyBatch)).resolves.toEqual(failed);
    await expect(runtime.purge(replyBatch.context)).rejects.toMatchObject({
      reason: 'busy',
    });
    const closed = runtime.shutdown();
    await Promise.resolve();
    expect(close).not.toHaveBeenCalled();
    release.resolve();
    await closed;
    expect(persisted).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(model.calls).toBe(0);
    expect(prepareDraft).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await runtime.shutdown();
  }
});

it('drains a pending checkpoint write even when another write failed', async () => {
  const pending = gate();
  const entered = gate();
  class FlakySaver extends MemorySaver {
    override put(...args: Parameters<MemorySaver['put']>) {
      if (!this.started) {
        this.started = true;
        return Promise.reject(new Error('write failed'));
      }
      entered.resolve();
      return pending.promise.then(() => super.put(...args));
    }
    private started = false;
  }
  const saver = new ExecutionCheckpointSaver(new FlakySaver());
  const config = { configurable: { thread_id: 'thread-a', checkpoint_ns: '' } };
  const write = () =>
    saver.put(
      config,
      emptyCheckpoint(),
      { source: 'loop', step: 0, parents: {} },
      {},
    );
  const finalized = vi.fn();
  const scoped = saver
    .run('thread-a', 'batch-a', async () => {
      await Promise.all([write(), write()]);
    })
    .finally(finalized);
  const rejected = expect(scoped).rejects.toThrow('write failed');
  try {
    await entered.promise;
    expect(finalized).not.toHaveBeenCalled();
  } finally {
    pending.resolve();
    await rejected;
  }
  expect(finalized).toHaveBeenCalledOnce();
  await expect(write()).rejects.toThrow('Checkpoint scope closed');
  await expect(saver.hasBatch('thread-a', 'batch-a')).resolves.toBe(true);
});

it('validates the batch fingerprint and does not materialize duplicate artifacts', async () => {
  const model = new ScriptedModel();
  const prepareDraft = vi.fn(() => DRAFT_ID);
  let current = true;
  const close = vi.fn(() => Promise.resolve());
  const runtime = new DurableConversationRuntime({
    resources: { saver: new MemorySaver(), close },
    profile: { provider: 'fake', model: 'scripted-v1', profile: 'direct' },
    model,
    now: () => Date.parse(CLOCK),
    control: () => current,
    artifacts: { prepareDraft, prepareSummary: () => null },
  });
  try {
    await expect(runtime.execute(replyBatch)).resolves.toMatchObject({
      kind: 'reply_prepared',
    });
    await expect(runtime.purge(replyBatch.context)).rejects.toMatchObject({
      reason: 'unauthorized',
    });
    await expect(
      runtime.execute({
        ...replyBatch,
        messageIds: ['469eaa3d-da57-4552-87b1-26683ba83b24'],
      }),
    ).resolves.toEqual(failed);
    await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
    await expect(runtime.resume(replyBatch)).resolves.toEqual(failed);
    current = false;
    await expect(runtime.execute(replyBatch)).resolves.toEqual(superseded);
    expect(prepareDraft).toHaveBeenCalledOnce();
    expect(model.calls).toBe(1);
  } finally {
    await runtime.shutdown();
    await runtime.shutdown();
  }
  expect(close).toHaveBeenCalledOnce();
  await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
});

it('does not persist private details when the control check fails inside the graph', async () => {
  const model = new ScriptedModel();
  const control = vi
    .fn(() => true)
    .mockReturnValueOnce(true)
    .mockImplementationOnce(() => {
      throw new Error('private-control-error-sentinel');
    });
  const runtime = new DurableConversationRuntime({
    resources: { saver: new MemorySaver(), close: () => Promise.resolve() },
    profile: { provider: 'fake', model: 'scripted-v1', profile: 'direct' },
    model,
    control,
    now: () => Date.parse(CLOCK),
  });
  try {
    await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
    const { tenantId, conversationId } = replyBatch.context;
    const snapshot = await runtime.readThread(tenantId, conversationId);
    expect(snapshot.values).toMatchObject({
      route: 'failed',
      failureCode: 'unavailable',
    });
    expect(JSON.stringify(snapshot)).not.toContain(
      'private-control-error-sentinel',
    );
    expect(model.calls).toBe(0);
  } finally {
    await runtime.shutdown();
  }
});

/** Rejects saver writes from a chosen point, in the order LangGraph issues them. */
class CutSaver extends MemorySaver {
  private cut?: (write: 'put' | 'putWrites') => boolean;

  /** Every write fails from the nth one on, like a lost connection. */
  loseFrom(nth: number) {
    let count = 0;
    this.cut = () => ++count >= nth;
  }

  /** Only the nth pending-writes call fails; checkpoints keep committing. */
  loseWrites(nth: number) {
    let count = 0;
    this.cut = (write) => write === 'putWrites' && ++count === nth;
  }

  restore() {
    this.cut = undefined;
  }

  override put(...args: Parameters<MemorySaver['put']>) {
    return this.cut?.('put')
      ? Promise.reject(new Error('cut'))
      : super.put(...args);
  }

  override putWrites(...args: Parameters<MemorySaver['putWrites']>) {
    return this.cut?.('putWrites')
      ? Promise.reject(new Error('cut'))
      : super.putWrites(...args);
  }
}

const SERVICE_ID = '99999999-9999-4999-8999-999999999991';
const RESOURCE_ID = '88888888-8888-4888-8888-888888888881';
const expectedServicesOutcome = {
  kind: 'ok',
  tool: 'listServices',
  value: {
    items: [
      { id: SERVICE_ID, name: 'Corte', durationMinutes: 30, price: '8000.00' },
    ],
  },
} as const;

function cutRuntime(
  pending: typeof replyBatch | null = replyBatch,
  saver = new CutSaver(),
  resolvePendingBatch: DurableRuntimeOptions['resolvePendingBatch'] = ({
    batchId,
  }) => (pending?.batchId === batchId ? pending : undefined),
  bookingEvidence?: DurableRuntimeOptions['bookingEvidence'],
) {
  const model = new ScriptedModel();
  const prepareDraft = vi.fn(() => DRAFT_ID);
  const clock = { now: Date.parse(CLOCK), revoked: '' };
  const tools = new CentralizedCustomerToolExecutor({
    authority: new FakeCustomerAuthorityResolver([
      {
        tenantId: replyBatch.context.tenantId,
        connectionId: replyBatch.context.connectionId,
        scope: { kind: 'GENERAL' },
        activeRequesters: [replyBatch.context.requesterId],
      },
    ]),
    ports: {
      serviceCatalog: new FakeServiceCatalogReadPort([
        {
          tenantId: replyBatch.context.tenantId,
          id: SERVICE_ID,
          name: 'Corte',
          durationMinutes: 30,
          price: '8000.00',
          active: true,
          compatibleResourceIds: [RESOURCE_ID],
        },
      ]),
    },
  });
  const runtime = new DurableConversationRuntime({
    resources: { saver, close: () => Promise.resolve() },
    profile: { provider: 'fake', model: 'scripted-v1', profile: 'tools' },
    model,
    tools,
    budgetMs: 1_000,
    now: () => clock.now,
    control: ({ controlRevision }) => controlRevision !== clock.revoked,
    authorizePurge: ({ tenantId, conversationId }) =>
      tenantId === replyBatch.context.tenantId &&
      conversationId === replyBatch.context.conversationId,
    resolvePendingBatch,
    bookingEvidence,
    artifacts: { prepareDraft, prepareSummary: () => null },
  });
  const { tenantId, conversationId } = replyBatch.context;
  const read = () => runtime.readThread(tenantId, conversationId);
  return { saver, model, prepareDraft, clock, runtime, read, tools };
}

const newer = {
  ...replyBatch,
  batchId: '00000000-0000-4000-8000-0000000000aa',
};
const prepared = { kind: 'reply_prepared', draftId: DRAFT_ID };

it.each([1, 2])(
  'admits a replacement of a retired v%s checkpoint only when compatible',
  async (version) => {
    const { runtime, saver, model, tools, prepareDraft } = cutRuntime();
    const { tenantId, conversationId } = replyBatch.context;
    const config = {
      configurable: {
        thread_id: conversationThreadKey(tenantId, conversationId),
        checkpoint_ns: '',
      },
    };
    const seed = emptyCheckpoint();
    const retiredMetadata = {
      source: 'update' as const,
      step: 0,
      parents: {},
      agentBatchId: replyBatch.batchId,
      agentRetiredBatchId: replyBatch.batchId,
    };
    await saver.put(
      config,
      {
        ...seed,
        channel_values: { version },
        channel_versions: { version: 1 },
      },
      retiredMetadata,
    );
    const before = await saver.getTuple(config);
    const execute = vi.spyOn(tools, 'execute');
    try {
      if (version === 1) {
        await expect(runtime.execute(newer)).resolves.toEqual(failed);
        expect(model.calls).toBe(0);
        expect(execute).not.toHaveBeenCalled();
        expect(prepareDraft).not.toHaveBeenCalled();
        await expect(saver.getTuple(config)).resolves.toEqual(before);
        await runtime.purge(replyBatch.context);
      }
      await expect(runtime.execute(newer)).resolves.toMatchObject(prepared);
      expect(model.calls).toBe(2);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(prepareDraft).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.shutdown();
    }
  },
);

it.each([
  { route: 'failed', failureCode: 'timeout', toolCalls: 0 },
  { route: 'failed', failureCode: 'unavailable', toolCalls: 1 },
  { route: 'superseded', failureCode: '', toolCalls: 0 },
])('preserves an ambiguous terminal v2 checkpoint: %j', async (terminal) => {
  const { runtime, saver, model, tools, prepareDraft } = cutRuntime();
  const { tenantId, conversationId } = replyBatch.context;
  const config = {
    configurable: {
      thread_id: conversationThreadKey(tenantId, conversationId),
      checkpoint_ns: '',
    },
  };
  const values = {
    version: 2,
    batchId: replyBatch.batchId,
    // v2 could clear these even when a command was admitted.
    pendingTool: null,
    toolOutcome: null,
    ...terminal,
  };
  const versions = Object.fromEntries(
    Object.keys(values).map((key) => [key, 1]),
  );
  const metadata = {
    source: 'loop' as const,
    step: 1,
    parents: {},
    agentBatchId: replyBatch.batchId,
  };
  try {
    await saver.put(
      config,
      {
        ...emptyCheckpoint(),
        channel_values: values,
        channel_versions: versions,
      },
      metadata,
    );
    const before = await saver.getTuple(config);
    const execute = vi.spyOn(tools, 'execute');
    await expect(runtime.execute(newer)).resolves.toEqual(failed);
    expect(model.calls).toBe(0);
    expect(execute).not.toHaveBeenCalled();
    expect(prepareDraft).not.toHaveBeenCalled();
    await expect(saver.getTuple(config)).resolves.toEqual(before);
  } finally {
    await runtime.shutdown();
  }
});

it.each([false, true])(
  'retries a new batch after input-only retirement and a failed write (prior completed batch: %s)',
  async (hasHistory) => {
    let cutNewInput = false;
    class InputCutSaver extends CutSaver {
      override put(...args: Parameters<CutSaver['put']>) {
        if (cutNewInput && args[2].source === 'input') {
          return Promise.reject(new Error('new checkpoint connection lost'));
        }
        return super.put(...args);
      }
    }
    const { runtime, saver, prepareDraft, clock, read } = cutRuntime(
      replyBatch,
      new InputCutSaver(),
    );
    try {
      if (hasHistory) {
        const prior = {
          ...replyBatch,
          batchId: '00000000-0000-4000-8000-0000000000ac',
        };
        await expect(runtime.execute(prior)).resolves.toMatchObject(prepared);
        prepareDraft.mockClear();
      }
      saver.loseFrom(2);
      await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
      saver.restore();
      await expect(read()).resolves.toMatchObject({
        metadata: { source: 'input' },
      });
      clock.now += 1_000;
      cutNewInput = true;
      await expect(runtime.execute(newer)).resolves.toEqual(failed);
      expect(prepareDraft).not.toHaveBeenCalled();
      cutNewInput = false;
      await expect(runtime.resume(replyBatch)).resolves.toEqual(superseded);
      await expect(runtime.execute(newer)).resolves.toMatchObject(prepared);
      expect(prepareDraft).toHaveBeenCalledExactlyOnceWith(
        newer,
        expectedServicesOutcome,
      );
    } finally {
      await runtime.shutdown();
    }
  },
);

it('preserves inconsistent pending state instead of retiring it for a newer batch', async () => {
  class MismatchedSaver extends CutSaver {
    override put(...args: Parameters<CutSaver['put']>) {
      const [config, checkpoint, metadata] = args;
      const mismatched = { ...metadata, agentBatchId: newer.batchId };
      return super.put(config, checkpoint, mismatched);
    }
  }
  const { saver, model, prepareDraft, clock, runtime, read } = cutRuntime(
    replyBatch,
    new MismatchedSaver(),
  );
  try {
    saver.loseFrom(20);
    await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
    saver.restore();
    const { config } = await read();
    const before = await saver.getTuple(config);
    expect(before?.metadata).toMatchObject({ agentBatchId: newer.batchId });
    expect(before?.checkpoint.channel_values).toMatchObject({
      batchId: replyBatch.batchId,
    });
    clock.now += 1_000;
    await expect(
      runtime.execute({
        ...newer,
        batchId: '00000000-0000-4000-8000-0000000000ab',
      }),
    ).resolves.toEqual(failed);
    await expect(read()).resolves.toMatchObject({ config });
    await expect(saver.getTuple(config)).resolves.toEqual(before);
    expect(model.calls).toBe(2);
    // Only the original attempt prepared its draft, before the lost write.
    expect(prepareDraft).toHaveBeenCalledOnce();
  } finally {
    await runtime.shutdown();
  }
});

it('does not retire expired work without the original trusted batch', async () => {
  const { saver, model, prepareDraft, clock, runtime, read } = cutRuntime(null);
  try {
    saver.loseFrom(20);
    await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
    saver.restore();
    const before = await read();
    clock.now += 1_000;
    await expect(runtime.execute(newer)).resolves.toEqual(failed);
    await expect(read()).resolves.toEqual(before);
    expect(model.calls).toBe(2);
    expect(prepareDraft).toHaveBeenCalledOnce();
  } finally {
    await runtime.shutdown();
  }
});

it('retires an owner-recovered draft before the deadline without rerunning its batch', async () => {
  let batch = { ...replyBatch, deadlineAt: '2099-01-01T00:00:00Z' };
  const resolve = vi.fn(async () => ({
    batch,
    proof: 'artifact_materialized' as const,
  }));
  const { saver, model, prepareDraft, runtime, tools } = cutRuntime(
    null,
    new CutSaver(),
    resolve,
  );
  const execute = vi.spyOn(tools, 'execute');
  try {
    saver.loseFrom(20);
    await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
    saver.restore();
    await expect(runtime.execute(newer)).resolves.toEqual(failed);
    batch = replyBatch;
    await expect(runtime.execute(newer)).resolves.toMatchObject(prepared);
    expect(resolve).toHaveBeenLastCalledWith(
      {
        tenantId: replyBatch.context.tenantId,
        conversationId: replyBatch.context.conversationId,
        batchId: replyBatch.batchId,
      },
      expect.any(AbortSignal),
    );
    await expect(runtime.resume(replyBatch)).resolves.toEqual(failed);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(model.calls).toBe(4);
    expect(prepareDraft.mock.calls).toEqual([
      [replyBatch, expectedServicesOutcome],
      [newer, expectedServicesOutcome],
    ]);
  } finally {
    await runtime.shutdown();
  }
});

it.each(['confirmed', 'absent', 'refused'] as const)(
  'uses owner evidence and preserves an unresolved mutation on retirement (%s)',
  async (mode) => {
    const evidence = vi.fn(
      (
        ...args: Parameters<
          NonNullable<DurableRuntimeOptions['bookingEvidence']>
        >
      ) => mode === 'confirmed' && args[1].kind === 'booking_change',
    );
    const { saver, model, prepareDraft, runtime, read, tools } = cutRuntime(
      null,
      new CutSaver(),
      async () => ({ batch: replyBatch, proof: 'terminal' }),
      mode === 'absent' ? undefined : evidence,
    );
    const operation = {
      kind: 'proposal',
      proposal: {
        name: 'cancelOwnBooking',
        arguments: { bookingId: SERVICE_ID, confirmationId: RESOURCE_ID },
      },
    } as const;
    vi.spyOn(model, 'interpret')
      .mockResolvedValueOnce({
        kind: 'proposal',
        proposal: { name: 'listOwnBookings', arguments: {} },
      })
      .mockResolvedValueOnce({ kind: 'reply' })
      .mockResolvedValueOnce({
        kind: 'proposal',
        proposal: {
          name: 'prepareCustomerAction',
          arguments: { action: { kind: 'CANCEL', bookingId: SERVICE_ID } },
        },
      })
      .mockResolvedValue(operation);
    const execute = vi
      .spyOn(tools, 'execute')
      .mockResolvedValueOnce({
        kind: 'ok',
        value: {
          items: [
            {
              id: SERVICE_ID,
              serviceName: 'Corte',
              resourceName: 'Recurso',
              startAt: '2026-12-12T12:00:00Z',
              endAt: '2026-12-12T12:30:00Z',
              status: 'CONFIRMED',
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        value: { confirmationId: RESOURCE_ID, summary: 'Cancelación' },
      })
      .mockRejectedValueOnce(new Error('result unavailable'));
    try {
      for (const suffix of ['ab', 'ac']) {
        await expect(
          runtime.execute({
            ...replyBatch,
            batchId: `00000000-0000-4000-8000-0000000000${suffix}`,
          }),
        ).resolves.toMatchObject(prepared);
      }
      prepareDraft.mockClear();
      execute.mockClear();
      if (mode !== 'confirmed') {
        await expect(runtime.execute(replyBatch)).resolves.toMatchObject(
          prepared,
        );
        expect(execute).not.toHaveBeenCalled();
        expect(prepareDraft).toHaveBeenCalledWith(
          replyBatch,
          expect.objectContaining({ reason: 'customer_evidence_required' }),
        );
        return;
      }
      saver.loseFrom(12);
      await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
      expect(evidence).toHaveBeenCalledWith(
        replyBatch,
        {
          kind: 'booking_change',
          change: {
            batchId: '00000000-0000-4000-8000-0000000000ac',
            action: { kind: 'CANCEL', bookingId: SERVICE_ID },
            confirmationId: RESOURCE_ID,
            lateAcceptanceId: null,
          },
        },
        expect.any(AbortSignal),
      );
      saver.restore();
      const unresolved = (await read()).values.booking?.unresolved;
      expect(unresolved).toMatchObject({ tool: 'cancelOwnBooking' });
      await expect(runtime.execute(newer)).resolves.toMatchObject(prepared);
      expect(execute).toHaveBeenCalledOnce();
      expect(prepareDraft).toHaveBeenCalledExactlyOnceWith(newer, {
        kind: 'refused',
        tool: 'cancelOwnBooking',
        code: 'conflict',
        reason: 'reconciliation_required',
      });
      expect((await read()).values.booking?.unresolved).toEqual(unresolved);
    } finally {
      await runtime.shutdown();
    }
  },
);

// `cut` is the first write lost. Order: put(input), writes(input), put(step 0),
// then writes/put for loadContext (4), checkControl (6), reason (8),
// validateAction (10), executeTool (12), updateState (14), checkControl (16),
// reason (18) and prepareReply (20).
it.each([
  { cut: 2, next: ['__start__'], tasks: ['__start__'], modelCalls: 2 },
  { cut: 3, next: [], tasks: ['__start__'], modelCalls: 2 },
  { cut: 8, next: ['reason'], tasks: ['reason'], modelCalls: 3 },
  { cut: 9, next: [], tasks: ['reason'], modelCalls: 2 },
  { cut: 12, next: ['executeTool'], tasks: ['executeTool'], modelCalls: 2 },
  { cut: 13, next: [], tasks: ['executeTool'], modelCalls: 1, drafts: 0 },
  // The runtime has no payload or owner-proven artifact on this resume.
  {
    cut: 20,
    next: ['prepareReply'],
    tasks: ['prepareReply'],
    modelCalls: 2,
  },
  { cut: 21, next: [], tasks: ['prepareReply'], modelCalls: 2 },
])(
  'resumes unfinished work when writes are lost from number $cut',
  async ({ cut, next, tasks, modelCalls, drafts = 1 }) => {
    const { saver, model, prepareDraft, runtime, read, tools } = cutRuntime();
    const execute = vi.spyOn(tools, 'execute');
    try {
      saver.loseFrom(cut);
      await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
      saver.restore();
      const stored = await read();
      expect(stored.next).toEqual(next);
      expect(stored.tasks.map((task) => task.name)).toEqual(tasks);
      await expect(runtime.execute(newer)).resolves.toEqual(failed);

      const lostOutcome = cut === 13 || cut === 20;
      await expect(runtime.resume(replyBatch)).resolves.toMatchObject(
        lostOutcome ? failed : prepared,
      );
      expect(prepareDraft.mock.calls).toEqual(
        Array.from({ length: drafts }, () => [
          replyBatch,
          expectedServicesOutcome,
        ]),
      );
      expect(execute).toHaveBeenCalledTimes(cut === 12 ? 2 : 1);
      expect(model.calls).toBe(modelCalls);
      await expect(read()).resolves.toMatchObject({
        next: [],
        tasks: [],
        values: { toolCalls: 1, route: lostOutcome ? 'failed' : 'reply' },
      });
    } finally {
      await runtime.shutdown();
    }
  },
);

it('fails a finished reply it cannot prove and does not recreate its artifact', async () => {
  const { saver, model, prepareDraft, runtime, read } = cutRuntime();
  try {
    saver.loseWrites(10);
    await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
    saver.restore();
    await expect(read()).resolves.toMatchObject({
      next: [],
      tasks: [],
      values: { route: 'reply' },
    });
    await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
    await expect(runtime.resume(replyBatch)).resolves.toEqual(failed);
    expect(prepareDraft).toHaveBeenCalledOnce();
    expect(model.calls).toBe(2);
  } finally {
    await runtime.shutdown();
  }
});

it.each(
  [2, 3, 8, 9, 12, 13, 20, 21].flatMap((cut) =>
    (['expired', 'revoked'] as const).map((reason) => ({ cut, reason })),
  ),
)(
  'retires $reason work cut at write $cut before running a new batch',
  async ({ cut, reason }) => {
    const old = {
      ...replyBatch,
      context: { ...replyBatch.context, controlRevision: 'old-revision' },
    };
    const { saver, prepareDraft, clock, runtime, read } = cutRuntime(old);
    try {
      saver.loseFrom(cut);
      await expect(runtime.execute(old)).resolves.toEqual(failed);
      saver.restore();
      if (reason === 'expired') clock.now += 1_000;
      else clock.revoked = 'old-revision';
      await expect(runtime.resume(newer)).resolves.toEqual(failed);

      await expect(runtime.execute(newer)).resolves.toMatchObject(prepared);
      // From write 20 on, the old reply step had already prepared its draft.
      expect(prepareDraft.mock.calls).toEqual(
        (cut >= 20 ? [old, newer] : [newer]).map((batch) => [
          batch,
          expectedServicesOutcome,
        ]),
      );
      await expect(runtime.execute(old)).resolves.toEqual(superseded);

      // The old tool never ran during retirement: only saved results remain.
      const oldOutcomes: unknown[] = [];
      for await (const tuple of saver.list(
        {
          configurable: {
            thread_id: (await read()).config.configurable?.thread_id,
          },
        },
        { filter: { agentBatchId: old.batchId } },
      ))
        oldOutcomes.push(
          tuple.checkpoint.channel_values['toolOutcome'] ?? null,
        );
      expect(oldOutcomes.some((outcome) => outcome !== null)).toBe(cut >= 13);
    } finally {
      await runtime.shutdown();
    }
  },
);

it('does not run a newer input under the previous batch identity', async () => {
  const { saver, model, prepareDraft, runtime } = cutRuntime();
  try {
    await expect(runtime.execute(replyBatch)).resolves.toMatchObject(prepared);
    saver.loseFrom(2);
    await expect(runtime.execute(newer)).resolves.toEqual(failed);
    saver.restore();
    await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
    await expect(runtime.resume(replyBatch)).resolves.toEqual(failed);
    expect(model.calls).toBe(2);
    await expect(runtime.resume(newer)).resolves.toMatchObject(prepared);
    expect(prepareDraft).toHaveBeenCalledTimes(2);
    expect(model.calls).toBe(4);
  } finally {
    await runtime.shutdown();
  }
});

it('retires a pending timeout before its deadline passes', async () => {
  const { saver, model, prepareDraft, runtime } = cutRuntime();
  const aborted = Object.assign(new Error('cancelled'), { name: 'AbortError' });
  vi.spyOn(model, 'interpret').mockRejectedValueOnce(aborted);
  try {
    saver.loseFrom(9);
    await expect(runtime.execute(replyBatch)).resolves.toEqual(failed);
    saver.restore();
    await expect(runtime.execute(newer)).resolves.toMatchObject(prepared);
    expect(prepareDraft).toHaveBeenCalledExactlyOnceWith(
      newer,
      expectedServicesOutcome,
    );
  } finally {
    await runtime.shutdown();
  }
});
