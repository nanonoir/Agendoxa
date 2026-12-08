import { MemorySaver } from '@langchain/langgraph';
import {
  compileConversationGraph,
  GraphConversationRuntime,
  initialConversationState,
  threadRunConfig,
} from '../src/modules/agent/runtime/conversation-graph.js';
import { conversationThreadKey } from '../src/modules/agent/runtime/runtime-state.js';
import { ScriptedModel } from '../src/modules/agent/runtime/scripted-model.js';
import {
  CLOCK,
  replyBatch,
} from './doubles/scripted-conversation-runtime.fixtures.js';

it('includes the first checkpoint read in the budget without running the model or artifacts', async () => {
  let now = Date.parse(CLOCK);
  class SlowRead extends MemorySaver {
    override getTuple(...args: Parameters<MemorySaver['getTuple']>) {
      now += 10;
      return super.getTuple(...args);
    }
  }
  const model = new ScriptedModel();
  const artifactCalls: string[] = [];
  const runtime = new GraphConversationRuntime({
    checkpointer: new SlowRead(),
    profile: { provider: 'fake', model: 'scripted-v1', profile: 'calculator' },
    model,
    budgetMs: 10,
    now: () => now,
    artifacts: {
      prepareDraft() {
        artifactCalls.push('draft');
        return null;
      },
      prepareSummary() {
        artifactCalls.push('summary');
        return null;
      },
    },
  });
  await expect(runtime.execute(replyBatch)).resolves.toEqual({
    kind: 'failed',
    failure: { code: 'timeout' },
  });
  expect(model.calls).toBe(0);
  expect(artifactCalls).toEqual([]);
});

it('persists only validated operands before the tool and resumes without calling the model again', async () => {
  const checkpointer = new MemorySaver();
  const model = new ScriptedModel();
  const profile = {
    provider: 'fake',
    model: 'scripted-v1',
    profile: 'calculator',
  } as const;
  const now = () => Date.parse(CLOCK);
  const { tenantId, conversationId } = replyBatch.context;
  const config = threadRunConfig(
    conversationThreadKey(tenantId, conversationId),
    new AbortController().signal,
  );
  const graph = compileConversationGraph(checkpointer, model, profile, now);
  await graph.invoke(initialConversationState(replyBatch, now() + 5_000), {
    ...config,
    interruptBefore: ['tool'],
  });
  const snapshot = await graph.getState(config);
  expect(snapshot).toMatchObject({
    next: ['tool'],
    values: { operands: [2, 3], toolCalls: 0 },
  });
  expect(JSON.stringify(snapshot)).not.toContain('demo_sum');

  const replacement = compileConversationGraph(
    checkpointer,
    model,
    profile,
    now,
  );
  await expect(replacement.invoke(null, config)).resolves.toMatchObject({
    route: 'reply',
    toolCalls: 1,
    toolSum: 5,
  });
  expect(model.calls).toBe(1);
});
