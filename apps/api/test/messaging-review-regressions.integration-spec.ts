// Real PostgreSQL 18 + real pg-boss 12.38.2 regression tests proving fixes for
// independent review findings:
// - BLOCKER #1: Unoverridden `MessagingAgentWorkflowModule` DI wiring executes
//   `GraphConversationRuntime` + `MessagingArtifactStore` + `MessagingAuthorityAdapter`
//   and commits batch completion + outbound dispatch atomically inside TX2.
// - BLOCKER #3: Fast WAHA `api_echo` racing `OutboundDispatchService` TX2 reconciles
//   cleanly without `23505` unique violation or stuck `SUBMITTING` dispatches.
// - MAJOR #3: `SUBMITTING` -> `UNKNOWN` recovery returns updated `UNKNOWN` status
//   and persists missing `AI_REPLY` message rows on resolved recovery.
// - MAJOR #4: Pre-takeover unbatched `eligible_for_ai` messages are permanently
//   suppressed and never swept after a subsequent handback.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  conversationBatches,
  conversations,
  createDatabase,
  customers,
  type DatabaseConnection,
  messages,
  outboundDispatches,
  roles,
  tenantMemberships,
  tenants,
  users,
} from '@agendoxa/database';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  AesGcmCredentialCipher,
  CREDENTIAL_CIPHER,
} from '../src/modules/messaging/adapters/out/security/credential-cipher.js';
import {
  CHANNEL_CONNECTION_REPOSITORY,
  type ChannelConnectionRepository,
} from '../src/modules/messaging/application/ports/channel-connection.repository.js';
import {
  MESSAGING_TRANSPORT_PORT,
  type MessagingTransportPort,
  type RecoverStatusCommand,
  type RecoverStatusResult,
  type SendOutcome,
  type SendTextCommand,
} from '../src/modules/messaging/application/ports/index.js';
import {
  MESSAGING_INTAKE_REPOSITORY,
  type MessagingIntakeRepository,
} from '../src/modules/messaging/application/ports/messaging-intake.repository.js';
import { ConversationsService } from '../src/modules/messaging/application/use-cases/conversations.service.js';
import { HandoffControlsService } from '../src/modules/messaging/application/use-cases/handoff-controls.service.js';
import { MessagingWorkerService } from '../src/modules/messaging/application/use-cases/messaging-worker.service.js';
import { OutboundDispatchService } from '../src/modules/messaging/application/use-cases/outbound-dispatch.service.js';
import { verifiedTenantContext } from '../src/platform/context/tenant-context.js';
import {
  createScheduledAction,
  JOB_KINDS,
  JOB_OBSERVABILITY_PORT,
  SCHEDULER_PORT,
} from '../src/platform/jobs/index.js';
import { PG_BOSS_WORKER } from '../src/platform/jobs/jobs.module.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import {
  buildExclusiveQueueOptions,
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
} from '../src/platform/jobs/pg-boss-config.js';
import { PgBossSchedulerAdapter } from '../src/platform/jobs/pg-boss-scheduler.adapter.js';
import { PgBossWorkerService } from '../src/platform/jobs/pg-boss-worker.service.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import { ConversationOrchestrationService } from '../src/workflows/messaging/conversation-orchestration.service.js';

const testDatabaseUrl = process.env.DATABASE_URL_TEST;
const runIntegration = Boolean(testDatabaseUrl);

const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

describe.skipIf(!runIntegration)(
  'Messaging lane review-remediation regressions (PostgreSQL 18 + pg-boss)',
  () => {
    const dbName = `agendoxa_msg_reg_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    let adminClient: pg.Client;
    let dbConn: DatabaseConnection;
    let boss: ReturnType<typeof createRuntimePgBoss>;
    let app: INestApplication;

    const cipher = new AesGcmCredentialCipher(
      '445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233',
    );
    const tenantId = randomUUID();
    const userId = randomUUID();
    const membershipId = randomUUID();
    const connId = randomUUID();

    let nextSendHandler:
      ((cmd: SendTextCommand) => Promise<SendOutcome>) | null = null;
    const scriptedRecoveries = new Map<string, RecoverStatusResult>();

    beforeAll(async () => {
      if (!testDatabaseUrl) return;
      const baseUrl = new URL(testDatabaseUrl);
      adminClient = new pg.Client({ connectionString: baseUrl.toString() });
      await adminClient.connect();
      await adminClient.query(`CREATE DATABASE ${quoteIdentifier(dbName)}`);

      const isolatedUrl = new URL(baseUrl.toString());
      isolatedUrl.pathname = `/${dbName}`;

      const pnpmCmd =
        process.platform === 'win32' &&
        existsSync('C:\\nvm4w\\nodejs\\pnpm.cmd')
          ? 'C:\\nvm4w\\nodejs\\pnpm.cmd'
          : 'pnpm';
      const migrateResult = spawnSync(
        pnpmCmd,
        ['exec', 'tsx', 'scripts/migrate.ts'],
        {
          cwd: databasePackage,
          env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
          shell: process.platform === 'win32',
          encoding: 'utf8',
        },
      );
      if (migrateResult.status !== 0) {
        throw new Error(
          `Migration failed: ${migrateResult.stderr || migrateResult.stdout}`,
        );
      }

      await migrateJobsSchema(isolatedUrl.toString(), 'pgboss');
      dbConn = createDatabase(isolatedUrl.toString());

      await dbConn.db.insert(tenants).values({
        id: tenantId,
        name: 'Negocio Regresiones',
        slug: 'negocio-regresiones',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
        aiEnabled: true,
      });

      const roleId = randomUUID();
      await dbConn.db.insert(users).values({
        id: userId,
        email: 'reg-admin@agendoxa.test',
        fullName: 'Reg Admin',
        status: 'ACTIVE',
      });
      await dbConn.db.insert(roles).values({
        id: roleId,
        tenantId,
        name: 'Admin',
        systemKey: 'ADMIN',
        isProtected: true,
        isActive: true,
      });
      await dbConn.db.insert(tenantMemberships).values({
        id: membershipId,
        tenantId,
        userId,
        roleId,
        status: 'ACTIVE',
      });

      const jobsConfig = readPgBossRuntimeConfig({
        JOBS_ENABLED: 'true',
        PGBOSS_SCHEMA: 'pgboss',
        PGBOSS_POLLING_INTERVAL_SECONDS: '1',
      });
      boss = createRuntimePgBoss(isolatedUrl.toString(), jobsConfig);
      await boss.start();
      for (const kind of JOB_KINDS) {
        await boss.createQueue(
          kind,
          buildExclusiveQueueOptions(kind, jobsConfig),
        );
      }
      const schedulerAdapter = new PgBossSchedulerAdapter(
        boss,
        jobsConfig.schema,
      );
      const workerService = new PgBossWorkerService(boss, jobsConfig, {
        reconciliationIntervalMs: 0,
      });

      const mockTransport: MessagingTransportPort = {
        capabilities: {
          provider: 'WAHA',
          sessionLifecycle: 'qr_managed',
          inboundMediaDownload: true,
          statusRecovery: true,
          nativeHumanDetection: 'unqualified',
          webhookAuthenticationKind: 'cryptographic_signature',
          supportedMediaMimeTypes: [
            'image/jpeg',
            'image/png',
            'application/pdf',
          ],
        },
        verifyWebhookIngress: () =>
          Promise.resolve({ kind: 'rejected', reason: 'invalid_signature' }),
        normalizeEvent: () => ({
          kind: 'ignored',
          reason: 'unsupported_event',
        }),
        readMessageMedia: () =>
          Promise.resolve({ kind: 'failed', failure: { code: 'unavailable' } }),
        sendText: async (cmd) => {
          if (nextSendHandler) {
            return nextSendHandler(cmd);
          }
          return {
            kind: 'accepted',
            providerMessageId: `true_${cmd.recipientExternalId}_${cmd.attemptId.slice(0, 8)}`,
            correlationRef: cmd.correlationRef,
            acceptedAt: new Date().toISOString(),
          };
        },
        recoverStatus: (cmd: RecoverStatusCommand) =>
          Promise.resolve(
            scriptedRecoveries.get(
              cmd.providerMessageId ?? cmd.correlationRef,
            ) ?? {
              kind: 'unresolved',
              reason: 'pending',
            },
          ),
      };

      // Boot real AppModule WITHOUT overriding CONVERSATION_RUNTIME_PORT or DRAFT_TEXT_RESOLVER!
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(DATABASE_CONNECTION)
        .useValue(dbConn)
        .overrideProvider(CREDENTIAL_CIPHER)
        .useValue(cipher)
        .overrideProvider(SCHEDULER_PORT)
        .useValue(schedulerAdapter)
        .overrideProvider(JOB_OBSERVABILITY_PORT)
        .useValue(schedulerAdapter)
        .overrideProvider(PG_BOSS_WORKER)
        .useValue(workerService)
        .overrideProvider(MESSAGING_TRANSPORT_PORT)
        .useValue(mockTransport)
        .compile();

      app = moduleRef.createNestApplication({ rawBody: true });
      await app.init();

      const txRunner = app.get<TransactionRunner>(TRANSACTION_RUNNER);
      const connRepo = app.get<ChannelConnectionRepository>(
        CHANNEL_CONNECTION_REPOSITORY,
      );
      const now = new Date();
      await txRunner.runInTenant(tenantId, async (scope) => {
        await connRepo.create(scope, {
          id: connId,
          tenantId,
          label: 'Principal Reg',
          provider: 'WAHA',
          providerInstanceKey: 'inst-reg-1',
          phoneNumber: '+5491199990001',
          scope: { kind: 'GENERAL' },
          isPublic: true,
          aiEnabled: true,
          handoffPresetMinutes: 30,
          webhookCredentialRef: 'ref-reg-1',
          activeSecretEncrypted: cipher.encrypt('reg-secret-123456'),
          now,
        });
        await connRepo.updateConnectionStatus(scope, tenantId, connId, {
          status: 'CONNECTED',
          error: null,
          lastConnectedAt: now,
          now,
        });
      });
    }, 60_000);

    afterAll(async () => {
      if (app) await app.close();
      if (boss) await boss.stop({ graceful: true, timeout: 5_000 });
      if (dbConn) await dbConn.close();
      if (adminClient) {
        await adminClient.query(
          `DROP DATABASE IF EXISTS ${quoteIdentifier(dbName)} WITH (FORCE)`,
        );
        await adminClient.end();
      }
    }, 30_000);

    it('runs unoverridden MessagingAgentWorkflowModule GraphConversationRuntime end-to-end and commits dispatch atomically (BLOCKER #1 & #2)', async () => {
      const txRunner = app.get<TransactionRunner>(TRANSACTION_RUNNER);
      const connRepo = app.get<ChannelConnectionRepository>(
        CHANNEL_CONNECTION_REPOSITORY,
      );
      const intake = app.get<MessagingIntakeRepository>(
        MESSAGING_INTAKE_REPOSITORY,
      );
      const orchestrator = app.get(ConversationOrchestrationService);
      const now = new Date();

      const customerId = randomUUID();
      await dbConn.db.insert(customers).values({
        id: customerId,
        tenantId,
        phone: null,
        fullName: null,
      });

      const { conversationId, batchId } = await txRunner.runInTenant(
        tenantId,
        async (scope) => {
          const identity = await connRepo.upsertExternalIdentity(scope, {
            tenantId,
            connectionId: connId,
            provider: 'WAHA',
            externalSenderId: '1010101010@lid',
            now,
          });
          const conv = await intake.findOrCreateConversationForUpdate(scope, {
            tenantId,
            connectionId: connId,
            externalIdentityId: identity.id,
            externalSenderId: '1010101010@lid',
            customerId,
            now,
          });
          await intake.insertMessage(scope, {
            tenantId,
            connectionId: connId,
            conversationId: conv.id,
            direction: 'INBOUND',
            authorKind: 'CUSTOMER',
            technicalOrigin: 'inbound_webhook',
            authorshipEvidence: 'customer_inbound',
            providerMessageId: 'false_1010101010@lid_REG1',
            contentKind: 'TEXT',
            body: 'Hola, quiero consultar turnos.',
            receivedAt: now,
            timelinessInstant: now,
            timelinessBasis: 'RECEIVED_AT',
            occurredAt: now,
            eligibleForAi: true,
          });
          await intake.updateConversationState(scope, tenantId, conv.id, {
            inboundGeneration: 1,
            now,
          });
          const batch = await intake.createReadyBatchForGeneration(scope, {
            tenantId,
            connectionId: connId,
            conversationId: conv.id,
            expectedGeneration: 1,
            controlRevision: 'rev-1',
            deadlineAt: new Date(now.getTime() + 30_000),
            now,
          });
          return { conversationId: conv.id, batchId: batch!.id };
        },
      );

      const outcome = await orchestrator.handleBatchReady(
        createScheduledAction({
          tenantId,
          kind: 'conversation.batch-ready.v1',
          targetId: batchId,
          generation: '1',
          dueAt: now.toISOString(),
        }),
      );

      expect(outcome?.kind).toBe('reply_prepared');

      const [batchRow] = await dbConn.db
        .select()
        .from(conversationBatches)
        .where(eq(conversationBatches.id, batchId));
      expect(batchRow?.status).toBe('COMPLETED');
      expect(batchRow?.draftText).toBe('Hola, ¿en qué te puedo ayudar?');

      const [convRow] = await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId));
      expect(convRow?.activeBatchId).toBeNull();

      const dispatches = await dbConn.db
        .select()
        .from(outboundDispatches)
        .where(eq(outboundDispatches.batchId, batchId));
      expect(dispatches).toHaveLength(1);
      expect(dispatches[0]?.dispatchStatus).toBe('PENDING_SEND');
    });

    it('reconciles fast api_echo racing CRM_MANUAL TX2 without 23505 and suppresses pre-takeover unbatched messages permanently (BLOCKER #3 & MAJOR #4)', async () => {
      const txRunner = app.get<TransactionRunner>(TRANSACTION_RUNNER);
      const connRepo = app.get<ChannelConnectionRepository>(
        CHANNEL_CONNECTION_REPOSITORY,
      );
      const intake = app.get<MessagingIntakeRepository>(
        MESSAGING_INTAKE_REPOSITORY,
      );
      const conversationsSvc = app.get(ConversationsService);
      const controlsSvc = app.get(HandoffControlsService);
      const workerSvc = app.get(MessagingWorkerService);
      const outboundSvc = app.get(OutboundDispatchService);
      const now = new Date();

      const ctx = verifiedTenantContext({
        tenantId,
        actor: { kind: 'member', userId, membershipId },
      });

      const conversationId = await txRunner.runInTenant(
        tenantId,
        async (scope) => {
          const identity = await connRepo.upsertExternalIdentity(scope, {
            tenantId,
            connectionId: connId,
            provider: 'WAHA',
            externalSenderId: '2020202020@lid',
            now,
          });
          const conv = await intake.findOrCreateConversationForUpdate(scope, {
            tenantId,
            connectionId: connId,
            externalIdentityId: identity.id,
            externalSenderId: '2020202020@lid',
            customerId: null,
            now,
          });
          // Unbatched customer message arriving before takeover (MAJOR #4).
          await intake.insertMessage(scope, {
            tenantId,
            connectionId: connId,
            conversationId: conv.id,
            direction: 'INBOUND',
            authorKind: 'CUSTOMER',
            technicalOrigin: 'inbound_webhook',
            authorshipEvidence: 'customer_inbound',
            providerMessageId: 'false_2020202020@lid_PRETAKEOVER',
            contentKind: 'TEXT',
            body: 'Mensaje previo al takeover',
            receivedAt: now,
            timelinessInstant: now,
            timelinessBasis: 'RECEIVED_AT',
            occurredAt: now,
            eligibleForAi: true,
          });
          await intake.updateConversationState(scope, tenantId, conv.id, {
            inboundGeneration: 1,
            lastMessageAt: now,
            now,
          });
          return conv.id;
        },
      );

      // Takeover -> handback: pre-takeover unbatched message MUST remain suppressed!
      await controlsSvc.takeoverConversation(ctx, conversationId, {
        mode: 'INDEFINITE',
      });
      await controlsSvc.handbackConversation(ctx, conversationId, {
        clearAmbiguity: true,
      });

      // Even if a delayed group job runs now, zero batches are created for the pre-takeover message.
      await workerSvc.handleConversationGroup(
        createScheduledAction({
          tenantId,
          kind: 'conversation.group.v1',
          targetId: conversationId,
          generation: '1',
          dueAt: now.toISOString(),
        }),
      );
      const batchesAfterHandback = await dbConn.db
        .select()
        .from(conversationBatches)
        .where(eq(conversationBatches.conversationId, conversationId));
      expect(batchesAfterHandback).toHaveLength(0);

      // Simulate fast WAHA `api_echo` webhook inserting `(connId, racedProviderId)`
      // DURING `transport.sendText`, right before `OutboundDispatchService` TX2 commits!
      const racedProviderId = 'true_2020202020@lid_FAST_ECHO';
      nextSendHandler = async (cmd) => {
        await txRunner.runInTenant(tenantId, async (scope) => {
          await intake.insertMessage(scope, {
            tenantId,
            connectionId: connId,
            conversationId,
            direction: 'OUTBOUND',
            authorKind: 'UNRESOLVED',
            technicalOrigin: 'api_echo',
            authorshipEvidence: 'provider_api_echo_unmatched',
            providerMessageId: racedProviderId,
            contentKind: 'TEXT',
            body: cmd.text,
            receivedAt: new Date(),
            timelinessInstant: new Date(),
            timelinessBasis: 'RECEIVED_AT',
            occurredAt: new Date(),
            eligibleForAi: false,
          });
        });
        return {
          kind: 'accepted',
          providerMessageId: racedProviderId,
          correlationRef: cmd.correlationRef,
          acceptedAt: new Date().toISOString(),
        };
      };

      const manualRes = await conversationsSvc.sendManualMessage(
        ctx,
        conversationId,
        { text: 'Hola, te atiende una persona!' },
        'idem-fast-echo-race-key-001',
      );
      nextSendHandler = null;

      expect(manualRes.dispatch.status).toBe('ACCEPTED');
      expect(manualRes.message.authorKind).toBe('HUMAN');

      const matchingMsgs = await dbConn.db
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.connectionId, connId),
            eq(messages.providerMessageId, racedProviderId),
          ),
        );
      expect(matchingMsgs).toHaveLength(1);
      expect(matchingMsgs[0]?.authorKind).toBe('HUMAN');
      expect(matchingMsgs[0]?.id).toBe(manualRes.message.id);

      // MAJOR #3: AI_REPLY dispatch crashed in SUBMITTING -> recoverUnknownDispatch returns
      // UNKNOWN when unresolved, then creates/links the AI message row when resolved as DELIVERED!
      const crashedDispatch = await txRunner.runInTenant(
        tenantId,
        async (scope) => {
          return intake.createOutboundDispatch(scope, {
            id: randomUUID(),
            tenantId,
            connectionId: connId,
            conversationId,
            sourceKind: 'AI_REPLY',
            recipientExternalId: '2020202020@lid',
            body: 'Respuesta IA recuperada',
            attemptId: randomUUID(),
            correlationRef: randomUUID(),
            authorizationRevision: 'rev-2',
            now,
          });
        },
      );
      await dbConn.db
        .update(outboundDispatches)
        .set({ dispatchStatus: 'SUBMITTING', submittedAt: now })
        .where(eq(outboundDispatches.id, crashedDispatch.id));

      const stillUnknown = await outboundSvc.recoverUnknownDispatch(
        tenantId,
        crashedDispatch.id,
      );
      expect(stillUnknown?.dispatchStatus).toBe('UNKNOWN');

      const recoveredProviderId = 'true_2020202020@lid_RECOVERED_AI';
      scriptedRecoveries.set(crashedDispatch.correlationRef, {
        kind: 'known',
        providerMessageId: recoveredProviderId,
        state: 'DELIVERED',
        observedAt: new Date().toISOString(),
      });

      const resolved = await outboundSvc.recoverUnknownDispatch(
        tenantId,
        crashedDispatch.id,
      );
      expect(resolved?.dispatchStatus).toBe('DELIVERED');
      expect(resolved?.providerMessageId).toBe(recoveredProviderId);
      expect(resolved?.messageId).not.toBeNull();
    });
  },
);
