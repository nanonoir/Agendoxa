import { MemorySaver } from '@langchain/langgraph';
import {
  compileConversationGraph,
  initialConversationState,
  threadRunConfig,
} from '../src/modules/agent/runtime/conversation-graph.js';
import { conversationThreadKey } from '../src/modules/agent/runtime/runtime-state.js';
import { ScriptedModel } from '../src/modules/agent/runtime/scripted-model.js';
import {
  CLOCK,
  replyBatch,
} from './doubles/scripted-conversation-runtime.fixtures.js';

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
