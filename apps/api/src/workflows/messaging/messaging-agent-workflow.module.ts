// Workflow composition module wiring `MessagingModule` + `AgentModule` + `JobsModule`
// strictly above the business modules (CON-01 MOD-DM-07: acyclic, zero forwardRef).
//
// Composes a live `ConversationRuntimePort` backed by:
// - `MessagingAuthorityAdapter` -> `CentralizedCustomerToolExecutor` (AGT-02)
// - `MessagingArtifactStore` (`ArtifactProducer` + `DraftTextResolver`)
// - `DurableConversationRuntime` when `AGENT_CHECKPOINT_DATABASE_URL` is configured,
//   or `GraphConversationRuntime` with `MemorySaver` in local dev/test.

import { MemorySaver } from '@langchain/langgraph';
import { Module, type OnModuleDestroy } from '@nestjs/common';
import {
  AgentModule,
  ConversationRuntimeFacade,
  type ConversationRuntimePort,
} from '../../modules/agent/index.js';
import { GraphConversationRuntime } from '../../modules/agent/runtime/conversation-graph.js';
import { DurableConversationRuntime } from '../../modules/agent/runtime/durable-conversation-runtime.js';
import {
  CUSTOMER_AUTHORITY_RESOLVER,
  type CustomerAuthorityResolver,
} from '../../modules/agent/tools/authority.port.js';
import { CentralizedCustomerToolExecutor } from '../../modules/agent/tools/customer-tool-executor.js';
import {
  HandoffControlsService,
  MESSAGING_INTAKE_REPOSITORY,
  MessagingModule,
  OutboundDispatchService,
  type MessagingIntakeRepository,
} from '../../modules/messaging/index.js';
import { TenantsModule } from '../../modules/tenants/index.js';
import {
  SCHEDULER_PORT,
  type SchedulerPort,
} from '../../platform/jobs/index.js';
import { JobsModule, PG_BOSS_WORKER } from '../../platform/jobs/jobs.module.js';
import type { PgBossWorkerService } from '../../platform/jobs/pg-boss-worker.service.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../platform/transactions/transaction-runner.js';
import {
  ConversationOrchestrationService,
  DRAFT_TEXT_RESOLVER,
  MessagingArtifactStore,
  type DraftTextResolver,
} from './conversation-orchestration.service.js';
import { MessagingAuthorityAdapter } from './messaging-authority.adapter.js';

export const CONVERSATION_RUNTIME_PORT = Symbol('CONVERSATION_RUNTIME_PORT');
const MESSAGING_ARTIFACT_STORE = Symbol('MESSAGING_ARTIFACT_STORE');
const MESSAGING_DURABLE_RUNTIME_HANDLE = Symbol(
  'MESSAGING_DURABLE_RUNTIME_HANDLE',
);

interface RuntimeHandle extends OnModuleDestroy {
  readonly facade: ConversationRuntimePort;
}

function buildWiredRuntimeHandle(
  authority: CustomerAuthorityResolver,
  artifacts: MessagingArtifactStore,
): RuntimeHandle {
  const profile = {
    provider: process.env.AGENT_PROVIDER ?? 'fake',
    model: process.env.AGENT_MODEL ?? 'scripted-v1',
    profile: process.env.AGENT_PROFILE ?? 'direct',
  };
  const tools = new CentralizedCustomerToolExecutor({ authority, ports: {} });
  const checkpointUrl = process.env.AGENT_CHECKPOINT_DATABASE_URL?.trim();

  if (checkpointUrl) {
    const durable = new DurableConversationRuntime({
      connectionString: checkpointUrl,
      profile,
      tools,
      artifacts,
      control: () => true,
    });
    return {
      facade: new ConversationRuntimeFacade(durable),
      async onModuleDestroy() {
        await durable.onModuleDestroy();
      },
    };
  }

  const graph = new GraphConversationRuntime({
    checkpointer: new MemorySaver(),
    profile,
    tools,
    artifacts,
  });
  return {
    facade: new ConversationRuntimeFacade(graph),
    onModuleDestroy() {
      // No external resources held by MemorySaver.
    },
  };
}

@Module({
  imports: [JobsModule, TenantsModule, MessagingModule, AgentModule],
  providers: [
    {
      provide: MESSAGING_ARTIFACT_STORE,
      useFactory: () => new MessagingArtifactStore(),
    },
    {
      provide: DRAFT_TEXT_RESOLVER,
      useExisting: MESSAGING_ARTIFACT_STORE,
    },
    {
      provide: CUSTOMER_AUTHORITY_RESOLVER,
      inject: [HandoffControlsService],
      useFactory: (controls: HandoffControlsService) =>
        new MessagingAuthorityAdapter(controls),
    },
    {
      provide: MESSAGING_DURABLE_RUNTIME_HANDLE,
      inject: [CUSTOMER_AUTHORITY_RESOLVER, MESSAGING_ARTIFACT_STORE],
      useFactory: (
        authority: CustomerAuthorityResolver,
        artifacts: MessagingArtifactStore,
      ) => buildWiredRuntimeHandle(authority, artifacts),
    },
    {
      provide: CONVERSATION_RUNTIME_PORT,
      inject: [MESSAGING_DURABLE_RUNTIME_HANDLE],
      useFactory: (handle: RuntimeHandle) => handle.facade,
    },
    {
      provide: ConversationOrchestrationService,
      inject: [
        PG_BOSS_WORKER,
        TRANSACTION_RUNNER,
        MESSAGING_INTAKE_REPOSITORY,
        SCHEDULER_PORT,
        CONVERSATION_RUNTIME_PORT,
        OutboundDispatchService,
        HandoffControlsService,
        DRAFT_TEXT_RESOLVER,
      ],
      useFactory: (
        worker: PgBossWorkerService | null,
        transactions: TransactionRunner,
        intake: MessagingIntakeRepository,
        scheduler: SchedulerPort,
        runtime: ConversationRuntimePort,
        outbound: OutboundDispatchService,
        controls: HandoffControlsService,
        draftResolver: DraftTextResolver,
      ) =>
        new ConversationOrchestrationService(
          worker,
          transactions,
          intake,
          scheduler,
          runtime,
          outbound,
          controls,
          draftResolver,
        ),
    },
  ],
  exports: [
    CUSTOMER_AUTHORITY_RESOLVER,
    CONVERSATION_RUNTIME_PORT,
    ConversationOrchestrationService,
  ],
})
export class MessagingAgentWorkflowModule {}
