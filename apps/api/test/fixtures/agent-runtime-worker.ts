// Test process fixture. Inputs are synthetic and scoped to a disposable database.
import { Test } from '@nestjs/testing';
import {
  ConversationRuntimeFacade,
  type ConversationBatch,
} from '../../src/modules/agent/index.js';
import { DurableAgentModule } from '../../src/modules/agent/durable-agent.module.js';
import { ScriptedModel } from '../../src/modules/agent/runtime/scripted-model.js';

const batch = JSON.parse(
  process.env.AGENT_TEST_BATCH ?? '{}',
) as ConversationBatch;
const pause = process.env.AGENT_TEST_MODE === 'pause';
const model = new ScriptedModel();
const draftId = '469eaa3d-da57-4552-87b1-26683ba83b24';
let sum: number | undefined;
const moduleRef = await Test.createTestingModule({
  imports: [
    DurableAgentModule.register({
      connectionString: process.env.AGENT_TEST_DATABASE ?? '',
      profile: {
        provider: 'fake',
        model: 'scripted-v1',
        profile: 'calculator',
      },
      model,
      control: () => true,
      interruptBeforeTool: pause,
      artifacts: {
        prepareDraft: (_batch, calculation) => {
          sum = calculation?.sum;
          return draftId;
        },
        prepareSummary: () => null,
      },
    }),
  ],
}).compile();
try {
  const outcome = await moduleRef
    .get(ConversationRuntimeFacade)
    .runBatch(batch);
  console.log(
    JSON.stringify({ pid: process.pid, outcome, modelCalls: model.calls, sum }),
  );
} finally {
  await moduleRef.close();
}
