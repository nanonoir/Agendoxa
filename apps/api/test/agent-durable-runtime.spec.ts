import { emptyCheckpoint, MemorySaver } from '@langchain/langgraph';
import { ExecutionCheckpointSaver } from '../src/modules/agent/infrastructure/checkpoints/execution-checkpoint-saver.js';
import { DurableConversationRuntime } from '../src/modules/agent/runtime/durable-conversation-runtime.js';
import { ScriptedModel } from '../src/modules/agent/runtime/scripted-model.js';
import { gate } from './fixtures/gate.js';
import {
  CLOCK,
  DRAFT_ID,
  replyBatch,
} from './doubles/scripted-conversation-runtime.fixtures.js';

const failed = { kind: 'failed', failure: { code: 'unavailable' } };
const superseded = { kind: 'superseded' };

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
    for (const { tenantId, connectionId, conversationId, controlRevision } of [
      blocked.context,
      replyBatch.context,
    ]) {
      expect(control).toHaveBeenCalledWith({
        tenantId,
        connectionId,
        conversationId,
        controlRevision,
      });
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
    await expect(runtime.resume(replyBatch)).resolves.toEqual(superseded);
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
