// Real PostgreSQL 18 + LangGraph + AGT-02 CentralizedCustomerToolExecutor
// integration test suite for MSG-07 (#116, ADR-0003, INV-MSG-04..10, BR-HND-01..07):
// 1. Independent controls: Global AI OFF -> ON never lifts takeover, connection AI OFF,
//    connection PAUSED, or ambiguity suspension.
// 2. Presets (15/30/60m): changing preset never alters active timed deadline; takes
//    effect on NEXT confirmed human reply; duplicate never double-extends; late
//    pre-handback human reply never overwrites manual handback.
// 3. Indefinite CRM takeover: never converted to timed by native human reply; ends
//    ONLY on manual handback; timed expiry preserves ambiguity and never replays
//    messages received during handoff (`eligibleForAi = false`).
// 4. Ambiguity suspension: independent of HUMAN handoff, suppresses automatic AI
//    replies without starting timer; clearing ambiguity never lifts takeover or
//    revives suppressed replies.
// 5. Mid-flight race & permanent suppression + AGT-02 admitted-command recovery:
//    takeover while LangGraph is running permanently suppresses unsubmitted reply
//    (handback never revives it), bars NEW tool mutations (`takeover_active`),
//    while an ALREADY-ADMITTED mutation recovers cleanly under the same `operationId`!
// 6. Resource-restricted connection scope enforced on AGT-02 tools without narrowing CRM RBAC.
// 7. Authorized `escalateToHuman` facade + transactional `AuditEvent` recording (`INV-AUD-01`).

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  connectionPacing,
  conversationBatches,
  conversations,
  createDatabase,
  type DatabaseConnection,
  messages,
  outboundDispatches,
  resources,
  roles,
  tenantMemberships,
  tenants,
  users,
  userSessions,
  auditEvents,
  channelConnections,
} from '@agendoxa/database';
import type {
  ChannelConnection,
  ConversationControlState,
  TenantAiSettings,
  SendManualMessageResponse,
} from '@agendoxa/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import type {
  ConversationBatch,
  ConversationRuntimePort,
  RuntimeOutcome,
} from '../src/modules/agent/conversation-runtime.js';
import {
  CUSTOMER_AUTHORITY_RESOLVER,
  isResourceWithinScope,
  type CustomerAuthorityResolver,
} from '../src/modules/agent/tools/authority.port.js';
import {
  CentralizedCustomerToolExecutor,
  computeOperationFingerprint,
} from '../src/modules/agent/tools/customer-tool-executor.js';
import type { OperationRecoveryPort } from '../src/modules/agent/tools/ports.js';
import {
  computeWahaWebhookHmacSha512,
  WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER,
  WAHA_WEBHOOK_HMAC_HEADER,
} from '../src/modules/messaging/adapters/in/webhook/waha-webhook-verifier.js';
import { DrizzleMessagingAuditWriter } from '../src/modules/messaging/adapters/out/persistence/drizzle-messaging-audit.writer.js';
import { DrizzleWebhookSecretResolver } from '../src/modules/messaging/adapters/out/persistence/drizzle-webhook-secret-resolver.js';
import {
  AesGcmCredentialCipher,
  CREDENTIAL_CIPHER,
} from '../src/modules/messaging/adapters/out/security/credential-cipher.js';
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
  type SendTextCommand,
} from '../src/modules/messaging/application/ports/index.js';
import {
  MESSAGING_AUDIT_WRITER,
  type MessagingAuditEvent,
  type MessagingAuditWriter,
} from '../src/modules/messaging/application/ports/messaging-audit.port.js';
import { HandoffControlsService } from '../src/modules/messaging/application/use-cases/handoff-controls.service.js';
import { MessagingWorkerService } from '../src/modules/messaging/application/use-cases/messaging-worker.service.js';
import { ReplyPacingCoordinator } from '../src/workflows/messaging/reply-pacing.coordinator.js';
import { OutboundDispatchService } from '../src/modules/messaging/application/use-cases/outbound-dispatch.service.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import {
  createScheduledAction,
  JOB_OBSERVABILITY_PORT,
  SCHEDULER_PORT,
} from '../src/platform/jobs/index.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import {
  buildExclusiveQueueOptions,
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
} from '../src/platform/jobs/pg-boss-config.js';
import { PgBossSchedulerAdapter } from '../src/platform/jobs/pg-boss-scheduler.adapter.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
  type TransactionScope,
} from '../src/platform/transactions/transaction-runner.js';
import {
  ConversationOrchestrationService,
  DRAFT_TEXT_RESOLVER,
} from '../src/workflows/messaging/conversation-orchestration.service.js';
import { CONVERSATION_RUNTIME_PORT } from '../src/workflows/messaging/messaging-agent-workflow.module.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_msg07_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

function makeSession() {
  const rawToken = randomBytes(32);
  const token = rawToken.toString('base64url');
  const tokenDigest = createHash('sha256').update(rawToken).digest('hex');
  const csrfToken = randomBytes(32).toString('base64url');
  return { token, tokenDigest, csrfToken };
}

describe('MSG-07 human intervention, independent AI controls, LangGraph orchestration & ADR-0003 races (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  let dbConn: DatabaseConnection;
  let app: INestApplication;
  let boss: ReturnType<typeof createRuntimePgBoss>;
  let created = false;

  const tenantA = randomUUID();
  const resourceA1 = randomUUID();
  const resourceA2 = randomUUID();
  const connId = randomUUID();
  const webhookSecret = 'msg07-real-hmac-secret-32-bytes-minimum';
  const cipher = new AesGcmCredentialCipher(
    '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
  );
  const adminA = makeSession();
  const staffNoAiPerm = makeSession();

  const recordedAuditEvents: MessagingAuditEvent[] = [];
  const recordedSends: SendTextCommand[] = [];
  const scriptedRuntimeHandlers: Array<
    (batch: ConversationBatch) => Promise<RuntimeOutcome>
  > = [];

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

    await dbConn.db.insert(tenants).values({
      id: tenantA,
      name: 'Negocio Handoff',
      slug: 'negocio-handoff',
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      aiEnabled: true,
    });
    await dbConn.db.insert(resources).values([
      {
        id: resourceA1,
        tenantId: tenantA,
        name: 'Barbero 1',
        kind: 'PROFESSIONAL',
      },
      {
        id: resourceA2,
        tenantId: tenantA,
        name: 'Barbero 2',
        kind: 'PROFESSIONAL',
      },
    ]);

    const roleAdmin = randomUUID();
    const roleStaff = randomUUID();
    await dbConn.db.insert(roles).values([
      {
        id: roleAdmin,
        tenantId: tenantA,
        name: 'Admin',
        systemKey: 'ADMIN',
        isProtected: true,
      },
      {
        id: roleStaff,
        tenantId: tenantA,
        name: 'Staff',
        systemKey: 'STAFF',
        isProtected: false,
      },
    ]);

    const userAdmin = randomUUID();
    const userStaff = randomUUID();
    await dbConn.db.insert(users).values([
      { id: userAdmin, email: 'admin-m7@test.local', fullName: 'Admin M7' },
      { id: userStaff, email: 'staff-m7@test.local', fullName: 'Staff M7' },
    ]);
    await dbConn.db.insert(tenantMemberships).values([
      { tenantId: tenantA, userId: userAdmin, roleId: roleAdmin },
      { tenantId: tenantA, userId: userStaff, roleId: roleStaff },
    ]);

    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + 86_400_000);
    await dbConn.db.insert(userSessions).values([
      {
        tokenDigest: adminA.tokenDigest,
        userId: userAdmin,
        csrfToken: adminA.csrfToken,
        issuedAt,
        expiresAt,
      },
      {
        tokenDigest: staffNoAiPerm.tokenDigest,
        userId: userStaff,
        csrfToken: staffNoAiPerm.csrfToken,
        issuedAt,
        expiresAt,
      },
    ]);

    // Spies on the events while persisting them for real, so every audit path
    // of this suite runs against the `audit_events` constraints.
    const auditWriter = new DrizzleMessagingAuditWriter();
    const auditSpy: MessagingAuditWriter = {
      record(scope: TransactionScope, event: MessagingAuditEvent) {
        recordedAuditEvents.push(event);
        return auditWriter.record(scope, event);
      },
    };

    const wahaConfig = validateWahaAdapterConfig({
      baseUrl: 'http://127.0.0.1:3999',
      apiKey: 'local-test-api-key',
      enableMessageStorage: true,
    });
    const secretResolver = new DrizzleWebhookSecretResolver(dbConn.db, cipher);
    const realWaha = new WahaMessagingTransportAdapter({
      config: wahaConfig,
      httpClient: new WahaHttpClient({ config: wahaConfig }),
      secretResolver,
    });
    const hybridTransport: MessagingTransportPort = {
      capabilities: realWaha.capabilities,
      verifyWebhookIngress: (i) => realWaha.verifyWebhookIngress(i),
      normalizeEvent: (i) => realWaha.normalizeEvent(i),
      readMessageMedia: (c) => realWaha.readMessageMedia(c),
      recoverStatus: (c) => realWaha.recoverStatus(c),
      sendText: (cmd: SendTextCommand) => {
        recordedSends.push(cmd);
        return Promise.resolve({
          kind: 'accepted',
          providerMessageId: `true_${cmd.recipientExternalId}_${cmd.attemptId.slice(0, 8)}`,
          correlationRef: cmd.correlationRef,
          acceptedAt: new Date().toISOString(),
        });
      },
    };

    const runtimeProxy: ConversationRuntimePort = {
      async runBatch(batch: ConversationBatch): Promise<RuntimeOutcome> {
        const handler = scriptedRuntimeHandlers.shift();
        if (handler) return handler(batch);
        return {
          kind: 'reply_prepared',
          draftId: randomUUID(),
          sourceMessageIds: [...batch.messageIds],
        };
      },
    };

    const jobsConfig = readPgBossRuntimeConfig({
      JOBS_ENABLED: 'true',
      PGBOSS_SCHEMA: 'pgboss',
    });
    boss = createRuntimePgBoss(isolatedUrl.toString(), jobsConfig);
    await boss.start();
    for (const kind of [
      'conversation.group.v1',
      'conversation.batch-ready.v1',
      'conversation.pacing-wake.v1',
      'conversation.ai-return.v1',
      'conversation.reply-dispatch.v1',
      'conversation.status-recovery.v1',
    ] as const) {
      await boss.createQueue(
        kind,
        buildExclusiveQueueOptions(kind, jobsConfig),
      );
    }
    const schedulerAdapter = new PgBossSchedulerAdapter(
      boss,
      jobsConfig.schema,
    );

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(dbConn)
      .overrideProvider(CREDENTIAL_CIPHER)
      .useValue(cipher)
      .overrideProvider(MESSAGING_AUDIT_WRITER)
      .useValue(auditSpy)
      .overrideProvider(MESSAGING_TRANSPORT_PORT)
      .useValue(hybridTransport)
      .overrideProvider(SCHEDULER_PORT)
      .useValue(schedulerAdapter)
      .overrideProvider(JOB_OBSERVABILITY_PORT)
      .useValue(schedulerAdapter)
      .overrideProvider(CONVERSATION_RUNTIME_PORT)
      .useValue(runtimeProxy)
      .overrideProvider(DRAFT_TEXT_RESOLVER)
      .useValue({
        recoverOutcome: () => Promise.resolve(null),
        resolveReplyText: () =>
          Promise.resolve('Hola, tengo turno disponible mañana.'),
        resolveSummaryText: () => Promise.resolve(null),
      })
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    configureHttp(app);
    await app.init();

    // Seed a RESOURCES-scoped connection restricted strictly to resourceA1 (NOT resourceA2).
    const txRunner = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    const connRepo = app.get<ChannelConnectionRepository>(
      CHANNEL_CONNECTION_REPOSITORY,
    );
    const now = new Date();
    await txRunner.runInTenant(tenantA, async (scope) => {
      await connRepo.create(scope, {
        id: connId,
        tenantId: tenantA,
        label: 'Linea Barbero 1',
        provider: 'WAHA',
        providerInstanceKey: 'inst-msg07-1',
        phoneNumber: '+5491170000001',
        scope: { kind: 'RESOURCES', resourceIds: [resourceA1] },
        isPublic: true,
        aiEnabled: true,
        handoffPresetMinutes: 30,
        webhookCredentialRef: 'ref-m7',
        activeSecretEncrypted: cipher.encrypt(webhookSecret),
        now,
      });
      await connRepo.updateConnectionStatus(scope, tenantA, connId, {
        status: 'CONNECTED',
        error: null,
        lastConnectedAt: now,
        now,
      });
    });
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await boss?.stop({ graceful: false });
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

  const authed = (s: ReturnType<typeof makeSession>, r: request.Test) =>
    r
      .set('Cookie', `agendoxa_session=${s.token}`)
      .set('X-CSRF-Token', s.csrfToken);

  function postWebhook(payload: Record<string, unknown>) {
    const rawText = JSON.stringify(payload);
    const raw = Buffer.from(rawText, 'utf8');
    const sig = computeWahaWebhookHmacSha512(
      new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      webhookSecret,
    );
    return request(app.getHttpServer() as App)
      .post(`/api/v1/webhooks/waha/${connId}`)
      .set('Content-Type', 'application/json')
      .set(WAHA_WEBHOOK_HMAC_HEADER, sig)
      .set(WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER, 'sha512')
      .send(rawText);
  }

  it('enforces independent AI controls, preset non-retroactivity, duplicate/late human event protection, and ambiguity isolation (ADR-0003)', async () => {
    const server = app.getHttpServer() as App;
    const worker = app.get(MessagingWorkerService);

    // 1. Staff without AI_MANAGE permission gets 403 on PUT /settings/ai (`BR-HND-04`).
    await authed(
      staffNoAiPerm,
      request(server)
        .put(`/api/v1/tenants/${tenantA}/settings/ai`)
        .send({ enabled: false }),
    ).expect(403);

    // 2. Customer message opens conversation.
    const senderLid = '900011112222333@lid';
    const baseSec = Math.floor(Date.now() / 1000);
    await postWebhook({
      event: 'message.any',
      session: 'inst-msg07-1',
      payload: {
        id: `false_${senderLid}_M1`,
        timestamp: baseSec,
        from: senderLid,
        fromMe: false,
        source: 'app',
        body: 'Hola, quiero turno',
      },
    }).expect(200);

    const convRows = await dbConn.db
      .select()
      .from(conversations)
      .where(eq(conversations.connectionId, connId));
    const convId = convRows[0]!.id;

    // 3. Confirmed native human reply triggers 30m TIMED handoff (default preset).
    const nativeMsg1 = {
      event: 'message.any',
      session: 'inst-msg07-1',
      me: { id: '5491170000001@c.us', lid: '111100001111@lid' },
      payload: {
        id: `true_${senderLid}_NATIVE1`,
        timestamp: baseSec + 10,
        from: senderLid,
        to: null,
        fromMe: true,
        source: 'app',
        body: 'Hola, te atiendo yo!',
      },
    };
    await postWebhook(nativeMsg1).expect(200);

    const afterNative1 = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(afterNative1.controlMode).toBe('HUMAN');
    expect(afterNative1.handoffKind).toBe('TIMED');
    const firstDeadlineMs = afterNative1.handoffExpiresAt!.getTime();
    expect(firstDeadlineMs).toBe((baseSec + 10) * 1000 + 30 * 60_000);

    // Duplicate of nativeMsg1 MUST NOT extend the deadline!
    await postWebhook(nativeMsg1).expect(200);
    const afterDup = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(afterDup.handoffExpiresAt!.getTime()).toBe(firstDeadlineMs);

    // 4. Changing connection preset to 60 minutes MUST NOT alter the active deadline!
    const presetRes = await authed(
      adminA,
      request(server)
        .patch(
          `/api/v1/tenants/${tenantA}/channel-connections/${connId}/controls`,
        )
        .send({ handoffPresetMinutes: 60 }),
    ).expect(200);
    expect((presetRes.body as ChannelConnection).handoffPresetMinutes).toBe(60);

    const afterPresetChange = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(afterPresetChange.handoffExpiresAt!.getTime()).toBe(firstDeadlineMs);

    // Next NEW confirmed human reply uses the new 60-minute preset!
    await postWebhook({
      event: 'message.any',
      session: 'inst-msg07-1',
      me: { id: '5491170000001@c.us', lid: '111100001111@lid' },
      payload: {
        id: `true_${senderLid}_NATIVE2`,
        timestamp: baseSec + 20,
        from: senderLid,
        to: null,
        fromMe: true,
        source: 'app',
        body: 'Te confirmo en un segundo.',
      },
    }).expect(200);
    const afterNative2 = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(afterNative2.handoffExpiresAt!.getTime()).toBe(
      (baseSec + 20) * 1000 + 60 * 60_000,
    );

    // 4b. Out-of-order OLDER confirmed native human reply MUST NOT shorten active deadline
    // or roll back `lastHumanReplyAt` (ADR-0002 / ADR-0003).
    await postWebhook({
      event: 'message.any',
      session: 'inst-msg07-1',
      me: { id: '5491170000001@c.us', lid: '111100001111@lid' },
      payload: {
        id: `true_${senderLid}_NATIVE_OUT_OF_ORDER`,
        timestamp: baseSec + 10,
        from: senderLid,
        to: null,
        fromMe: true,
        source: 'app',
        body: 'Mensaje nativo retrasado fuera de orden',
      },
    }).expect(200);
    const afterOutOfOrder = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(afterOutOfOrder.handoffExpiresAt!.getTime()).toBe(
      afterNative2.handoffExpiresAt!.getTime(),
    );
    expect(afterOutOfOrder.lastHumanReplyAt!.getTime()).toBe(
      afterNative2.lastHumanReplyAt!.getTime(),
    );

    // 5. Ambiguous outbound event sets `ambiguitySuspended` WITHOUT changing handoff deadline!
    await postWebhook({
      event: 'message.any',
      session: 'inst-msg07-1',
      me: { id: '5491170000001@c.us', lid: '111100001111@lid' },
      payload: {
        id: `true_${senderLid}_AMB1`,
        timestamp: baseSec + 30,
        from: senderLid,
        to: null,
        fromMe: true,
        source: 'unknown_bridge',
        body: 'Mensaje de origen ambiguo',
      },
    }).expect(200);
    const afterAmb = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(afterAmb.ambiguitySuspended).toBe(true);
    expect(afterAmb.handoffExpiresAt!.getTime()).toBe(
      afterNative2.handoffExpiresAt!.getTime(),
    );

    // Clearing ambiguity MUST NOT lift the active HUMAN handoff!
    const clearAmbRes = await authed(
      adminA,
      request(server)
        .post(
          `/api/v1/tenants/${tenantA}/conversations/${convId}/ambiguity/clear`,
        )
        .send({ note: 'Revisado por operador' }),
    ).expect(200);
    const clearedState = clearAmbRes.body as ConversationControlState;
    expect(clearedState.ambiguitySuspended).toBe(false);
    expect(clearedState.controlMode).toBe('HUMAN');
    expect(clearedState.handoffKind).toBe('TIMED');

    // Re-trigger ambiguity, then verify timed expiry returns HUMAN -> AI while PRESERVING ambiguity!
    await postWebhook({
      event: 'message.any',
      session: 'inst-msg07-1',
      me: { id: '5491170000001@c.us', lid: '111100001111@lid' },
      payload: {
        id: `true_${senderLid}_AMB2`,
        timestamp: baseSec + 35,
        from: senderLid,
        to: null,
        fromMe: true,
        source: 'unknown_bridge',
        body: 'Segunda ambiguedad',
      },
    }).expect(200);

    // Customer message received DURING handoff stays context (`eligibleForAi = false`).
    await postWebhook({
      event: 'message.any',
      session: 'inst-msg07-1',
      payload: {
        id: `false_${senderLid}_DURING_HANDOFF`,
        timestamp: baseSec + 40,
        from: senderLid,
        fromMe: false,
        source: 'app',
        body: 'Mensaje durante handoff',
      },
    }).expect(200);
    const duringHandoffMsg = (
      await dbConn.db
        .select()
        .from(messages)
        .where(
          eq(messages.providerMessageId, `false_${senderLid}_DURING_HANDOFF`),
        )
    )[0]!;
    expect(duringHandoffMsg.eligibleForAi).toBe(false);

    // Force deadline into the past and run `handleAiReturn` (`conversation.ai-return.v1`).
    const expiredTs = new Date(Date.now() - 1_000);
    await dbConn.db
      .update(conversations)
      .set({ handoffExpiresAt: expiredTs })
      .where(eq(conversations.id, convId));
    const genForReturn = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!.handoffGeneration;
    await worker.handleAiReturn(
      createScheduledAction({
        tenantId: tenantA,
        kind: 'conversation.ai-return.v1',
        targetId: convId,
        generation: String(genForReturn),
        dueAt: expiredTs.toISOString(),
      }),
    );

    const afterExpiry = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(afterExpiry.controlMode).toBe('AI');
    expect(afterExpiry.handoffKind).toBe('NONE');
    // Ambiguity suspension MUST STILL BE ACTIVE after timed handoff return!
    expect(afterExpiry.ambiguitySuspended).toBe(true);

    // 6. Indefinite CRM takeover is NOT converted to timed by a subsequent native human reply!
    await authed(
      adminA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/conversations/${convId}/takeover`)
        .send({ mode: 'INDEFINITE' }),
    ).expect(200);

    await postWebhook({
      event: 'message.any',
      session: 'inst-msg07-1',
      me: { id: '5491170000001@c.us', lid: '111100001111@lid' },
      payload: {
        id: `true_${senderLid}_NATIVE_DURING_INDEF`,
        timestamp: baseSec + 100,
        from: senderLid,
        to: null,
        fromMe: true,
        source: 'app',
        body: 'Sigo atendiendo manualmente',
      },
    }).expect(200);
    const stillIndef = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(stillIndef.handoffKind).toBe('INDEFINITE');
    expect(stillIndef.handoffExpiresAt).toBeNull();

    // 7. Global AI OFF -> ON does NOT lift INDEFINITE takeover or ambiguity!
    const aiOffRes = await authed(
      adminA,
      request(server)
        .put(`/api/v1/tenants/${tenantA}/settings/ai`)
        .send({ enabled: false }),
    ).expect(200);
    expect((aiOffRes.body as TenantAiSettings).enabled).toBe(false);

    const aiOnRes = await authed(
      adminA,
      request(server)
        .put(`/api/v1/tenants/${tenantA}/settings/ai`)
        .send({ enabled: true }),
    ).expect(200);
    expect((aiOnRes.body as TenantAiSettings).enabled).toBe(true);

    const afterGlobalToggle = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(afterGlobalToggle.controlMode).toBe('HUMAN');
    expect(afterGlobalToggle.handoffKind).toBe('INDEFINITE');
    expect(afterGlobalToggle.ambiguitySuspended).toBe(true);

    // 8. Manual handback ends INDEFINITE takeover and blocks late pre-handback human events!
    await authed(
      adminA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/conversations/${convId}/handback`)
        .send({ clearAmbiguity: true }),
    ).expect(200);

    // Late human event whose timestamp is BEFORE handback MUST NOT re-open takeover!
    await postWebhook({
      event: 'message.any',
      session: 'inst-msg07-1',
      me: { id: '5491170000001@c.us', lid: '111100001111@lid' },
      payload: {
        id: `true_${senderLid}_LATE_BEFORE_HANDBACK`,
        timestamp: baseSec - 60,
        from: senderLid,
        to: null,
        fromMe: true,
        source: 'app',
        body: 'Evento tardio anterior a la devolucion',
      },
    }).expect(200);
    const afterLate = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, convId))
    )[0]!;
    expect(afterLate.controlMode).toBe('AI');
    expect(afterLate.ambiguitySuspended).toBe(false);

    // Verify transactional audit events were recorded for AI toggle, preset, takeover, ambiguity clear, handback.
    const actions = recordedAuditEvents.map((e) => e.action);
    expect(actions).toContain('channel_connection.controls_updated');
    expect(actions).toContain('conversation.ambiguity_cleared');
    expect(actions).toContain('conversation.takeover');
    expect(actions).toContain('tenant.ai_settings_updated');
    expect(actions).toContain('conversation.handback');
    expect(actions).toContain('conversation.native_intervention');

    const stored = await dbConn.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.tenantId, tenantA));
    // Who did it: a phone intervention has no CRM member behind it.
    expect(
      stored.find((e) => e.action === 'conversation.native_intervention'),
    ).toMatchObject({
      actorKind: 'SYSTEM',
      actorMembershipId: null,
      targetType: 'CONVERSATION',
      channel: 'WHATSAPP',
    });
    const takeover = stored.find((e) => e.action === 'conversation.takeover');
    expect(takeover).toMatchObject({ actorKind: 'MEMBER', channel: 'CRM' });
    expect(takeover?.actorMembershipId).not.toBeNull();
    expect(stored.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'tenant.ai_disabled',
        'tenant.ai_enabled',
        'messaging.connection_controls_updated',
      ]),
    );
  });

  it('recovers a manual send admitted before a crash exactly once, and never sends one reported as failed', async () => {
    const server = app.getHttpServer() as App;
    const worker = app.get(MessagingWorkerService);
    const outbound = app.get(OutboundDispatchService);
    const [conv] = await dbConn.db.select().from(conversations).limit(1);
    const post = (key: string, text: string) =>
      authed(
        adminA,
        request(server)
          .post(`/api/v1/tenants/${tenantA}/conversations/${conv!.id}/messages`)
          .set('Idempotency-Key', key)
          .send({ text }),
      );
    const dispatchFor = async (key: string) =>
      (
        await dbConn.db
          .select()
          .from(outboundDispatches)
          .where(eq(outboundDispatches.idempotencyKey, key))
      )[0]!;
    const sends = (text: string) =>
      recordedSends.filter((command) => command.text === text).length;
    const crash = () =>
      vi
        .spyOn(outbound, 'executeDispatch')
        .mockRejectedValueOnce(new Error('process died'));

    // The process dies after committing the message and before submitting it.
    const spy = crash();
    await post('crm-crash-recovery-0001', 'Recuperado').expect(500);
    const pending = await dispatchFor('crm-crash-recovery-0001');
    expect(pending.dispatchStatus).toBe('PENDING_SEND');
    const jobs = await dbConn.pool.query(
      "SELECT 1 FROM pgboss.job WHERE name = 'conversation.reply-dispatch.v1' AND data::text LIKE $1",
      [`%${pending.id}%`],
    );
    expect(jobs.rowCount).toBe(1);

    // The durable job finishes it once; a repeated job or request does not.
    const action = createScheduledAction({
      tenantId: tenantA,
      kind: 'conversation.reply-dispatch.v1',
      targetId: pending.id,
      generation: pending.attemptId,
      dueAt: new Date().toISOString(),
    });
    await worker.handleReplyDispatch(action);
    await worker.handleReplyDispatch(action);
    await post('crm-crash-recovery-0001', 'Recuperado').expect(201);
    expect(sends('Recuperado')).toBe(1);

    // Retrying the same request also recovers it, without the job.
    crash();
    await post('crm-crash-recovery-0002', 'Reintentado').expect(500);
    await post('crm-crash-recovery-0002', 'Reintentado').expect(201);
    await post('crm-crash-recovery-0002', 'Reintentado').expect(201);
    expect(sends('Reintentado')).toBe(1);

    // Two clicks at once are one message and one send.
    const [first, second] = await Promise.all([
      post('crm-double-click-000001', 'Doble'),
      post('crm-double-click-000001', 'Doble'),
    ]);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(sends('Doble')).toBe(1);

    // An uncertain result stays uncertain: retrying never sends it again.
    const send = vi
      .spyOn(
        app.get<MessagingTransportPort>(MESSAGING_TRANSPORT_PORT),
        'sendText',
      )
      .mockImplementationOnce((command) => {
        recordedSends.push(command);
        return Promise.resolve({
          kind: 'unknown',
          correlationRef: command.correlationRef,
          failure: { code: 'timeout' },
        });
      });
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await post('crm-uncertain-000000001', 'Incierto');
      expect(response.status).toBe(201);
      expect((response.body as SendManualMessageResponse).dispatch.status).toBe(
        'UNKNOWN',
      );
    }
    expect(sends('Incierto')).toBe(1);
    send.mockRestore();

    // Blocked at the submission boundary: final, even if the line comes back.
    crash();
    await post('crm-blocked-manual-0001', 'Bloqueado').expect(500);
    const blocked = await dispatchFor('crm-blocked-manual-0001');
    const setLifecycle = (lifecycle: 'ACTIVE' | 'PAUSED') =>
      dbConn.db
        .update(channelConnections)
        .set({
          lifecycle,
          pausedAt: lifecycle === 'PAUSED' ? new Date() : null,
        })
        .where(eq(channelConnections.id, connId));
    await setLifecycle('PAUSED');
    await expect(
      outbound.executeDispatch(tenantA, blocked.id),
    ).rejects.toThrow();
    await setLifecycle('ACTIVE');
    await outbound.executeDispatch(tenantA, blocked.id);
    expect(await dispatchFor('crm-blocked-manual-0001')).toMatchObject({
      dispatchStatus: 'FAILED_DEFINITIVE',
      rejectionCode: 'connection_paused',
    });
    expect(sends('Bloqueado')).toBe(0);
    spy.mockRestore();
  });

  it('permanently suppresses unsubmitted AI replies on mid-flight takeover, recovers already-admitted AGT-02 commands, enforces connection resource scope, and supports escalateToHuman', async () => {
    const server = app.getHttpServer() as App;
    const worker = app.get(MessagingWorkerService);
    const orchestration = app.get(ConversationOrchestrationService);
    const outbound = app.get(OutboundDispatchService);
    const authority = app.get<CustomerAuthorityResolver>(
      CUSTOMER_AUTHORITY_RESOLVER,
    );
    const controls = app.get(HandoffControlsService);

    // Create a fresh customer conversation on the resourceA1-restricted connection.
    const senderLid = '911122223333444@lid';
    const ts = Math.floor(Date.now() / 1000);
    await postWebhook({
      event: 'message.any',
      session: 'inst-msg07-1',
      payload: {
        id: `false_${senderLid}_RACE1`,
        timestamp: ts,
        from: senderLid,
        fromMe: false,
        source: 'app',
        body: 'Reservame con Barbero 1',
      },
    }).expect(200);

    const conv = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.externalSenderId, senderLid))
    )[0]!;

    // Trigger 5s grouping directly to materialize a READY batch.
    await worker.handleConversationGroup(
      createScheduledAction({
        tenantId: tenantA,
        kind: 'conversation.group.v1',
        targetId: conv.id,
        generation: String(conv.inboundGeneration),
        dueAt: new Date().toISOString(),
      }),
    );
    // The conversation waits its turn; wake the number to admit it.
    const [pacing] = await dbConn.db
      .select()
      .from(connectionPacing)
      .where(eq(connectionPacing.connectionId, connId));
    await app.get(ReplyPacingCoordinator).handleWake(
      createScheduledAction({
        tenantId: tenantA,
        kind: 'conversation.pacing-wake.v1',
        targetId: connId,
        generation: String(pacing!.wakeGeneration),
        dueAt: new Date().toISOString(),
      }),
    );

    const batch = (
      await dbConn.db
        .select()
        .from(conversationBatches)
        .where(eq(conversationBatches.conversationId, conv.id))
    )[0]!;
    expect(batch.status).toBe('READY');

    // Prepare AGT-02 CentralizedCustomerToolExecutor backed by our REAL MessagingAuthorityAdapter
    // + a recorded already-admitted booking mutation for recovery testing!
    const admittedOpId = randomUUID();
    const confirmInput = {
      bookingId: randomUUID(),
      confirmationId: randomUUID(),
    };
    const customerCtx = {
      tenantId: tenantA,
      connectionId: connId,
      conversationId: conv.id,
      requesterId: conv.customerId!,
      sourceMessageIds: [...batch.messageIds],
      controlRevision: `rev-${conv.controlRevision}`,
    };
    const admittedFingerprint = computeOperationFingerprint(
      customerCtx,
      'confirmHoldWithoutDeposit',
      confirmInput,
    );
    const recoveryPort: OperationRecoveryPort = {
      lookup: (_ctx, tool, opId) => {
        if (tool === 'confirmHoldWithoutDeposit' && opId === admittedOpId) {
          return Promise.resolve({
            kind: 'recorded',
            inputFingerprint: admittedFingerprint,
            result: {
              kind: 'ok',
              value: {
                bookingId: confirmInput.bookingId,
                status: 'CONFIRMED',
              },
            },
          });
        }
        return Promise.resolve({ kind: 'none' });
      },
      reconcile: () => Promise.resolve({ kind: 'unresolved' }),
    };

    const toolExecutor = new CentralizedCustomerToolExecutor({
      authority,
      ports: {
        availability: {
          findFreeSlots: (ctx, input) => {
            if (
              input.resource.mode === 'SPECIFIC' &&
              !isResourceWithinScope(ctx.scope, input.resource.resourceId)
            ) {
              return Promise.resolve({
                kind: 'refused',
                error: {
                  code: 'forbidden',
                  reason: 'resource_out_of_connection_scope',
                  requestId: ctx.requestId,
                },
              });
            }
            return Promise.resolve({
              kind: 'ok',
              value: {
                items: [
                  {
                    selection: {
                      serviceId: input.serviceId,
                      resource: { mode: 'SPECIFIC', resourceId: resourceA1 },
                      startAt: '2026-12-10T12:00:00.000Z',
                    },
                    endAt: '2026-12-10T12:30:00.000Z',
                    price: '5000.00',
                  },
                ],
              },
            });
          },
        },
        operationRecovery: recoveryPort,
        bookingMutations: {
          confirmHoldWithoutDeposit: () => {
            throw new Error(
              'Should never re-execute mutation during takeover!',
            );
          },
        },
      },
    });

    // A. Before takeover: resourceA2 is OUT OF SCOPE for this restricted connection!
    const outOfScope = await toolExecutor.execute(
      'findFreeSlots',
      {
        serviceId: randomUUID(),
        resource: { mode: 'SPECIFIC', resourceId: resourceA2 },
        from: '2026-12-10',
        to: '2026-12-10',
      },
      {
        customer: customerCtx,
        operationId: randomUUID(),
        requestId: randomUUID(),
      },
    );
    expect(outOfScope.kind).toBe('refused');
    if (outOfScope.kind === 'refused') {
      expect(outOfScope.error.code).toBe('forbidden');
    }

    // B. Mid-flight race: CRM triggers INDEFINITE takeover WHILE LangGraph is executing!
    const sendsBefore = recordedSends.length;
    scriptedRuntimeHandlers.push(async (runningBatch) => {
      // Simulate operator taking over mid-run!
      await authed(
        adminA,
        request(server)
          .post(`/api/v1/tenants/${tenantA}/conversations/${conv.id}/takeover`)
          .send({ mode: 'INDEFINITE' }),
      ).expect(200);

      // 1) A NEW mutation attempted by the live graph during takeover MUST be refused (`takeover_active`).
      const newMutation = await toolExecutor.execute(
        'confirmHoldWithoutDeposit',
        confirmInput,
        {
          customer: runningBatch.context,
          operationId: randomUUID(),
          requestId: randomUUID(),
        },
      );
      expect(newMutation.kind).toBe('refused');
      if (newMutation.kind === 'refused') {
        expect(newMutation.error.reason).toBe('takeover_active');
      }

      // 2) An ALREADY-ADMITTED command (`admittedOpId`) MUST recover its committed result!
      const recovered = await toolExecutor.execute(
        'confirmHoldWithoutDeposit',
        confirmInput,
        {
          customer: runningBatch.context,
          operationId: admittedOpId,
          requestId: randomUUID(),
        },
      );
      expect(recovered.kind).toBe('ok');

      // Runtime still returns reply_prepared; messaging dispatch MUST permanently suppress it!
      return {
        kind: 'reply_prepared',
        draftId: randomUUID(),
        sourceMessageIds: [...runningBatch.messageIds],
      };
    });

    await orchestration.handleBatchReady(
      createScheduledAction({
        tenantId: tenantA,
        kind: 'conversation.batch-ready.v1',
        targetId: batch.id,
        generation: String(batch.inboundGeneration),
        dueAt: new Date().toISOString(),
      }),
    );

    const dispatches = await dbConn.db
      .select()
      .from(outboundDispatches)
      .where(eq(outboundDispatches.batchId, batch.id));
    expect(dispatches).toHaveLength(1);
    const aiDispatch = dispatches[0]!;

    // Execute the queued dispatch -> TX1 MUST permanently SUPPRESS it (zero WAHA sends)!
    const exec1 = await outbound.executeDispatch(tenantA, aiDispatch.id);
    expect(exec1.kind).toBe('suppressed');
    expect(recordedSends.length).toBe(sendsBefore);

    // Manual handback back to AI + re-running dispatch MUST NEVER revive the suppressed reply!
    await authed(
      adminA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/conversations/${conv.id}/handback`)
        .send({ clearAmbiguity: true }),
    ).expect(200);

    const execAfterHandback = await outbound.executeDispatch(
      tenantA,
      aiDispatch.id,
    );
    expect(execAfterHandback.kind).toBe('completed');
    if (execAfterHandback.kind === 'completed') {
      expect(execAfterHandback.dispatch.dispatchStatus).toBe('SUPPRESSED');
    }
    expect(recordedSends.length).toBe(sendsBefore);

    // C. Authorized `escalateToHuman` facade transitions to INDEFINITE handoff with bounded summary.
    const escalated = await controls.escalateToHuman({
      tenantId: tenantA,
      connectionId: connId,
      conversationId: conv.id,
      reason: 'REQUESTED',
      summary: 'Cliente pidió hablar con un humano por un caso especial.',
    });
    expect(escalated.handoffId).toMatch(/^[0-9a-f-]{36}$/i);

    const afterEscalation = (
      await dbConn.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, conv.id))
    )[0]!;
    expect(afterEscalation.controlMode).toBe('HUMAN');
    expect(afterEscalation.handoffKind).toBe('INDEFINITE');
    expect(afterEscalation.escalationReason).toBe('REQUESTED');
    expect(afterEscalation.escalationSummary).toContain('hablar con un humano');
    expect(
      recordedAuditEvents.some(
        (e) => e.action === 'conversation.human_escalated',
      ),
    ).toBe(true);
  });
});
