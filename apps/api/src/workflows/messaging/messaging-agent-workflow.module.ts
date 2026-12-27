// Workflow composition module wiring `MessagingModule` + `AgentModule` + `JobsModule`
// strictly above the business modules (CON-01 MOD-DM-07: acyclic, zero forwardRef).
//
// Composes a live `ConversationRuntimePort` backed by:
// - `MessagingAuthorityAdapter` -> `CentralizedCustomerToolExecutor` (AGT-02)
// - the owner-backed read ports (I8), RES-05 and RES-04a commands
// - `MessagingArtifactStore` (`ArtifactProducer` + `DraftTextResolver`)
// - the model, budget and gates selected by `readAgentModelConfig`
// - `DurableConversationRuntime` when `AGENT_CHECKPOINT_DATABASE_URL` is configured,
//   or `GraphConversationRuntime` with `MemorySaver` in local dev/test.

import { MemorySaver } from '@langchain/langgraph';
import type { DatabaseConnection } from '@agendoxa/database';
import { Module, type OnModuleDestroy } from '@nestjs/common';
import {
  AgentModule,
  ConversationRuntimeFacade,
  type ConversationRuntimePort,
} from '../../modules/agent/index.js';
import { AgentBudgetService } from '../../modules/agent/budget/agent-budget.service.js';
import { DrizzleAgentBudgetRepository } from '../../modules/agent/budget/drizzle-agent-budget.repository.js';
import type { ConversationBatch } from '../../modules/agent/contracts/conversation-runtime.js';
import {
  readAgentModelConfig,
  type AgentModelConfig,
} from '../../modules/agent/models/agent-model-config.js';
import { createModelForRun } from '../../modules/agent/models/agent-model.factory.js';
import { countHistoryTokens } from '../../modules/agent/models/history-tokens.js';
import type { ModelPort } from '../../modules/agent/runtime/model-port.js';
import {
  GraphConversationRuntime,
  type BookingEvidence,
  type ConversationControlScope,
  type HistoryLoader,
} from '../../modules/agent/runtime/conversation-graph.js';
import { DurableConversationRuntime } from '../../modules/agent/runtime/durable-conversation-runtime.js';
import {
  CUSTOMER_AUTHORITY_RESOLVER,
  type CustomerAuthorityResolver,
} from '../../modules/agent/tools/authority.port.js';
import type { CustomerToolExecutor } from '../../modules/agent/tools/contracts.js';
import { CentralizedCustomerToolExecutor } from '../../modules/agent/tools/customer-tool-executor.js';
import {
  ACTIVE_HOLD_READER,
  type ActiveHoldReader,
} from '../../modules/bookings/contracts/active-hold-reader.js';
import {
  AVAILABILITY_READER,
  type AvailabilityReader,
} from '../../modules/bookings/contracts/availability-reader.js';
import {
  CUSTOMER_BOOKING_PROFILE_READER,
  type CustomerBookingProfileReader,
} from '../../modules/bookings/contracts/customer-booking-profile.js';
import {
  OWN_BOOKINGS_READER,
  type OwnBookingsReader,
} from '../../modules/bookings/contracts/own-bookings.js';
import {
  BOOKING_CLAIM_PREPARER,
  type BookingClaimPreparer,
} from '../../modules/bookings/contracts/booking-claim-preparer.js';
import {
  BOOKING_READS,
  type BookingReads,
} from '../../modules/bookings/contracts/booking-reads.js';
import { DrizzleBookingCancellationRepository } from '../../modules/bookings/adapters/out/persistence/drizzle-booking-cancellation-repository.js';
import { DrizzleBookingRescheduleRepository } from '../../modules/bookings/adapters/out/persistence/drizzle-booking-reschedule-repository.js';
import {
  BOOKING_OPERATION_STORE,
  type AdmittedBookingOperationStore,
} from '../../modules/bookings/contracts/booking-operation-store.js';
import { CONVERSATIONAL_HOLD_WRITER } from '../../modules/bookings/contracts/conversational-hold-writer.js';
import { BookingsModule } from '../../modules/bookings/index.js';
import {
  ACTIVE_SERVICES_READER,
  type ActiveServicesReader,
} from '../../modules/catalog/contracts/active-services-reader.js';
import {
  BOOKING_CATALOG_NAMES_READER,
  type BookingCatalogNamesReader,
} from '../../modules/catalog/contracts/booking-catalog-names-reader.js';
import {
  PUBLIC_REGULAR_HOURS_SOURCE,
  type PublicRegularHoursSource,
} from '../../modules/catalog/contracts/public-regular-hours.js';
import {
  BOOKED_PAIR_POLICY_READER,
  type BookedPairPolicyReader,
} from '../../modules/catalog/contracts/effective-booking-policy-reader.js';
import { CatalogModule } from '../../modules/catalog/index.js';
import { CrmBookingViews } from '../../composition/crm-booking-views.js';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../../database/database.module.js';
import {
  CUSTOMER_DELETION_REQUEST_RECORDER,
  type CustomerDeletionRequestRecorder,
} from '../../modules/customers/contracts/customer-deletion-request-recorder.js';
import {
  CUSTOMER_PROFILE_READER,
  type CustomerProfileReader,
} from '../../modules/customers/contracts/customer-profile-reader.js';
import {
  CUSTOMER_RESTRICTIONS,
  type CustomerRestrictions,
} from '../../modules/customers/contracts/customer-restrictions.js';
import {
  CUSTOMER_NAMES_READER,
  type CustomerNamesReader,
} from '../../modules/customers/contracts/customer-names-reader.js';
import { CustomersModule } from '../../modules/customers/customers.module.js';
import {
  AGENT_HISTORY_READER,
  CONVERSATION_ARTIFACT_REPOSITORY,
  ConversationAdmissionService,
  ConversationConfirmationService,
  HandoffControlsService,
  MESSAGING_INTAKE_REPOSITORY,
  MESSAGING_PRESENCE_PORT,
  MessagingModule,
  OutboundDispatchService,
  ReplyPacingService,
  type AgentHistoryReader,
  type ConversationArtifactRepository,
  type MessagingIntakeRepository,
  type MessagingPresencePort,
} from '../../modules/messaging/index.js';
import {
  PUBLIC_TENANT_PROFILE_READER,
  type PublicTenantProfileReader,
} from '../../modules/tenants/contracts/public-tenant-profile.js';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../../modules/tenants/contracts/tenant-directory.js';
import {
  TENANT_TIMEZONE_READER,
  type TenantTimezoneReader,
} from '../../modules/tenants/contracts/tenant-timezone-reader.js';
import { TENANT_BOOKING_SETTINGS } from '../../modules/tenants/contracts/tenant-booking-settings.js';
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
import { ReplyPacingCoordinator } from './reply-pacing.coordinator.js';
import { createReplyValidityVerifier } from './reply-validity.verifier.js';
import { SendPacingService } from '../../modules/messaging/application/use-cases/send-pacing.service.js';
import { CancelBooking } from '../application/use-cases/cancel-booking.js';
import { ConversationalBookingChanges } from '../application/use-cases/conversational-booking-changes.js';
import { RescheduleBooking } from '../application/use-cases/reschedule-booking.js';
import type { PermissionChecker } from '../../platform/context/tenant-context.js';
import {
  AGENT_BOOKING_PORTS,
  createAgentBookingPorts,
  type AgentBookingPorts,
} from './booking-change-agent.adapter.js';
import { createAgentHistoryLoader } from './agent-history-loader.js';
import { createBookingEvidence } from './booking-evidence.js';
import { OperationNoticeConnector } from '../notifications/operation-notice-connector.js';
import { OperationNoticesModule } from '../notifications/operation-notices.module.js';
import { HoldLifecycle } from '../application/use-cases/hold-lifecycle.js';
import { HoldLifecycleModule } from '../hold-lifecycle.module.js';
import {
  AGENT_HOLD_PORTS,
  createAgentHoldPorts,
  type AgentHoldPorts,
} from './hold-agent.adapter.js';
import { holdOperationRetentionDays } from '../hold-lifecycle.module.js';
import { resolvePendingAgentBatch } from './resolve-pending-agent-batch.js';

export const CONVERSATION_RUNTIME_PORT = Symbol('CONVERSATION_RUNTIME_PORT');
export const CUSTOMER_TOOL_EXECUTOR = Symbol('CUSTOMER_TOOL_EXECUTOR');
export const AGENT_LIVE_READ_PORTS = Symbol('AGENT_LIVE_READ_PORTS');
export const AGENT_MODEL_FOR_RUN = Symbol('AGENT_MODEL_FOR_RUN');
export const AGENT_BUDGET_SERVICE = Symbol('AGENT_BUDGET_SERVICE');
const AGENT_MODEL_CONFIG = Symbol('AGENT_MODEL_CONFIG');
const AGENT_HISTORY_LOADER = Symbol('AGENT_HISTORY_LOADER');
const AGENT_BOOKING_EVIDENCE = Symbol('AGENT_BOOKING_EVIDENCE');
type ModelForRun = (batch: ConversationBatch) => ModelPort;
const MESSAGING_ARTIFACT_STORE = Symbol('MESSAGING_ARTIFACT_STORE');
const MESSAGING_DURABLE_RUNTIME_HANDLE = Symbol(
  'MESSAGING_DURABLE_RUNTIME_HANDLE',
);

interface RuntimeHandle extends OnModuleDestroy {
  readonly facade: ConversationRuntimePort;
}

interface RuntimeParts {
  readonly tools: CustomerToolExecutor;
  readonly artifacts: MessagingArtifactStore;
  readonly controls: HandoffControlsService;
  readonly transactions: TransactionRunner;
  readonly intake: MessagingIntakeRepository;
  readonly history: HistoryLoader;
  readonly bookingEvidence: BookingEvidence;
  readonly modelForRun: ModelForRun;
  readonly config: AgentModelConfig;
}

function buildWiredRuntimeHandle(parts: RuntimeParts): RuntimeHandle {
  const { controls, transactions, intake, artifacts, config } = parts;
  const control = async (scope: ConversationControlScope): Promise<boolean> => {
    const verdict = await controls.resolveConversationAuthority(scope);
    if (verdict.kind === 'unavailable')
      throw new Error('Messaging runtime control unavailable');
    // Ambiguity is checked independently when dispatching the reply.
    return verdict.kind === 'authorized';
  };
  const options = {
    profile: config.profile,
    modelForRun: parts.modelForRun,
    maxToolCalls: config.maxToolCalls,
    budgetMs: config.timeoutMs,
    tools: parts.tools,
    artifacts,
    control,
    history: parts.history,
    bookingEvidence: parts.bookingEvidence,
  };
  const checkpointUrl = process.env.AGENT_CHECKPOINT_DATABASE_URL?.trim();

  if (checkpointUrl) {
    const durable = new DurableConversationRuntime({
      ...options,
      connectionString: checkpointUrl,
      resolvePendingBatch: resolvePendingAgentBatch(
        transactions,
        intake,
        artifacts,
      ),
    });
    return {
      facade: new ConversationRuntimeFacade(durable),
      async onModuleDestroy() {
        await durable.onModuleDestroy();
      },
    };
  }

  // A model-backed provider in production cannot reach this point:
  // `readAgentModelConfig` requires the checkpoint URL for it, so memory is
  // only used when no model is ever called.
  const graph = new GraphConversationRuntime({
    ...options,
    checkpointer: new MemorySaver(),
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
    DatabaseModule,
    JobsModule,
    HoldLifecycleModule,
    TenantsModule,
    CatalogModule,
    BookingsModule,
    CustomersModule,
    OperationNoticesModule,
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
      provide: AGENT_HOLD_PORTS,
      inject: [
        HoldLifecycle,
        TRANSACTION_RUNNER,
        BOOKING_CLAIM_PREPARER,
        CONVERSATIONAL_HOLD_WRITER,
        BOOKING_OPERATION_STORE,
        SCHEDULER_PORT,
        ConversationAdmissionService,
        ConversationConfirmationService,
        CUSTOMER_RESTRICTIONS,
        BOOKING_CATALOG_NAMES_READER,
        TENANT_BOOKING_SETTINGS,
      ],
      useFactory: createAgentHoldPorts,
    },
    {
      provide: ConversationalBookingChanges,
      inject: [
        TRANSACTION_RUNNER,
        ConversationAdmissionService,
        ConversationConfirmationService,
        MESSAGING_INTAKE_REPOSITORY,
        BOOKING_OPERATION_STORE,
        DATABASE_CONNECTION,
        BOOKING_CLAIM_PREPARER,
        BOOKED_PAIR_POLICY_READER,
        CUSTOMER_RESTRICTIONS,
        BOOKING_CATALOG_NAMES_READER,
        TENANT_TIMEZONE_READER,
        BOOKING_READS,
        CUSTOMER_NAMES_READER,
      ],
      useFactory: (
        transactions: TransactionRunner,
        admissions: ConversationAdmissionService,
        confirmations: ConversationConfirmationService,
        intake: MessagingIntakeRepository,
        operations: AdmittedBookingOperationStore,
        database: DatabaseConnection,
        claims: BookingClaimPreparer,
        policies: BookedPairPolicyReader,
        restrictions: CustomerRestrictions,
        names: BookingCatalogNamesReader,
        timezones: TenantTimezoneReader,
        reads: BookingReads,
        customers: CustomerNamesReader,
      ) => {
        const bookings = new DrizzleBookingCancellationRepository(database);
        const moves = new DrizzleBookingRescheduleRepository(bookings);
        // Only the personnel paths of these workflows consult permissions.
        const noStaff: PermissionChecker = {
          require: () => Promise.reject(new Error('staff path')),
          requireInScope: () => Promise.reject(new Error('staff path')),
        };
        const notAdmin = () => Promise.resolve(false);
        return new ConversationalBookingChanges(
          transactions,
          admissions,
          confirmations,
          intake,
          operations,
          bookings,
          moves,
          claims,
          policies,
          restrictions,
          names,
          timezones,
          new CancelBooking(noStaff, transactions, bookings, notAdmin),
          new RescheduleBooking(
            noStaff,
            transactions,
            moves,
            claims,
            policies,
            new CrmBookingViews(reads, names, customers),
            notAdmin,
          ),
          holdOperationRetentionDays(),
        );
      },
    },
    {
      provide: AGENT_BOOKING_PORTS,
      inject: [
        AGENT_HOLD_PORTS,
        ConversationalBookingChanges,
        AGENT_MODEL_CONFIG,
      ],
      useFactory: (
        holds: AgentHoldPorts,
        changes: ConversationalBookingChanges,
        config: AgentModelConfig,
      ) => createAgentBookingPorts(holds, changes, config.bookingChanges),
    },
    {
      provide: CUSTOMER_TOOL_EXECUTOR,
      inject: [
        CUSTOMER_AUTHORITY_RESOLVER,
        AGENT_LIVE_READ_PORTS,
        AGENT_BOOKING_PORTS,
      ],
      useFactory: (
        authority: CustomerAuthorityResolver,
        reads: AgentLiveReadPorts,
        bookingPorts: AgentBookingPorts,
      ) =>
        new CentralizedCustomerToolExecutor({
          authority,
          ports: { ...reads, ...bookingPorts },
        }),
    },
    {
      provide: MESSAGING_ARTIFACT_STORE,
      inject: [
        TRANSACTION_RUNNER,
        CONVERSATION_ARTIFACT_REPOSITORY,
        ConversationConfirmationService,
      ],
      useFactory: (
        transactions: TransactionRunner,
        artifacts: ConversationArtifactRepository,
        confirmations: ConversationConfirmationService,
      ) => new MessagingArtifactStore(transactions, artifacts, confirmations),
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
    { provide: AGENT_MODEL_CONFIG, useFactory: () => readAgentModelConfig() },
    {
      provide: AGENT_BUDGET_SERVICE,
      inject: [AGENT_MODEL_CONFIG, TRANSACTION_RUNNER],
      useFactory: (config: AgentModelConfig, transactions: TransactionRunner) =>
        new AgentBudgetService(
          transactions,
          new DrizzleAgentBudgetRepository(),
          undefined,
          config.budget,
        ),
    },
    {
      provide: AGENT_MODEL_FOR_RUN,
      inject: [AGENT_MODEL_CONFIG, AGENT_BUDGET_SERVICE],
      useFactory: (
        config: AgentModelConfig,
        budget: AgentBudgetService,
      ): ModelForRun => createModelForRun({ config, budget }),
    },
    {
      provide: AGENT_HISTORY_LOADER,
      inject: [
        TRANSACTION_RUNNER,
        AGENT_HISTORY_READER,
        TENANT_DIRECTORY,
        TENANT_TIMEZONE_READER,
        HandoffControlsService,
        ACTIVE_SERVICES_READER,
        BOOKING_CATALOG_NAMES_READER,
        CUSTOMER_PROFILE_READER,
        CUSTOMER_BOOKING_PROFILE_READER,
        PUBLIC_REGULAR_HOURS_SOURCE,
      ],
      useFactory: (
        transactions: TransactionRunner,
        history: AgentHistoryReader,
        directory: TenantDirectory,
        timezones: TenantTimezoneReader,
        controls: HandoffControlsService,
        services: ActiveServicesReader,
        catalogNames: BookingCatalogNamesReader,
        customers: CustomerProfileReader,
        customerBookings: CustomerBookingProfileReader,
        regularHours: PublicRegularHoursSource,
      ) =>
        createAgentHistoryLoader(
          {
            transactions,
            history,
            directory,
            timezones,
            controls,
            services,
            catalogNames,
            customers,
            customerBookings,
            regularHours,
          },
          countHistoryTokens,
        ),
    },
    {
      provide: AGENT_BOOKING_EVIDENCE,
      inject: [TRANSACTION_RUNNER, ConversationConfirmationService],
      useFactory: createBookingEvidence,
    },
    {
      provide: MESSAGING_DURABLE_RUNTIME_HANDLE,
      inject: [
        CUSTOMER_TOOL_EXECUTOR,
        MESSAGING_ARTIFACT_STORE,
        HandoffControlsService,
        TRANSACTION_RUNNER,
        MESSAGING_INTAKE_REPOSITORY,
        AGENT_HISTORY_LOADER,
        AGENT_BOOKING_EVIDENCE,
        AGENT_MODEL_FOR_RUN,
        AGENT_MODEL_CONFIG,
      ],
      useFactory: (
        tools: CustomerToolExecutor,
        artifacts: MessagingArtifactStore,
        controls: HandoffControlsService,
        transactions: TransactionRunner,
        intake: MessagingIntakeRepository,
        history: HistoryLoader,
        bookingEvidence: BookingEvidence,
        modelForRun: ModelForRun,
        config: AgentModelConfig,
      ) =>
        buildWiredRuntimeHandle({
          tools,
          artifacts,
          controls,
          transactions,
          intake,
          history,
          bookingEvidence,
          modelForRun,
          config,
        }),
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
        ConversationConfirmationService,
        OperationNoticeConnector,
        CUSTOMER_DELETION_REQUEST_RECORDER,
        MESSAGING_PRESENCE_PORT,
        ReplyPacingService,
        SendPacingService,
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
        confirmations: ConversationConfirmationService,
        notices: OperationNoticeConnector,
        deletionRequests: CustomerDeletionRequestRecorder,
        presence: MessagingPresencePort | null,
        pacing: ReplyPacingService | null,
        sendPacing: SendPacingService | null,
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
          confirmations,
          notices,
          deletionRequests,
          undefined,
          presence,
          pacing,
          sendPacing,
        ),
    },
    {
      provide: ReplyPacingCoordinator,
      inject: [
        PG_BOSS_WORKER,
        ReplyPacingService,
        ACTIVE_HOLD_READER,
        SendPacingService,
        HandoffControlsService,
        AVAILABILITY_READER,
        OWN_BOOKINGS_READER,
      ],
      useFactory: (
        worker: PgBossWorkerService | null,
        pacing: ReplyPacingService | null,
        holds: ActiveHoldReader,
        sendPacing: SendPacingService | null,
        controls: HandoffControlsService,
        availability: AvailabilityReader,
        ownBookings: OwnBookingsReader,
      ) =>
        new ReplyPacingCoordinator(
          worker,
          pacing,
          holds,
          undefined,
          sendPacing,
          createReplyValidityVerifier(controls, availability, ownBookings),
        ),
    },
  ],
  exports: [
    CUSTOMER_AUTHORITY_RESOLVER,
    CUSTOMER_TOOL_EXECUTOR,
    AGENT_BUDGET_SERVICE,
    CONVERSATION_RUNTIME_PORT,
    ConversationOrchestrationService,
  ],
})
export class MessagingAgentWorkflowModule {}
