// Real PostgreSQL 18 + REAL pg-boss 12.38.2 + REAL HMAC-SHA512 WAHA webhook
// integration test suite for MSG-05 (#114):
// - Authenticated raw-body webhook ingress (401/413/200)
// - Persist-before-process & strict deduplication by (connectionId, providerMessageId)
// - 5s quiet-window grouping (`conversation.group.v1` -> `conversation.batch-ready.v1`)
//   preserving per-conversation message ordering across bursts
// - Paused connection persists history without AI runs; retired ignores late events
// - Two-phase outbound dispatch, self-echo correlation (`api_echo`), monotonic delivery
//   updates (late out-of-order DEVICE never downgrades READ)
// - Uncertain (`unknown`) send + crash-in-SUBMITTING recovery via `recoverStatus`
//   with ZERO blind resends!

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  channelConnections,
  channelExternalIdentities,
  conversationBatches,
  connectionPacing,
  connectionReplyActivity,
  conversations,
  createDatabase,
  customers,
  type DatabaseConnection,
  messages,
  outboundDispatches,
  tenants,
} from '@agendoxa/database';
import { Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, asc, eq } from 'drizzle-orm';
import pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  computeWahaWebhookHmacSha512,
  WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER,
  WAHA_WEBHOOK_HMAC_HEADER,
} from '../src/modules/messaging/adapters/in/webhook/waha-webhook-verifier.js';
import {
  AesGcmCredentialCipher,
  CREDENTIAL_CIPHER,
} from '../src/modules/messaging/adapters/out/security/credential-cipher.js';
import { DrizzleWebhookSecretResolver } from '../src/modules/messaging/adapters/out/persistence/drizzle-webhook-secret-resolver.js';
import { validateWahaAdapterConfig } from '../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WahaHttpClient } from '../src/modules/messaging/adapters/out/waha/waha-http.client.js';
import { WahaMessagingTransportAdapter } from '../src/modules/messaging/adapters/out/waha/waha-messaging-transport.adapter.js';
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
import { MessagingWorkerService } from '../src/modules/messaging/application/use-cases/messaging-worker.service.js';
import { OutboundDispatchService } from '../src/modules/messaging/application/use-cases/outbound-dispatch.service.js';
import { ConversationOrchestrationService } from '../src/workflows/messaging/conversation-orchestration.service.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import {
  JOB_OBSERVABILITY_PORT,
  SCHEDULER_PORT,
  type ScheduledAction,
} from '../src/platform/jobs/index.js';
import { PG_BOSS_WORKER } from '../src/platform/jobs/jobs.module.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import {
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
} from '../src/platform/jobs/pg-boss-config.js';
import { PgBossSchedulerAdapter } from '../src/platform/jobs/pg-boss-scheduler.adapter.js';
import { PgBossWorkerService } from '../src/platform/jobs/pg-boss-worker.service.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_msg05_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

async function waitFor(
  check: () => Promise<boolean> | boolean,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(`Condition did not become true within ${timeoutMs}ms`);
}

describe('MSG-05 durable intake, 5s grouping, pg-boss worker & outbound correlation (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  let dbConn: DatabaseConnection;
  let app: INestApplication;
  let created = false;
  let boss: ReturnType<typeof createRuntimePgBoss>;

  const tenantA = randomUUID();
  const connActiveId = randomUUID();
  const connPausedId = randomUUID();
  const connRetiredId = randomUUID();
  const webhookSecretA = 'real-hmac-secret-tenant-a-conn-active-32bytes';
  const webhookSecretPaused = 'real-hmac-secret-tenant-a-conn-paused-32bytes';
  const webhookSecretRetired = 'real-hmac-secret-tenant-a-conn-retired-32bytes';
  const cipher = new AesGcmCredentialCipher(
    '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
  );

  const receivedBatchReadyActions: ScheduledAction[] = [];
  const recordedSends: SendTextCommand[] = [];
  const scriptedSendOutcomes: SendOutcome[] = [];
  const scriptedRecoveries = new Map<string, RecoverStatusResult>();

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;

    const migrateResult = spawnSync(
      'pnpm',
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

    // Seed Tenant A with aiEnabled = true.
    await dbConn.db.insert(tenants).values({
      id: tenantA,
      name: 'Negocio Durable',
      slug: 'negocio-durable',
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      aiEnabled: true,
    });

    const jobsConfig = readPgBossRuntimeConfig({
      JOBS_ENABLED: 'true',
      PGBOSS_SCHEMA: 'pgboss',
      PGBOSS_POLLING_INTERVAL_SECONDS: '0.5',
      PGBOSS_LOCAL_CONCURRENCY: '2',
    });
    boss = createRuntimePgBoss(isolatedUrl.toString(), jobsConfig);
    const schedulerAdapter = new PgBossSchedulerAdapter(
      boss,
      jobsConfig.schema,
    );
    const workerService = new PgBossWorkerService(boss, jobsConfig, {
      reconciliationIntervalMs: 0,
    });

    // Register a test observer for `conversation.batch-ready.v1` before bootstrap.
    workerService.registerHandler('conversation.batch-ready.v1', (action) => {
      receivedBatchReadyActions.push(action);
      return Promise.resolve();
    });

    // Real WAHA HMAC verifier + real normalizer, with scripted outbound send/recovery
    // so zero external WhatsApp requests are ever sent.
    const wahaConfig = validateWahaAdapterConfig({
      baseUrl: 'http://127.0.0.1:3999',
      apiKey: 'local-test-api-key',
      enableMessageStorage: true,
    });
    const secretResolver = new DrizzleWebhookSecretResolver(dbConn.db, cipher);
    const realWahaTransport = new WahaMessagingTransportAdapter({
      config: wahaConfig,
      httpClient: new WahaHttpClient({ config: wahaConfig }),
      secretResolver,
    });

    const hybridTransport: MessagingTransportPort = {
      capabilities: realWahaTransport.capabilities,
      verifyWebhookIngress: (i) => realWahaTransport.verifyWebhookIngress(i),
      normalizeEvent: (i) => realWahaTransport.normalizeEvent(i),
      readMessageMedia: (c) => realWahaTransport.readMessageMedia(c),
      sendText: (cmd: SendTextCommand) => {
        recordedSends.push(cmd);
        const next = scriptedSendOutcomes.shift();
        if (next) return Promise.resolve(next);
        return Promise.resolve({
          kind: 'accepted',
          providerMessageId: `true_${cmd.recipientExternalId}_${cmd.attemptId.slice(0, 8)}`,
          correlationRef: cmd.correlationRef,
          acceptedAt: new Date().toISOString(),
        });
      },
      recoverStatus: (cmd: RecoverStatusCommand) => {
        const key = cmd.providerMessageId ?? cmd.correlationRef;
        return Promise.resolve(
          scriptedRecoveries.get(key) ?? {
            kind: 'unresolved',
            reason: 'pending',
          },
        );
      },
    };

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
      .useValue(hybridTransport)
      .overrideProvider(ConversationOrchestrationService)
      .useValue({ onModuleInit() {} })
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    configureHttp(app);
    await app.init();

    // Seed 3 connections (ACTIVE+CONNECTED, PAUSED, RETIRED) with encrypted HMAC secrets.
    const txRunner = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    const connRepo = app.get<ChannelConnectionRepository>(
      CHANNEL_CONNECTION_REPOSITORY,
    );
    const now = new Date();
    await txRunner.runInTenant(tenantA, async (scope) => {
      await connRepo.create(scope, {
        id: connActiveId,
        tenantId: tenantA,
        label: 'Activa',
        provider: 'WAHA',
        providerInstanceKey: 'inst-active-1',
        phoneNumber: '+5491110000001',
        scope: { kind: 'GENERAL' },
        isPublic: true,
        aiEnabled: true,
        handoffPresetMinutes: 30,
        webhookCredentialRef: 'ref-active',
        activeSecretEncrypted: cipher.encrypt(webhookSecretA),
        now,
      });
      await connRepo.updateConnectionStatus(scope, tenantA, connActiveId, {
        status: 'CONNECTED',
        error: null,
        lastConnectedAt: now,
        now,
      });

      await connRepo.create(scope, {
        id: connPausedId,
        tenantId: tenantA,
        label: 'Pausada',
        provider: 'WAHA',
        providerInstanceKey: 'inst-paused-1',
        phoneNumber: '+5491110000002',
        scope: { kind: 'GENERAL' },
        isPublic: true,
        aiEnabled: true,
        handoffPresetMinutes: 30,
        webhookCredentialRef: 'ref-paused',
        activeSecretEncrypted: cipher.encrypt(webhookSecretPaused),
        now,
      });
      await connRepo.updateLifecycle(scope, tenantA, connPausedId, {
        lifecycle: 'PAUSED',
        pausedAt: now,
        retiredAt: null,
        now,
      });

      await connRepo.create(scope, {
        id: connRetiredId,
        tenantId: tenantA,
        label: 'Retirada',
        provider: 'WAHA',
        providerInstanceKey: 'inst-retired-1',
        phoneNumber: '+5491110000003',
        scope: { kind: 'GENERAL' },
        isPublic: true,
        aiEnabled: true,
        handoffPresetMinutes: 30,
        webhookCredentialRef: 'ref-retired',
        activeSecretEncrypted: cipher.encrypt(webhookSecretRetired),
        now,
      });
      await connRepo.updateLifecycle(scope, tenantA, connRetiredId, {
        lifecycle: 'RETIRED',
        pausedAt: null,
        retiredAt: now,
        now,
      });
    });
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await dbConn?.pool.end();
    if (created) {
      await adminPool.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [databaseName],
      );
      await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    }
    await adminPool.end();
  });

  function postSignedWebhook(
    connectionId: string,
    secret: string,
    payload: Record<string, unknown>,
  ) {
    const rawText = JSON.stringify(payload);
    const raw = Buffer.from(rawText, 'utf8');
    const sig = computeWahaWebhookHmacSha512(
      new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      secret,
    );
    return request(app.getHttpServer() as App)
      .post(`/api/v1/webhooks/waha/${connectionId}`)
      .set('Content-Type', 'application/json')
      .set(WAHA_WEBHOOK_HMAC_HEADER, sig)
      .set(WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER, 'sha512')
      .send(rawText);
  }

  function senderMessage(session: string, sender: string, delivery: string) {
    return {
      event: 'message.any',
      engine: 'GOWS',
      session,
      payload: {
        id: `false_${sender}_${delivery}`,
        timestamp: Math.floor(Date.now() / 1000),
        from: sender,
        to: null,
        fromMe: false,
        source: 'app',
        body: 'Hola',
        pushName: 'Nombre Compartido',
        hasMedia: false,
      },
    };
  }

  it.each([
    {
      scenario: 'a phone belonging to another customer',
      digits: '5491155507901',
      linkedPhone: null,
      otherHasPhone: true,
      divergentLinks: false,
    },
    {
      scenario: 'an unassigned phone different from the CRM contact',
      digits: '5491155507905',
      linkedPhone: '+5491155507906',
      otherHasPhone: false,
      divergentLinks: false,
    },
    {
      scenario: 'a divergent legacy identity link',
      digits: '5491155507907',
      linkedPhone: null,
      otherHasPhone: true,
      divergentLinks: true,
    },
  ])(
    'preserves the conversation link when evidence presents $scenario',
    async ({ digits, linkedPhone, otherHasPhone, divergentLinks }) => {
      const phone = `+${digits}`;
      const sender = `${digits}@c.us`;
      const linkedCustomer = randomUUID();
      const otherCustomer = randomUUID();
      const identityId = randomUUID();
      const conversationId = randomUUID();
      await dbConn.db.insert(customers).values([
        {
          id: linkedCustomer,
          tenantId: tenantA,
          fullName: 'Nombre Compartido',
          phone: linkedPhone,
        },
        {
          id: otherCustomer,
          tenantId: tenantA,
          phone: otherHasPhone ? phone : null,
        },
      ]);
      await dbConn.db.insert(channelExternalIdentities).values({
        id: identityId,
        tenantId: tenantA,
        connectionId: connPausedId,
        externalSenderId: sender,
        customerId: divergentLinks ? otherCustomer : linkedCustomer,
      });
      await dbConn.db.insert(conversations).values({
        id: conversationId,
        tenantId: tenantA,
        connectionId: connPausedId,
        externalIdentityId: identityId,
        externalSenderId: sender,
        customerId: linkedCustomer,
      });

      const warn = vi.spyOn(Logger.prototype, 'warn');
      try {
        const payload = senderMessage('inst-paused-1', sender, 'CONFLICT');
        const first = await postSignedWebhook(
          connPausedId,
          webhookSecretPaused,
          payload,
        ).expect(200);
        expect(first.body.outcome.kind).toBe('stored');
        const replay = await postSignedWebhook(
          connPausedId,
          webhookSecretPaused,
          payload,
        ).expect(200);
        expect(replay.body.outcome).toEqual({
          kind: 'duplicate',
          messageId: first.body.outcome.messageId,
        });

        const [identity] = await dbConn.db
          .select()
          .from(channelExternalIdentities)
          .where(eq(channelExternalIdentities.id, identityId));
        const [conversation] = await dbConn.db
          .select()
          .from(conversations)
          .where(eq(conversations.id, conversationId));
        const [customer] = await dbConn.db
          .select()
          .from(customers)
          .where(eq(customers.id, linkedCustomer));
        expect(identity).toMatchObject({
          customerId: linkedCustomer,
          verifiedPhoneE164: null,
        });
        expect(conversation?.customerId).toBe(linkedCustomer);
        expect(customer?.phone).toBe(linkedPhone);
        const phoneMatches = await dbConn.db
          .select({ id: customers.id })
          .from(customers)
          .where(eq(customers.phone, phone));
        expect(phoneMatches).toEqual(
          otherHasPhone ? [{ id: otherCustomer }] : [],
        );
        expect(
          await dbConn.db
            .select()
            .from(messages)
            .where(eq(messages.conversationId, conversationId)),
        ).toHaveLength(1);
        expect(
          warn.mock.calls.filter(
            ([entry]: unknown[]) =>
              typeof entry === 'object' &&
              entry !== null &&
              'event' in entry &&
              entry.event === 'customer_identity_evidence_conflict',
          ),
        ).toEqual([[{ event: 'customer_identity_evidence_conflict' }]]);
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('rejects unsigned/tampered webhooks (401), deduplicates replays, and groups a burst after 5s via real pg-boss', async () => {
    const server = app.getHttpServer() as App;

    // 1. Unsigned -> 401; tampered HMAC -> 401; unknown connection -> 401.
    await request(server)
      .post(`/api/v1/webhooks/waha/${connActiveId}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ event: 'message.any', session: 'inst-active-1' }))
      .expect(401);

    await postSignedWebhook(connActiveId, 'wrong-secret', {
      event: 'message.any',
      session: 'inst-active-1',
    }).expect(401);

    await postSignedWebhook(randomUUID(), webhookSecretA, {
      event: 'message.any',
      session: 'inst-active-1',
    }).expect(401);

    // 2. Burst of 2 customer messages (using real WAHA/GOWS `fromMe: false, source: "app"` shape)
    //    plus a duplicate delivery of msg 1.
    const senderLid = '777788889999000@lid';
    const ts1 = Math.floor(Date.now() / 1000);
    const msg1Payload = {
      event: 'message.any',
      engine: 'GOWS',
      session: 'inst-active-1',
      payload: {
        id: `false_${senderLid}_BURST1`,
        timestamp: ts1,
        from: senderLid,
        to: null,
        fromMe: false,
        source: 'app',
        body: 'Hola!',
        hasMedia: false,
      },
    };
    const msg2Payload = {
      event: 'message.any',
      engine: 'GOWS',
      session: 'inst-active-1',
      payload: {
        id: `false_${senderLid}_BURST2`,
        timestamp: ts1 + 1,
        from: senderLid,
        to: null,
        fromMe: false,
        source: 'app',
        body: 'Quiero turno para corte mañana.',
        hasMedia: false,
      },
    };

    const r1 = await postSignedWebhook(
      connActiveId,
      webhookSecretA,
      msg1Payload,
    ).expect(200);
    expect(r1.body.outcome.kind).toBe('stored');

    // Duplicate of msg1 must be deduplicated cleanly.
    const r1Dup = await postSignedWebhook(
      connActiveId,
      webhookSecretA,
      msg1Payload,
    ).expect(200);
    expect(r1Dup.body.outcome).toEqual({
      kind: 'duplicate',
      messageId: r1.body.outcome.messageId,
    });

    const r2 = await postSignedWebhook(
      connActiveId,
      webhookSecretA,
      msg2Payload,
    ).expect(200);
    expect(r2.body.outcome.kind).toBe('stored');

    // Wait for real pg-boss 5-second quiet window (`conversation.group.v1` -> `conversation.batch-ready.v1`).
    await waitFor(() => receivedBatchReadyActions.length >= 1, 15_000);

    const batches = await dbConn.db
      .select()
      .from(conversationBatches)
      .where(eq(conversationBatches.tenantId, tenantA));
    expect(batches).toHaveLength(1);
    expect(batches[0]?.messageIds).toEqual([
      r1.body.outcome.messageId,
      r2.body.outcome.messageId,
    ]);
  }, 25_000);

  it('persists paused-connection messages without AI batches and ignores retired-connection late events', async () => {
    const pausedRes = await postSignedWebhook(
      connPausedId,
      webhookSecretPaused,
      {
        event: 'message.any',
        session: 'inst-paused-1',
        payload: {
          id: 'false_111122223333@lid_PAUSED1',
          timestamp: Math.floor(Date.now() / 1000),
          from: '111122223333@lid',
          fromMe: false,
          source: 'app',
          body: 'Mensaje mientras esta pausada',
        },
      },
    ).expect(200);
    expect(pausedRes.body.outcome.kind).toBe('stored');

    const storedPaused = await dbConn.db
      .select()
      .from(messages)
      .where(eq(messages.id, pausedRes.body.outcome.messageId));
    expect(storedPaused[0]?.eligibleForAi).toBe(false);

    // Retired connection returns 200 ignored: retired_connection and writes ZERO rows.
    const retiredRes = await postSignedWebhook(
      connRetiredId,
      webhookSecretRetired,
      {
        event: 'message.any',
        session: 'inst-retired-1',
        payload: {
          id: 'false_444455556666@lid_LATE1',
          timestamp: Math.floor(Date.now() / 1000),
          from: '444455556666@lid',
          fromMe: false,
          source: 'app',
          body: 'Evento tardio de conexion retirada',
        },
      },
    ).expect(200);
    expect(retiredRes.body.outcome).toEqual({
      kind: 'ignored',
      reason: 'retired_connection',
    });

    const retiredConvs = await dbConn.db
      .select()
      .from(conversations)
      .where(eq(conversations.connectionId, connRetiredId));
    expect(retiredConvs).toHaveLength(0);
  });

  it('counts a replayed native phone reply once for spacing', async () => {
    const before = await dbConn.db
      .select()
      .from(connectionReplyActivity)
      .where(eq(connectionReplyActivity.kind, 'NATIVE'));
    const reply = {
      event: 'message.any',
      engine: 'GOWS',
      session: 'inst-active-1',
      payload: {
        id: 'true_333344445555@lid_NATIVEPACE1',
        timestamp: Math.floor(Date.now() / 1000),
        from: '333344445555@lid',
        to: null,
        fromMe: true,
        source: 'app',
        body: 'Respondido desde el teléfono',
      },
    };
    await postSignedWebhook(connActiveId, webhookSecretA, reply).expect(200);
    await postSignedWebhook(connActiveId, webhookSecretA, reply).expect(200);

    const after = await dbConn.db
      .select()
      .from(connectionReplyActivity)
      .where(eq(connectionReplyActivity.kind, 'NATIVE'));
    expect(after).toHaveLength(before.length + 1);
    // Later cases send at once.
    await dbConn.db.update(connectionPacing).set({ nextSendAt: null });
  });

  it('correlates outbound api_echo, applies monotonic acks (ignores late DEVICE after READ), and recovers unknown sends without resending', async () => {
    const convRows = await dbConn.db
      .select()
      .from(conversations)
      .where(eq(conversations.connectionId, connActiveId))
      .orderBy(asc(conversations.createdAt));
    const conv = convRows[0]!;
    const batchRows = await dbConn.db
      .select()
      .from(conversationBatches)
      .where(eq(conversationBatches.conversationId, conv.id));
    const batch = batchRows[0]!;

    const outbound = app.get(OutboundDispatchService);
    const worker = app.get(MessagingWorkerService);
    // Generated long enough ago to need no typing time.
    const paced = {
      purpose: 'RESULT' as const,
      generationStartedAt: new Date(Date.now() - 60_000),
    };

    // 1. Accepted AI reply -> correlated with `api_echo` and monotonic `message.ack`s.
    const acceptedProviderId = `true_${conv.externalSenderId}_OUTACCEPTED01`;
    scriptedSendOutcomes.push({
      kind: 'accepted',
      providerMessageId: acceptedProviderId,
      correlationRef: 'ignored-override',
      acceptedAt: new Date().toISOString(),
    });
    const d1 = await outbound.enqueueAiReply({
      tenantId: tenantA,
      connectionId: connActiveId,
      conversationId: conv.id,
      batchId: batch.id,
      recipientExternalId: conv.externalSenderId,
      text: 'Te reservamos mañana a las 10:00.',
      authorizationRevision: `rev-${conv.controlRevision}`,
      paced,
    });

    await waitFor(async () => {
      const rows = await dbConn.db
        .select()
        .from(outboundDispatches)
        .where(eq(outboundDispatches.id, d1.id));
      return rows[0]?.dispatchStatus === 'ACCEPTED';
    });

    // Self-echo (`api_echo`) arrives via WAHA webhook (with real GOWS `to: null` shape):
    // must match our dispatch as duplicate and NEVER trigger human takeover!
    const echoRes = await postSignedWebhook(connActiveId, webhookSecretA, {
      event: 'message.any',
      engine: 'GOWS',
      session: 'inst-active-1',
      me: { id: '5491110000001@c.us', lid: '999900001111@lid' },
      payload: {
        id: acceptedProviderId,
        timestamp: Math.floor(Date.now() / 1000),
        from: conv.externalSenderId,
        to: null,
        fromMe: true,
        source: 'api',
        body: 'Te reservamos mañana a las 10:00.',
      },
    }).expect(200);
    expect(echoRes.body.outcome.kind).toBe('duplicate');

    const convAfterEcho = await dbConn.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    expect(convAfterEcho[0]?.controlMode).toBe('AI');

    // Delivery acks: READ (3), then late out-of-order DEVICE (2) -> MUST stay READ!
    await postSignedWebhook(connActiveId, webhookSecretA, {
      event: 'message.ack',
      session: 'inst-active-1',
      payload: { id: acceptedProviderId, ack: 3, ackName: 'READ' },
    }).expect(200);
    await postSignedWebhook(connActiveId, webhookSecretA, {
      event: 'message.ack',
      session: 'inst-active-1',
      payload: { id: acceptedProviderId, ack: 2, ackName: 'DEVICE' },
    }).expect(200);

    const d1AfterAcks = await dbConn.db
      .select()
      .from(outboundDispatches)
      .where(eq(outboundDispatches.id, d1.id));
    expect(d1AfterAcks[0]?.dispatchStatus).toBe('READ');

    // 2. Uncertain (`unknown`) send -> recovered via `recoverStatus` with ZERO blind resends!
    const sendsBefore = recordedSends.length;
    scriptedSendOutcomes.push({
      kind: 'unknown',
      correlationRef: 'pending-corr',
      failure: { code: 'timeout' },
    });
    // Spacing between automatic sends is covered by the pacing suite.
    await dbConn.db.update(connectionPacing).set({ nextSendAt: null });
    const d2 = await outbound.enqueueAiReply({
      tenantId: tenantA,
      connectionId: connActiveId,
      conversationId: conv.id,
      batchId: batch.id,
      recipientExternalId: conv.externalSenderId,
      text: 'Segundo mensaje con timeout incierto.',
      authorizationRevision: `rev-${conv.controlRevision}`,
      paced,
    });

    await waitFor(async () => {
      const rows = await dbConn.db
        .select()
        .from(outboundDispatches)
        .where(eq(outboundDispatches.id, d2.id));
      return rows[0]?.dispatchStatus === 'UNKNOWN';
    });

    // Exactly ONE submission attempted (zero blind retries on timeout).
    expect(recordedSends.length).toBe(sendsBefore + 1);

    // Script provider recovery -> `DELIVERED`, invoke recovery, verify zero resends!
    scriptedRecoveries.set(d2.correlationRef, {
      kind: 'known',
      state: 'DELIVERED',
      observedAt: new Date().toISOString(),
    });
    await outbound.recoverUnknownDispatch(tenantA, d2.id);

    const d2Recovered = await dbConn.db
      .select()
      .from(outboundDispatches)
      .where(eq(outboundDispatches.id, d2.id));
    expect(d2Recovered[0]?.dispatchStatus).toBe('DELIVERED');
    expect(recordedSends.length).toBe(sendsBefore + 1);

    // 3. Crash-in-SUBMITTING recovery via `MessagingWorkerService.reconcileDue()` without resending.
    const stuckId = randomUUID();
    const stuckAttempt = randomUUID();
    const stuckCorr = randomUUID();
    const staleDate = new Date(Date.now() - 120_000);
    await dbConn.db.insert(outboundDispatches).values({
      id: stuckId,
      tenantId: tenantA,
      connectionId: connActiveId,
      conversationId: conv.id,
      batchId: batch.id,
      sourceKind: 'AI_REPLY',
      recipientExternalId: conv.externalSenderId,
      body: 'Crash en mitad del envio',
      attemptId: stuckAttempt,
      correlationRef: stuckCorr,
      authorizationRevision: `rev-${conv.controlRevision}`,
      dispatchStatus: 'SUBMITTING',
      submittedAt: staleDate,
      createdAt: staleDate,
      updatedAt: staleDate,
    });

    await worker.reconcileDue();
    const stuckAfter = await dbConn.db
      .select()
      .from(outboundDispatches)
      .where(eq(outboundDispatches.id, stuckId));
    expect(stuckAfter[0]?.dispatchStatus).toBe('UNKNOWN');
    expect(stuckAfter[0]?.needsAttention).toBe(true);
    // Reconciler NEVER resends stuck SUBMITTING dispatches!
    expect(recordedSends.length).toBe(sendsBefore + 1);

    // Verify connection status webhook updates channel_connections.connection_status.
    await postSignedWebhook(connActiveId, webhookSecretA, {
      event: 'session.status',
      session: 'inst-active-1',
      payload: { status: 'STOPPED' },
    }).expect(200);
    const connAfterDisconnect = await dbConn.db
      .select()
      .from(channelConnections)
      .where(eq(channelConnections.id, connActiveId));
    expect(connAfterDisconnect[0]?.connectionStatus).toBe('DISCONNECTED');
  }, 25_000);

  it('keeps phone-less continuity and isolates distinct senders with the same display name', async () => {
    const sender = '222277779999000@lid';
    const otherSender = '222277779999001@lid';
    const crmCustomerId = randomUUID();
    await dbConn.db.insert(customers).values({
      id: crmCustomerId,
      tenantId: tenantA,
      fullName: 'Nombre Compartido',
    });

    const firstPayload = senderMessage('inst-paused-1', sender, 'FIRST');
    const first = await postSignedWebhook(
      connPausedId,
      webhookSecretPaused,
      firstPayload,
    ).expect(200);
    const replay = await postSignedWebhook(
      connPausedId,
      webhookSecretPaused,
      firstPayload,
    ).expect(200);
    expect(replay.body.outcome).toEqual({
      kind: 'duplicate',
      messageId: first.body.outcome.messageId,
    });
    for (const from of [sender, otherSender]) {
      const reply = await postSignedWebhook(
        connPausedId,
        webhookSecretPaused,
        senderMessage('inst-paused-1', from, 'NEXT'),
      ).expect(200);
      expect(reply.body.outcome.kind).toBe('stored');
    }

    const firstThread = await readSenderLinks(connPausedId, sender);
    const otherThread = await readSenderLinks(connPausedId, otherSender);
    expect(firstThread.identity.customerId).toBe(
      firstThread.conversation.customerId,
    );
    expect(otherThread.identity.customerId).toBe(
      otherThread.conversation.customerId,
    );
    expect(
      new Set([firstThread.customer.id, otherThread.customer.id, crmCustomerId])
        .size,
    ).toBe(3);
    expect(firstThread.customer).toMatchObject({ phone: null, fullName: null });
    expect(otherThread.customer).toMatchObject({ phone: null, fullName: null });
    expect(
      await dbConn.db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, firstThread.conversation.id)),
    ).toHaveLength(2);
  });

  function namedMessage(sender: string, delivery: string, displayName: string) {
    const base = senderMessage('inst-paused-1', sender, delivery);
    return {
      ...base,
      payload: {
        ...base.payload,
        _data: { Info: { PushName: displayName } },
      },
    };
  }

  it('stores the WhatsApp push name as an apodo, never as the CRM name, and never over a saved name', async () => {
    const sender = '5491155509901@c.us';
    await postSignedWebhook(
      connPausedId,
      webhookSecretPaused,
      namedMessage(sender, 'NAME-1', 'Ana  Apodo'),
    ).expect(200);
    const first = await readSenderLinks(connPausedId, sender);
    expect(first.identity).toMatchObject({
      displayName: 'Ana Apodo',
      displayNameSource: 'PUSH_NAME',
    });
    expect(first.customer.fullName).toBeNull();

    await postSignedWebhook(
      connPausedId,
      webhookSecretPaused,
      namedMessage(sender, 'NAME-2', 'Ana Nueva'),
    ).expect(200);
    expect(
      (await readSenderLinks(connPausedId, sender)).identity.displayName,
    ).toBe('Ana Nueva');

    await dbConn.db
      .update(channelExternalIdentities)
      .set({ displayName: 'Ana Agendada', displayNameSource: 'ADDRESS_BOOK' })
      .where(eq(channelExternalIdentities.id, first.identity.id));
    await postSignedWebhook(
      connPausedId,
      webhookSecretPaused,
      namedMessage(sender, 'NAME-3', 'Otro Apodo'),
    ).expect(200);
    expect(
      (await readSenderLinks(connPausedId, sender)).identity,
    ).toMatchObject({
      displayName: 'Ana Agendada',
      displayNameSource: 'ADDRESS_BOOK',
    });
  });

  it('keeps the saved-name lookup clock apart from push-name writes', async () => {
    const sender = '5491155509903@c.us';
    const repo = app.get<ChannelConnectionRepository>(
      CHANNEL_CONNECTION_REPOSITORY,
    );
    const transactions = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    await dbConn.db
      .update(channelConnections)
      .set({ connectionStatus: 'CONNECTED' })
      .where(eq(channelConnections.id, connActiveId));
    const staleBefore = () => new Date(Date.now() - 12 * 60 * 60 * 1000);
    const dueIds = async () =>
      (await repo.listIdentitiesDueForNameRefresh(staleBefore(), 1000)).map(
        (c) => c.identityId,
      );

    await postSignedWebhook(connActiveId, webhookSecretA, {
      ...namedMessage(sender, 'CLOCK-1', 'Reloj Uno'),
      session: 'inst-active-1',
    }).expect(200);
    const afterFirst = await readSenderLinks(connActiveId, sender);
    // A fresh push-name write must not hide the sender from the refresh.
    expect(afterFirst.identity.displayNameUpdatedAt).not.toBeNull();
    expect(afterFirst.identity.savedNameCheckedAt).toBeNull();
    expect(await dueIds()).toContain(afterFirst.identity.id);

    await postSignedWebhook(connActiveId, webhookSecretA, {
      ...namedMessage(sender, 'CLOCK-2', 'Reloj Dos'),
      session: 'inst-active-1',
    }).expect(200);
    const afterSecond = await readSenderLinks(connActiveId, sender);
    expect(afterSecond.identity.savedNameCheckedAt).toBeNull();
    expect(await dueIds()).toContain(afterSecond.identity.id);

    const record = (name?: string) =>
      transactions.runInTenant(tenantA, (scope) =>
        repo.recordSavedNameLookup(scope, {
          tenantId: tenantA,
          identityId: afterSecond.identity.id,
          ...(name !== undefined ? { name } : {}),
          now: new Date(),
        }),
      );
    await record('Reloj Agendado');
    const saved = (await readSenderLinks(connActiveId, sender)).identity;
    expect(saved).toMatchObject({
      displayName: 'Reloj Agendado',
      displayNameSource: 'ADDRESS_BOOK',
    });
    expect(saved.savedNameCheckedAt).not.toBeNull();
    expect(await dueIds()).not.toContain(saved.id);

    // Same name again: only the lookup clock moves.
    await record('Reloj Agendado');
    const repeated = (await readSenderLinks(connActiveId, sender)).identity;
    expect(repeated.displayNameUpdatedAt).toEqual(saved.displayNameUpdatedAt);
    expect(repeated.savedNameCheckedAt!.getTime()).toBeGreaterThanOrEqual(
      saved.savedNameCheckedAt!.getTime(),
    );

    // Not saved: the name is kept and the clock still moves.
    await record();
    expect(
      (await readSenderLinks(connActiveId, sender)).identity.displayName,
    ).toBe('Reloj Agendado');
  });

  it('does not store a push name for a customer whose erasure was executed', async () => {
    const sender = '5491155509902@c.us';
    const customerId = randomUUID();
    const identityId = randomUUID();
    await dbConn.db.insert(customers).values({
      id: customerId,
      tenantId: tenantA,
      deletionStatus: 'EXECUTED',
      deletionRequestedAt: new Date('2026-01-01T00:00:00Z'),
      deletionDueAt: new Date('2026-01-31T00:00:00Z'),
      anonymizedAt: new Date('2026-02-01T00:00:00Z'),
    });
    await dbConn.db.insert(channelExternalIdentities).values({
      id: identityId,
      tenantId: tenantA,
      connectionId: connPausedId,
      externalSenderId: sender,
      customerId,
    });
    await dbConn.db.insert(conversations).values({
      id: randomUUID(),
      tenantId: tenantA,
      connectionId: connPausedId,
      externalIdentityId: identityId,
      externalSenderId: sender,
      customerId,
    });
    await postSignedWebhook(
      connPausedId,
      webhookSecretPaused,
      namedMessage(sender, 'NAME-ERASED', 'No Guardar'),
    ).expect(200);
    const [identity] = await dbConn.db
      .select()
      .from(channelExternalIdentities)
      .where(eq(channelExternalIdentities.id, identityId));
    expect(identity?.displayName).toBeNull();
  });

  async function readSenderLinks(connectionId: string, sender: string) {
    const [identity] = await dbConn.db
      .select()
      .from(channelExternalIdentities)
      .where(
        and(
          eq(channelExternalIdentities.connectionId, connectionId),
          eq(channelExternalIdentities.externalSenderId, sender),
        ),
      );
    if (!identity) throw new Error('Expected an external identity');
    const [conversation] = await dbConn.db
      .select()
      .from(conversations)
      .where(eq(conversations.externalIdentityId, identity.id));
    if (!conversation?.customerId)
      throw new Error('Expected a linked conversation');
    const [customer] = await dbConn.db
      .select()
      .from(customers)
      .where(eq(customers.id, conversation.customerId));
    if (!customer) throw new Error('Expected a linked customer');
    return { identity, conversation, customer };
  }

  it('converges on verified E.164 across concurrent connections within one tenant and isolates another tenant', async () => {
    const tenantB = randomUUID();
    await dbConn.db.insert(tenants).values({
      id: tenantB,
      name: 'Segundo negocio',
      slug: 'segundo-negocio',
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
    });

    const connRepo = app.get<ChannelConnectionRepository>(
      CHANNEL_CONNECTION_REPOSITORY,
    );
    const transactions = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    async function seedConnection(
      tenantId: string,
      session: string,
      number: string,
    ) {
      const id = randomUUID();
      await transactions.runInTenant(tenantId, (scope) =>
        connRepo.create(scope, {
          id,
          tenantId,
          label: 'Identidad',
          provider: 'WAHA',
          providerInstanceKey: session,
          phoneNumber: number,
          scope: { kind: 'GENERAL' },
          isPublic: false,
          aiEnabled: false,
          handoffPresetMinutes: 30,
          webhookCredentialRef: `ref-${session}`,
          activeSecretEncrypted: cipher.encrypt(webhookSecretPaused),
          now: new Date(),
        }),
      );
      return id;
    }

    const secondA = await seedConnection(
      tenantA,
      'inst-identity-a2',
      '+5491110000004',
    );
    const firstB = await seedConnection(
      tenantB,
      'inst-identity-b1',
      '+5491110000005',
    );
    const phone = '+5491155507902';
    const phoneSender = '5491155507902@c.us';
    const alternateSender = '5491155507902@s.whatsapp.net';

    const replies = await Promise.all([
      postSignedWebhook(
        connPausedId,
        webhookSecretPaused,
        senderMessage('inst-paused-1', phoneSender, 'SAME'),
      ).expect(200),
      postSignedWebhook(
        secondA,
        webhookSecretPaused,
        senderMessage('inst-identity-a2', alternateSender, 'SAME'),
      ).expect(200),
      postSignedWebhook(
        firstB,
        webhookSecretPaused,
        senderMessage('inst-identity-b1', phoneSender, 'SAME'),
      ).expect(200),
    ]);
    expect(replies.map(({ body }) => body.outcome.kind)).toEqual([
      'stored',
      'stored',
      'stored',
    ]);

    const a1 = await readSenderLinks(connPausedId, phoneSender);
    const a2 = await readSenderLinks(secondA, alternateSender);
    const b1 = await readSenderLinks(firstB, phoneSender);
    expect(a1.customer).toMatchObject({ tenantId: tenantA, phone });
    expect(a2.customer.id).toBe(a1.customer.id);
    expect(b1.customer).toMatchObject({ tenantId: tenantB, phone });
    expect(b1.customer.id).not.toBe(a1.customer.id);
    expect(
      new Set([a1.conversation.id, a2.conversation.id, b1.conversation.id])
        .size,
    ).toBe(3);
    for (const links of [a1, a2, b1]) {
      expect(links.identity).toMatchObject({
        customerId: links.customer.id,
        verifiedPhoneE164: phone,
      });
    }
    expect(
      await dbConn.db
        .select()
        .from(customers)
        .where(eq(customers.phone, phone)),
    ).toHaveLength(2);

    const crmPhone = '+5491155507903';
    const crmSender = '5491155507903@c.us';
    const [crm] = await dbConn.db
      .insert(customers)
      .values({ tenantId: tenantA, phone: crmPhone, fullName: 'Contacto CRM' })
      .returning();
    await postSignedWebhook(
      secondA,
      webhookSecretPaused,
      senderMessage('inst-identity-a2', crmSender, 'CRM'),
    ).expect(200);
    const crmLinks = await readSenderLinks(secondA, crmSender);
    expect(crmLinks.customer).toEqual(crm);
    expect(crmLinks.identity.customerId).toBe(crm?.id);
  });

  it('rolls back the customer and both links together if intake fails and stores them on retry', async () => {
    const phone = '+5491155507904';
    const sender = '5491155507904@c.us';
    const payload = senderMessage('inst-paused-1', sender, 'ROLLBACK');
    const intake = app.get<MessagingIntakeRepository>(
      MESSAGING_INTAKE_REPOSITORY,
    );
    const insert = vi
      .spyOn(intake, 'insertMessage')
      .mockRejectedValueOnce(new Error('Test persistence failure'));
    try {
      await postSignedWebhook(
        connPausedId,
        webhookSecretPaused,
        payload,
      ).expect(503);
      expect(insert).toHaveBeenCalledOnce();
    } finally {
      insert.mockRestore();
    }
    expect(
      await dbConn.db
        .select()
        .from(customers)
        .where(eq(customers.phone, phone)),
    ).toHaveLength(0);
    expect(
      await dbConn.db
        .select()
        .from(channelExternalIdentities)
        .where(eq(channelExternalIdentities.externalSenderId, sender)),
    ).toHaveLength(0);
    expect(
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.externalSenderId, sender)),
    ).toHaveLength(0);

    const retry = await postSignedWebhook(
      connPausedId,
      webhookSecretPaused,
      payload,
    ).expect(200);
    expect(retry.body.outcome.kind).toBe('stored');
    const links = await readSenderLinks(connPausedId, sender);
    expect(links.customer.phone).toBe(phone);
    expect(links.identity.customerId).toBe(links.conversation.customerId);
  });
});
