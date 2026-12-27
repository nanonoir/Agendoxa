// NestJS composition root for the `messaging` business module (MSG-04..MSG-07).
// Uses the Customers contract for the WhatsApp requester (MOD-DM-07).

import { Module } from '@nestjs/common';
import type { DatabaseConnection } from '@agendoxa/database';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../../database/database.module.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../../platform/context/tenant-context.js';
import { JobsModule, PG_BOSS_WORKER } from '../../platform/jobs/jobs.module.js';
import {
  SCHEDULER_PORT,
  type SchedulerPort,
} from '../../platform/jobs/index.js';
import type { PgBossWorkerService } from '../../platform/jobs/pg-boss-worker.service.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../platform/transactions/transaction-runner.js';
import {
  CUSTOMER_IDENTITY,
  CustomersModule,
  type CustomerIdentity,
} from '../customers/index.js';
import { TenantsModule } from '../tenants/index.js';
import { ChannelConnectionsController } from './adapters/in/http/channel-connections.controller.js';
import { ConversationsController } from './adapters/in/http/conversations.controller.js';
import { HandoffControlsController } from './adapters/in/http/handoff-controls.controller.js';
import {
  DrizzleMessagingPermissionChecker,
  DrizzleSessionMessagingRequestContext,
  MESSAGING_REQUEST_CONTEXT,
} from './adapters/in/http/messaging-request-context.js';
import { PublicWhatsappLinksController } from './adapters/in/http/public-whatsapp-links.controller.js';
import { WahaWebhookController } from './adapters/in/http/waha-webhook.controller.js';
import { DrizzleConversationArtifactRepository } from './adapters/out/persistence/drizzle-conversation-artifact.repository.js';
import { DrizzleChannelConnectionRepository } from './adapters/out/persistence/drizzle-channel-connection.repository.js';
import { DrizzleConversationsQueryRepository } from './adapters/out/persistence/drizzle-conversations-query.repository.js';
import { DrizzleMessagingIntakeRepository } from './adapters/out/persistence/drizzle-messaging-intake.repository.js';
import { DrizzleReplyQueueRepository } from './adapters/out/persistence/drizzle-reply-queue.repository.js';
import { DrizzleWebhookSecretResolver } from './adapters/out/persistence/drizzle-webhook-secret-resolver.js';
import {
  AesGcmCredentialCipher,
  CREDENTIAL_CIPHER,
  type CredentialCipher,
} from './adapters/out/security/credential-cipher.js';
import {
  validateWahaAdapterConfig,
  type WebhookSecretResolver,
} from './adapters/out/waha/waha-config.js';
import { WahaHttpClient } from './adapters/out/waha/waha-http.client.js';
import { WahaMessagingTransportAdapter } from './adapters/out/waha/waha-messaging-transport.adapter.js';
import { WahaContactDirectoryAdapter } from './adapters/out/waha/waha-contact-directory.adapter.js';
import { WahaPresenceAdapter } from './adapters/out/waha/waha-presence.adapter.js';
import { WahaSessionLifecycleAdapter } from './adapters/out/waha/waha-session-lifecycle.adapter.js';
import {
  readWahaPacingConfig,
  WahaReplyPacingPolicy,
} from './adapters/out/waha/waha-reply-pacing.policy.js';
import {
  REPLY_PACING_POLICY,
  type ReplyPacingPolicy,
} from './application/ports/reply-pacing-policy.port.js';
import {
  CHANNEL_CONNECTION_REPOSITORY,
  type ChannelConnectionRepository,
} from './application/ports/channel-connection.repository.js';
import {
  CONVERSATION_ARTIFACT_REPOSITORY,
  type ConversationArtifactRepository,
} from './application/ports/conversation-artifact.repository.js';
import { DrizzleMessagingAuditWriter } from './adapters/out/persistence/drizzle-messaging-audit.writer.js';
import { DrizzleConfirmationEvidence } from './adapters/out/persistence/drizzle-confirmation-evidence.js';
import { DrizzleConversationConfirmationRepository } from './adapters/out/persistence/drizzle-conversation-confirmation.repository.js';
import { ConversationConfirmationService } from './application/use-cases/conversation-confirmation.service.js';
import { DrizzleConversationAdmissionRepository } from './adapters/out/persistence/drizzle-conversation-admission.repository.js';
import { DrizzleAgentHistory } from './adapters/out/persistence/drizzle-agent-history.js';
import { AGENT_HISTORY_READER } from './contracts/agent-history.js';
import {
  CONVERSATIONS_QUERY_REPOSITORY,
  type ConversationsQueryRepository,
} from './application/ports/conversations-query.repository.js';
import {
  MESSAGING_AUDIT_WRITER,
  type MessagingAuditWriter,
} from './application/ports/messaging-audit.port.js';
import {
  MESSAGING_INTAKE_REPOSITORY,
  type MessagingIntakeRepository,
} from './application/ports/messaging-intake.repository.js';
import {
  MESSAGING_CONTACT_DIRECTORY_PORT,
  MESSAGING_PRESENCE_PORT,
  MESSAGING_SESSION_LIFECYCLE_PORT,
  MESSAGING_TRANSPORT_PORT,
  type MessagingContactDirectoryPort,
  type MessagingPresencePort,
  type MessagingSessionLifecyclePort,
  type MessagingTransportPort,
} from './application/ports/index.js';
import { ChannelConnectionsService } from './application/use-cases/channel-connections.service.js';
import { ConnectionObservationService } from './application/use-cases/connection-observation.service.js';
import { ContactNameService } from './application/use-cases/contact-name.service.js';
import { ConversationsService } from './application/use-cases/conversations.service.js';
import { HandoffControlsService } from './application/use-cases/handoff-controls.service.js';
import { ConversationAdmissionService } from './application/use-cases/conversation-admission.service.js';
import { MessagingWorkerService } from './application/use-cases/messaging-worker.service.js';
import { OutboundDispatchService } from './application/use-cases/outbound-dispatch.service.js';
import { ReplyPacingService } from './application/use-cases/reply-pacing.service.js';
import { SendPacingService } from './application/use-cases/send-pacing.service.js';
import { WebhookIntakeService } from './application/use-cases/webhook-intake.service.js';

const DEV_ONLY_FALLBACK_CREDENTIALS_KEY =
  '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

export const WAHA_WEBHOOK_SECRET_RESOLVER = Symbol(
  'WAHA_WEBHOOK_SECRET_RESOLVER',
);

interface WahaRuntimeBundle {
  readonly transport: MessagingTransportPort;
  readonly sessionLifecycle: MessagingSessionLifecyclePort;
  readonly presence: MessagingPresencePort;
  readonly contacts: MessagingContactDirectoryPort;
}

const WAHA_RUNTIME_BUNDLE = Symbol('WAHA_RUNTIME_BUNDLE');

function resolveCredentialCipher(): CredentialCipher {
  const configured = process.env.MESSAGING_CREDENTIALS_KEY?.trim();
  if (configured) {
    return new AesGcmCredentialCipher(configured);
  }
  const env = process.env.NODE_ENV;
  if (env !== 'development' && env !== 'test') {
    const missing = (): never => {
      throw new Error(
        'MESSAGING_CREDENTIALS_KEY is required outside development/test to encrypt webhook credentials',
      );
    };
    return { encrypt: missing, decrypt: missing };
  }
  return new AesGcmCredentialCipher(DEV_ONLY_FALLBACK_CREDENTIALS_KEY);
}

function buildOptionalWahaBundle(
  secretResolver: WebhookSecretResolver,
): WahaRuntimeBundle | null {
  const baseUrl = process.env.WAHA_BASE_URL?.trim();
  const apiKey = process.env.WAHA_API_KEY?.trim();
  if (!baseUrl || !apiKey) {
    return null;
  }
  const config = validateWahaAdapterConfig({
    baseUrl,
    apiKey,
    ...(process.env.WAHA_WEBHOOK_CALLBACK_URL?.trim()
      ? { webhookCallbackUrl: process.env.WAHA_WEBHOOK_CALLBACK_URL.trim() }
      : {}),
    enableMessageStorage: process.env.WAHA_ENABLE_MESSAGE_STORAGE !== 'false',
  });
  const httpClient = new WahaHttpClient({ config });
  return {
    transport: new WahaMessagingTransportAdapter({
      config,
      httpClient,
      secretResolver,
    }),
    sessionLifecycle: new WahaSessionLifecycleAdapter({
      config,
      httpClient,
      secretResolver,
    }),
    presence: new WahaPresenceAdapter({ config, httpClient }),
    contacts: new WahaContactDirectoryAdapter({ config, httpClient }),
  };
}

@Module({
  imports: [DatabaseModule, JobsModule, TenantsModule, CustomersModule],
  controllers: [
    ChannelConnectionsController,
    ConversationsController,
    HandoffControlsController,
    PublicWhatsappLinksController,
    WahaWebhookController,
  ],
  providers: [
    { provide: AGENT_HISTORY_READER, useClass: DrizzleAgentHistory },
    {
      provide: ConversationAdmissionService,
      inject: [
        HandoffControlsService,
        CHANNEL_CONNECTION_REPOSITORY,
        MESSAGING_INTAKE_REPOSITORY,
        ConversationConfirmationService,
      ],
      useFactory: (
        controls: HandoffControlsService,
        connections: ChannelConnectionRepository,
        intake: MessagingIntakeRepository,
        confirmations: ConversationConfirmationService,
      ) =>
        new ConversationAdmissionService(
          controls,
          connections,
          intake,
          new DrizzleConversationAdmissionRepository(),
          confirmations,
          new DrizzleConversationConfirmationRepository(),
        ),
    },
    {
      provide: ConversationConfirmationService,
      inject: [MESSAGING_INTAKE_REPOSITORY, CONVERSATION_ARTIFACT_REPOSITORY],
      useFactory: (
        intake: MessagingIntakeRepository,
        artifacts: ConversationArtifactRepository,
      ) =>
        new ConversationConfirmationService(
          intake,
          artifacts,
          new DrizzleConversationConfirmationRepository(),
          new DrizzleConfirmationEvidence(),
        ),
    },
    {
      provide: CREDENTIAL_CIPHER,
      useFactory: () => resolveCredentialCipher(),
    },
    {
      provide: CHANNEL_CONNECTION_REPOSITORY,
      inject: [DATABASE_CONNECTION],
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleChannelConnectionRepository(connection.db),
    },
    {
      provide: CONVERSATIONS_QUERY_REPOSITORY,
      inject: [REPLY_PACING_POLICY],
      useFactory: (policy: ReplyPacingPolicy | null) =>
        new DrizzleConversationsQueryRepository(policy),
    },
    {
      provide: MESSAGING_INTAKE_REPOSITORY,
      inject: [DATABASE_CONNECTION],
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleMessagingIntakeRepository(connection.db),
    },
    {
      provide: CONVERSATION_ARTIFACT_REPOSITORY,
      useFactory: () => new DrizzleConversationArtifactRepository(),
    },
    {
      provide: MESSAGING_AUDIT_WRITER,
      useFactory: () => new DrizzleMessagingAuditWriter(),
    },
    {
      provide: WAHA_WEBHOOK_SECRET_RESOLVER,
      inject: [DATABASE_CONNECTION, CREDENTIAL_CIPHER],
      useFactory: (connection: DatabaseConnection, cipher: CredentialCipher) =>
        new DrizzleWebhookSecretResolver(connection.db, cipher),
    },
    {
      provide: WAHA_RUNTIME_BUNDLE,
      inject: [WAHA_WEBHOOK_SECRET_RESOLVER],
      useFactory: (secretResolver: WebhookSecretResolver) =>
        buildOptionalWahaBundle(secretResolver),
    },
    {
      provide: MESSAGING_TRANSPORT_PORT,
      inject: [WAHA_RUNTIME_BUNDLE],
      useFactory: (bundle: WahaRuntimeBundle | null) =>
        bundle?.transport ?? null,
    },
    {
      provide: MESSAGING_SESSION_LIFECYCLE_PORT,
      inject: [WAHA_RUNTIME_BUNDLE],
      useFactory: (bundle: WahaRuntimeBundle | null) =>
        bundle?.sessionLifecycle ?? null,
    },
    {
      provide: MESSAGING_PRESENCE_PORT,
      inject: [WAHA_RUNTIME_BUNDLE],
      useFactory: (bundle: WahaRuntimeBundle | null) =>
        bundle?.presence ?? null,
    },
    {
      provide: MESSAGING_CONTACT_DIRECTORY_PORT,
      inject: [WAHA_RUNTIME_BUNDLE],
      useFactory: (bundle: WahaRuntimeBundle | null) =>
        bundle?.contacts ?? null,
    },
    {
      provide: ContactNameService,
      inject: [
        PG_BOSS_WORKER,
        TRANSACTION_RUNNER,
        CHANNEL_CONNECTION_REPOSITORY,
        SCHEDULER_PORT,
        MESSAGING_CONTACT_DIRECTORY_PORT,
      ],
      useFactory: (
        worker: PgBossWorkerService | null,
        transactions: TransactionRunner,
        connections: ChannelConnectionRepository,
        scheduler: SchedulerPort,
        contacts: MessagingContactDirectoryPort | null,
      ) =>
        new ContactNameService(
          worker,
          transactions,
          connections,
          scheduler,
          contacts,
        ),
    },
    {
      provide: PERMISSION_CHECKER,
      inject: [DATABASE_CONNECTION],
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleMessagingPermissionChecker(connection.db),
    },
    {
      provide: MESSAGING_REQUEST_CONTEXT,
      inject: [DATABASE_CONNECTION],
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleSessionMessagingRequestContext(connection.db, {
          ...(process.env.SESSION_COOKIE_NAME?.trim()
            ? { cookieName: process.env.SESSION_COOKIE_NAME.trim() }
            : {}),
          ...(process.env.CRM_ALLOWED_ORIGIN?.trim()
            ? { allowedOrigin: process.env.CRM_ALLOWED_ORIGIN.trim() }
            : {}),
        }),
    },
    {
      // Every connection is WAHA, so the profile is always bound: a missing
      // WAHA configuration is not an opt-out of pacing (ADR-0007). A provider
      // without a policy binds null and waits nothing.
      provide: REPLY_PACING_POLICY,
      useFactory: (): ReplyPacingPolicy =>
        new WahaReplyPacingPolicy(readWahaPacingConfig(process.env)),
    },
    {
      provide: ReplyPacingService,
      inject: [
        DATABASE_CONNECTION,
        TRANSACTION_RUNNER,
        MESSAGING_INTAKE_REPOSITORY,
        SCHEDULER_PORT,
        REPLY_PACING_POLICY,
      ],
      useFactory: (
        connection: DatabaseConnection,
        transactions: TransactionRunner,
        intake: MessagingIntakeRepository,
        scheduler: SchedulerPort,
        policy: ReplyPacingPolicy | null,
      ) =>
        policy
          ? new ReplyPacingService(
              transactions,
              intake,
              new DrizzleReplyQueueRepository(connection.db),
              scheduler,
              policy,
            )
          : null,
    },
    {
      provide: SendPacingService,
      inject: [
        DATABASE_CONNECTION,
        TRANSACTION_RUNNER,
        MESSAGING_INTAKE_REPOSITORY,
        SCHEDULER_PORT,
        REPLY_PACING_POLICY,
        ReplyPacingService,
      ],
      useFactory: (
        connection: DatabaseConnection,
        transactions: TransactionRunner,
        intake: MessagingIntakeRepository,
        scheduler: SchedulerPort,
        policy: ReplyPacingPolicy | null,
        pacing: ReplyPacingService | null,
      ) =>
        policy && pacing
          ? new SendPacingService(
              transactions,
              intake,
              new DrizzleReplyQueueRepository(connection.db),
              scheduler,
              policy,
              pacing,
            )
          : null,
    },
    {
      // The single restriction reducer used by every connection writer.
      provide: ConnectionObservationService,
      inject: [
        TRANSACTION_RUNNER,
        CHANNEL_CONNECTION_REPOSITORY,
        MESSAGING_INTAKE_REPOSITORY,
        MESSAGING_AUDIT_WRITER,
        ReplyPacingService,
      ],
      useFactory: (
        transactions: TransactionRunner,
        connections: ChannelConnectionRepository,
        intake: MessagingIntakeRepository,
        audit: MessagingAuditWriter,
        pacing: ReplyPacingService | null,
      ) =>
        new ConnectionObservationService(
          transactions,
          connections,
          intake,
          audit,
          undefined,
          pacing,
        ),
    },
    {
      provide: ChannelConnectionsService,
      inject: [
        TRANSACTION_RUNNER,
        PERMISSION_CHECKER,
        CHANNEL_CONNECTION_REPOSITORY,
        CREDENTIAL_CIPHER,
        MESSAGING_AUDIT_WRITER,
        MESSAGING_SESSION_LIFECYCLE_PORT,
        MESSAGING_INTAKE_REPOSITORY,
        ConnectionObservationService,
      ],
      useFactory: (
        transactions: TransactionRunner,
        permissions: PermissionChecker,
        repository: ChannelConnectionRepository,
        cipher: CredentialCipher,
        audit: MessagingAuditWriter,
        sessionLifecycle: MessagingSessionLifecyclePort | null,
        intake: MessagingIntakeRepository,
        observations: ConnectionObservationService,
      ) =>
        new ChannelConnectionsService(
          transactions,
          permissions,
          repository,
          cipher,
          audit,
          sessionLifecycle,
          intake,
          undefined,
          undefined,
          observations,
        ),
    },
    {
      provide: WebhookIntakeService,
      inject: [
        TRANSACTION_RUNNER,
        CHANNEL_CONNECTION_REPOSITORY,
        MESSAGING_INTAKE_REPOSITORY,
        CUSTOMER_IDENTITY,
        SCHEDULER_PORT,
        MESSAGING_TRANSPORT_PORT,
        MESSAGING_AUDIT_WRITER,
        ConnectionObservationService,
        SendPacingService,
      ],
      useFactory: (
        transactions: TransactionRunner,
        connections: ChannelConnectionRepository,
        intake: MessagingIntakeRepository,
        customerIdentity: CustomerIdentity,
        scheduler: SchedulerPort,
        transport: MessagingTransportPort | null,
        audit: MessagingAuditWriter,
        observations: ConnectionObservationService,
        sendPacing: SendPacingService | null,
      ) =>
        new WebhookIntakeService(
          transactions,
          connections,
          intake,
          customerIdentity,
          scheduler,
          transport,
          audit,
          observations,
          undefined,
          sendPacing,
        ),
    },
    {
      provide: OutboundDispatchService,
      inject: [
        TRANSACTION_RUNNER,
        MESSAGING_INTAKE_REPOSITORY,
        SCHEDULER_PORT,
        MESSAGING_TRANSPORT_PORT,
        ConnectionObservationService,
        SendPacingService,
        MESSAGING_PRESENCE_PORT,
      ],
      useFactory: (
        transactions: TransactionRunner,
        intake: MessagingIntakeRepository,
        scheduler: SchedulerPort,
        transport: MessagingTransportPort | null,
        observations: ConnectionObservationService,
        sendPacing: SendPacingService | null,
        presence: MessagingPresencePort | null,
      ) =>
        new OutboundDispatchService(
          transactions,
          intake,
          scheduler,
          transport,
          undefined,
          observations,
          sendPacing,
          presence,
        ),
    },
    {
      provide: ConversationsService,
      inject: [
        TRANSACTION_RUNNER,
        PERMISSION_CHECKER,
        CONVERSATIONS_QUERY_REPOSITORY,
        MESSAGING_INTAKE_REPOSITORY,
        OutboundDispatchService,
        SCHEDULER_PORT,
        MESSAGING_AUDIT_WRITER,
        MESSAGING_PRESENCE_PORT,
      ],
      useFactory: (
        transactions: TransactionRunner,
        permissions: PermissionChecker,
        queries: ConversationsQueryRepository,
        intake: MessagingIntakeRepository,
        outbound: OutboundDispatchService,
        scheduler: SchedulerPort,
        audit: MessagingAuditWriter,
        presence: MessagingPresencePort | null,
      ) =>
        new ConversationsService(
          transactions,
          permissions,
          queries,
          intake,
          outbound,
          scheduler,
          audit,
          presence,
        ),
    },
    {
      provide: HandoffControlsService,
      inject: [
        TRANSACTION_RUNNER,
        PERMISSION_CHECKER,
        CHANNEL_CONNECTION_REPOSITORY,
        MESSAGING_INTAKE_REPOSITORY,
        SCHEDULER_PORT,
        MESSAGING_AUDIT_WRITER,
      ],
      useFactory: (
        transactions: TransactionRunner,
        permissions: PermissionChecker,
        connections: ChannelConnectionRepository,
        intake: MessagingIntakeRepository,
        scheduler: SchedulerPort,
        audit: MessagingAuditWriter,
      ) =>
        new HandoffControlsService(
          transactions,
          permissions,
          connections,
          intake,
          scheduler,
          audit,
        ),
    },
    {
      provide: MessagingWorkerService,
      inject: [
        PG_BOSS_WORKER,
        TRANSACTION_RUNNER,
        MESSAGING_INTAKE_REPOSITORY,
        SCHEDULER_PORT,
        OutboundDispatchService,
        MESSAGING_AUDIT_WRITER,
        MESSAGING_SESSION_LIFECYCLE_PORT,
        CHANNEL_CONNECTION_REPOSITORY,
        ConnectionObservationService,
        ReplyPacingService,
        SendPacingService,
      ],
      useFactory: (
        worker: PgBossWorkerService | null,
        transactions: TransactionRunner,
        intake: MessagingIntakeRepository,
        scheduler: SchedulerPort,
        outbound: OutboundDispatchService,
        audit: MessagingAuditWriter,
        sessionLifecycle: MessagingSessionLifecyclePort | null,
        connections: ChannelConnectionRepository,
        observations: ConnectionObservationService,
        pacing: ReplyPacingService | null,
        sendPacing: SendPacingService | null,
      ) =>
        new MessagingWorkerService(
          worker,
          transactions,
          intake,
          scheduler,
          outbound,
          audit,
          undefined,
          sessionLifecycle,
          connections,
          observations,
          pacing,
          sendPacing,
        ),
    },
  ],
  exports: [
    AGENT_HISTORY_READER,
    ConversationAdmissionService,
    ConversationConfirmationService,
    ChannelConnectionsService,
    ConversationsService,
    HandoffControlsService,
    WebhookIntakeService,
    OutboundDispatchService,
    MessagingWorkerService,
    ReplyPacingService,
    SendPacingService,
    ContactNameService,
    CHANNEL_CONNECTION_REPOSITORY,
    CONVERSATIONS_QUERY_REPOSITORY,
    MESSAGING_INTAKE_REPOSITORY,
    CONVERSATION_ARTIFACT_REPOSITORY,
    CREDENTIAL_CIPHER,
    MESSAGING_AUDIT_WRITER,
    MESSAGING_TRANSPORT_PORT,
    MESSAGING_SESSION_LIFECYCLE_PORT,
    MESSAGING_PRESENCE_PORT,
    WAHA_WEBHOOK_SECRET_RESOLVER,
  ],
})
export class MessagingModule {}
