// Test process fixture. Inputs are synthetic and scoped to a disposable database.
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import {
  ConversationRuntimeFacade,
  type ConversationBatch,
} from '../../src/modules/agent/index.js';
import { DurableAgentModule } from '../../src/modules/agent/durable-agent.module.js';
import { ScriptedModel } from '../../src/modules/agent/runtime/scripted-model.js';
import { CentralizedCustomerToolExecutor } from '../../src/modules/agent/tools/index.js';
import { FakeCustomerAuthorityResolver } from '../doubles/agent-authority.double.js';
import { FakeServiceCatalogReadPort } from '../doubles/agent-read-facades.double.js';

const batch = JSON.parse(
  process.env.AGENT_TEST_BATCH ?? '{}',
) as ConversationBatch;
const pause = process.env.AGENT_TEST_MODE === 'pause';
const crash = process.env.AGENT_TEST_MODE === 'crash';
const crashOnInput = process.env.AGENT_TEST_MODE === 'crash-input';
const connectionString = process.env.AGENT_TEST_DATABASE ?? '';
const pool =
  crash || crashOnInput ? new pg.Pool({ connectionString, max: 1 }) : undefined;
class CrashBeforeCheckpoint extends PostgresSaver {
  override put(...args: Parameters<PostgresSaver['put']>) {
    // Prevent the next full checkpoint from winning the race against writes.
    if (args[1].channel_values.route === 'tool')
      return new Promise<never>(() => {});
    return super.put(...args);
  }

  override async putWrites(...args: Parameters<PostgresSaver['putWrites']>) {
    await super.putWrites(...args);
    if (
      args[1].some(
        ([channel, value]) => channel === 'route' && value === 'tool',
      )
    ) {
      process.exit(71);
    }
  }
}
class CrashAfterInputCheckpoint extends PostgresSaver {
  override async put(...args: Parameters<PostgresSaver['put']>) {
    const saved = await super.put(...args);
    // LangGraph chains puts, so no later checkpoint starts before this returns.
    if (args[2].source === 'input') process.exit(72);
    return saved;
  }

  // Writes of the __start__ task race the input put: never persist them.
  override putWrites() {
    return new Promise<never>(() => {});
  }
}
const Saver = crashOnInput ? CrashAfterInputCheckpoint : CrashBeforeCheckpoint;
const model = new ScriptedModel();
const draftId = '469eaa3d-da57-4552-87b1-26683ba83b24';
const serviceId = '99999999-9999-4999-8999-999999999991';
const resourceId = '88888888-8888-4888-8888-888888888881';
const tools = new CentralizedCustomerToolExecutor({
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
        id: serviceId,
        name: 'Corte',
        durationMinutes: 30,
        price: '8000.00',
        active: true,
        compatibleResourceIds: [resourceId],
      },
    ]),
  },
});
let serviceCount: number | undefined;
let drafts = 0;
const moduleRef = await Test.createTestingModule({
  imports: [
    DurableAgentModule.register({
      connectionString,
      resources: pool
        ? {
            saver: new Saver(pool, undefined, {
              schema: 'agent_checkpoints',
            }),
            close: () => pool.end(),
          }
        : undefined,
      profile: {
        provider: 'fake',
        model: 'scripted-v1',
        profile: 'tools',
      },
      model,
      tools,
      control: () => true,
      interruptBeforeTool: pause,
      artifacts: {
        prepareDraft: (_batch, outcome) => {
          drafts += 1;
          if (outcome?.kind === 'ok' && outcome.tool === 'listServices') {
            serviceCount = outcome.value.items.length;
          }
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
    JSON.stringify({
      pid: process.pid,
      outcome,
      modelCalls: model.calls,
      serviceCount,
      drafts,
    }),
  );
} finally {
  await moduleRef.close();
}
