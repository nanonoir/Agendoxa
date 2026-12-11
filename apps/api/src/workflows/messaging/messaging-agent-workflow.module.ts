// Workflow composition module wiring `MessagingModule` + `AgentModule` + `JobsModule`
// strictly above the business modules (CON-01 MOD-DM-07: acyclic, zero forwardRef).
//
// Composes a live `ConversationRuntimePort` backed by:
// - `MessagingAuthorityAdapter` -> `CentralizedCustomerToolExecutor` (AGT-02)
// - the four owner-backed read ports (I8); mutation ports stay unwired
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
import type { CustomerToolExecutor } from '../../modules/agent/tools/contracts.js';
import { CentralizedCustomerToolExecutor } from '../../modules/agent/tools/customer-tool-executor.js';
import {
  AVAILABILITY_READER,
  type AvailabilityReader,
} from '../../modules/bookings/contracts/availability-reader.js';
import {
  OWN_BOOKINGS_READER,
  type OwnBookingsReader,
} from '../../modules/bookings/contracts/own-bookings.js';
import { BookingsModule } from '../../modules/bookings/index.js';
import {
  ACTIVE_SERVICES_READER,
  type ActiveServicesReader,
} from '../../modules/catalog/contracts/active-services-reader.js';
import {
  PUBLIC_REGULAR_HOURS_SOURCE,
  type PublicRegularHoursSource,
} from '../../modules/catalog/contracts/public-regular-hours.js';
import { CatalogModule } from '../../modules/catalog/index.js';
import {
  CONVERSATION_ARTIFACT_REPOSITORY,
  HandoffControlsService,
  MESSAGING_INTAKE_REPOSITORY,
  MessagingModule,
  OutboundDispatchService,
  type ConversationArtifactRepository,
  type MessagingIntakeRepository,
} from '../../modules/messaging/index.js';
import {
  PUBLIC_TENANT_PROFILE_READER,
  type PublicTenantProfileReader,
} from '../../modules/tenants/contracts/public-tenant-profile.js';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../../modules/tenants/contracts/tenant-directory.js';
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
  createAgentLiveReadPorts,
  type AgentLiveReadPorts,
} from './agent-live-reads.adapter.js';
import {
  ConversationOrchestrationService,
  DRAFT_TEXT_RESOLVER,
  MessagingArtifactStore,
  type DraftTextResolver,
} from './conversation-orchestration.service.js';
import { MessagingAuthorityAdapter } from './messaging-authority.adapter.js';

export const CONVERSATION_RUNTIME_PORT = Symbol('CONVERSATION_RUNTIME_PORT');
export const CUSTOMER_TOOL_EXECUTOR = Symbol('CUSTOMER_TOOL_EXECUTOR');
const AGENT_LIVE_READ_PORTS = Symbol('AGENT_LIVE_READ_PORTS');
const MESSAGING_ARTIFACT_STORE = Symbol('MESSAGING_ARTIFACT_STORE');
const MESSAGING_DURABLE_RUNTIME_HANDLE = Symbol(
  'MESSAGING_DURABLE_RUNTIME_HANDLE',
);

interface RuntimeHandle extends OnModuleDestroy {
  readonly facade: ConversationRuntimePort;
}

function buildWiredRuntimeHandle(
  tools: CustomerToolExecutor,
  artifacts: MessagingArtifactStore,
): RuntimeHandle {
  const profile = {
    provider: process.env.AGENT_PROVIDER ?? 'fake',
    model: process.env.AGENT_MODEL ?? 'scripted-v1',
    profile: process.env.AGENT_PROFILE ?? 'direct',
  };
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
  imports: [
    JobsModule,
    TenantsModule,
    CatalogModule,
    BookingsModule,
    MessagingModule,
    AgentModule,
  ],
  providers: [
    {
      provide: AGENT_LIVE_READ_PORTS,
      inject: [
        TENANT_DIRECTORY,
        PUBLIC_TENANT_PROFILE_READER,
        PUBLIC_REGULAR_HOURS_SOURCE,
        AVAILABILITY_READER,
        OWN_BOOKINGS_READER,
        ACTIVE_SERVICES_READER,
      ],
      useFactory: (
        directory: TenantDirectory,
        profiles: PublicTenantProfileReader,
        regularHours: PublicRegularHoursSource,
        availability: AvailabilityReader,
        ownBookings: OwnBookingsReader,
        activeServices: ActiveServicesReader,
      ) =>
        createAgentLiveReadPorts({
          directory,
          profiles,
          regularHours,
          availability,
          ownBookings,
          activeServices,
        }),
    },
    {
      provide: CUSTOMER_TOOL_EXECUTOR,
      inject: [CUSTOMER_AUTHORITY_RESOLVER, AGENT_LIVE_READ_PORTS],
      useFactory: (
        authority: CustomerAuthorityResolver,
        ports: AgentLiveReadPorts,
      ) => new CentralizedCustomerToolExecutor({ authority, ports }),
    },
    {
      provide: MESSAGING_ARTIFACT_STORE,
      inject: [TRANSACTION_RUNNER, CONVERSATION_ARTIFACT_REPOSITORY],
      useFactory: (
        transactions: TransactionRunner,
        artifacts: ConversationArtifactRepository,
      ) => new MessagingArtifactStore(transactions, artifacts),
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
      inject: [CUSTOMER_TOOL_EXECUTOR, MESSAGING_ARTIFACT_STORE],
      useFactory: (
        tools: CustomerToolExecutor,
        artifacts: MessagingArtifactStore,
      ) => buildWiredRuntimeHandle(tools, artifacts),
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
    CUSTOMER_TOOL_EXECUTOR,
    CONVERSATION_RUNTIME_PORT,
    ConversationOrchestrationService,
  ],
})
export class MessagingAgentWorkflowModule {}
