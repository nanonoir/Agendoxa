import { MemorySaver } from '@langchain/langgraph';
import {
  compileConversationGraph,
  GraphConversationRuntime,
  initialConversationState,
  threadRunConfig,
} from '../src/modules/agent/runtime/conversation-graph.js';
import { conversationThreadKey } from '../src/modules/agent/runtime/runtime-state.js';
import { ScriptedModel } from '../src/modules/agent/runtime/scripted-model.js';
import { CentralizedCustomerToolExecutor } from '../src/modules/agent/tools/index.js';
import { FakeCustomerAuthorityResolver } from './doubles/agent-authority.double.js';
import { FakeServiceCatalogReadPort } from './doubles/agent-read-facades.double.js';
import {
  CLOCK,
  replyBatch,
} from './doubles/scripted-conversation-runtime.fixtures.js';

const SERVICE_ID = '99999999-9999-4999-8999-999999999991';
const RESOURCE_ID = '88888888-8888-4888-8888-888888888881';
const REQUEST_ID = '77777777-7777-4777-8777-777777777771';

function scriptedTools(batch = replyBatch) {
  return new CentralizedCustomerToolExecutor({
    authority: new FakeCustomerAuthorityResolver([
      {
        tenantId: batch.context.tenantId,
        connectionId: batch.context.connectionId,
        scope: { kind: 'GENERAL' },
        activeRequesters: [batch.context.requesterId],
      },
    ]),
    ports: {
      serviceCatalog: new FakeServiceCatalogReadPort([
        {
          tenantId: batch.context.tenantId,
          id: SERVICE_ID,
          name: 'Corte',
          durationMinutes: 30,
          price: '8000.00',
          active: true,
          compatibleResourceIds: [RESOURCE_ID],
          staffOnlyNotes: 'INTERNAL-GRAPH-SENTINEL',
        },
      ]),
    },
  });
}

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
    profile: { provider: 'fake', model: 'scripted-v1', profile: 'tools' },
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

it('persists only validated tool proposal before execution and resumes without calling the model again', async () => {
  const checkpointer = new MemorySaver();
  const model = new ScriptedModel();
  const profile = {
    provider: 'fake',
    model: 'scripted-v1',
    profile: 'tools',
  } as const;
  const now = () => Date.parse(CLOCK);
  const { tenantId, conversationId } = replyBatch.context;
  const config = threadRunConfig(
    conversationThreadKey(tenantId, conversationId),
    new AbortController().signal,
    { batch: replyBatch, tools: scriptedTools(), requestId: REQUEST_ID },
  );
  const graph = compileConversationGraph(checkpointer, model, profile, now);
  await graph.invoke(initialConversationState(replyBatch, now() + 5_000), {
    ...config,
    interruptBefore: ['tool'],
  });
  const snapshot = await graph.getState(config);
  expect(snapshot).toMatchObject({
    next: ['tool'],
    values: {
      version: 2,
      pendingTool: { name: 'listServices', arguments: {} },
      toolCalls: 0,
    },
  });
  expect(JSON.stringify(snapshot)).not.toContain('INTERNAL-GRAPH-SENTINEL');

  const replacement = compileConversationGraph(
    checkpointer,
    model,
    profile,
    now,
  );
  const resumed = await replacement.invoke(null, config);
  expect(resumed).toMatchObject({
    route: 'reply',
    toolCalls: 1,
    pendingTool: null,
    toolOutcome: {
      kind: 'ok',
      tool: 'listServices',
      value: {
        items: [
          {
            id: SERVICE_ID,
            name: 'Corte',
            durationMinutes: 30,
            price: '8000.00',
          },
        ],
      },
    },
  });
  expect(JSON.stringify(resumed)).not.toContain('INTERNAL-GRAPH-SENTINEL');
  expect(model.calls).toBe(1);
});
