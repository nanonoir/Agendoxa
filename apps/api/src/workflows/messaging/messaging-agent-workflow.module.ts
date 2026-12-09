// Workflow composition module wiring `MessagingModule` + `AgentModule` + `JobsModule`
// strictly above the business modules (CON-01 MOD-DM-07: acyclic, zero forwardRef).

import { Module } from '@nestjs/common';
import {
  AgentModule,
  ConversationRuntimeFacade,
  type ConversationRuntimePort,
} from '../../modules/agent/index.js';
import { CUSTOMER_AUTHORITY_RESOLVER } from '../../modules/agent/tools/authority.port.js';
import {
  HandoffControlsService,
  MESSAGING_INTAKE_REPOSITORY,
  MessagingModule,
  OutboundDispatchService,
  type MessagingIntakeRepository,
} from '../../modules/messaging/index.js';
import { TenantsModule } from '../../modules/tenants/index.js';
import { JobsModule, PG_BOSS_WORKER } from '../../platform/jobs/jobs.module.js';
import type { PgBossWorkerService } from '../../platform/jobs/pg-boss-worker.service.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../platform/transactions/transaction-runner.js';
import {
  ConversationOrchestrationService,
  DefaultDraftTextResolver,
  DRAFT_TEXT_RESOLVER,
  type DraftTextResolver,
} from './conversation-orchestration.service.js';
import { MessagingAuthorityAdapter } from './messaging-authority.adapter.js';

export const CONVERSATION_RUNTIME_PORT = Symbol('CONVERSATION_RUNTIME_PORT');

@Module({
  imports: [JobsModule, TenantsModule, MessagingModule, AgentModule],
  providers: [
    {
      provide: CONVERSATION_RUNTIME_PORT,
      useExisting: ConversationRuntimeFacade,
    },
    {
      provide: DRAFT_TEXT_RESOLVER,
      useFactory: () => new DefaultDraftTextResolver(),
    },
    {
      provide: CUSTOMER_AUTHORITY_RESOLVER,
      inject: [HandoffControlsService],
      useFactory: (controls: HandoffControlsService) =>
        new MessagingAuthorityAdapter(controls),
    },
    {
      provide: ConversationOrchestrationService,
      inject: [
        PG_BOSS_WORKER,
        TRANSACTION_RUNNER,
        MESSAGING_INTAKE_REPOSITORY,
        CONVERSATION_RUNTIME_PORT,
        OutboundDispatchService,
        HandoffControlsService,
        DRAFT_TEXT_RESOLVER,
      ],
      useFactory: (
        worker: PgBossWorkerService | null,
        transactions: TransactionRunner,
        intake: MessagingIntakeRepository,
        runtime: ConversationRuntimePort,
        outbound: OutboundDispatchService,
        controls: HandoffControlsService,
        draftResolver: DraftTextResolver,
      ) =>
        new ConversationOrchestrationService(
          worker,
          transactions,
          intake,
          runtime,
          outbound,
          controls,
          draftResolver,
        ),
    },
  ],
  exports: [CUSTOMER_AUTHORITY_RESOLVER, ConversationOrchestrationService],
})
export class MessagingAgentWorkflowModule {}
