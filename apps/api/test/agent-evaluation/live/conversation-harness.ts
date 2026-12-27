// Conversational evaluation harness (AGT-04, dataset agt-eval-2).
//
// Real: Messaging webhook ingress (WAHA normalizer and HMAC verifier), intake,
// grouping, orchestration, LangGraph runtime, dialogue model through the
// governed Groq adapter, authority resolver, live read ports, persistence on an
// isolated PostgreSQL database, booking holds, cancellation and rescheduling.
// Double: WhatsApp transport (sends are captured), and the commercial pieces
// still pending in Bookings and Customers (see ConversationalBookingsDouble).
// A pass here never accredits the double-backed integrations.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  agentBudgetAttempts,
  agentBudgetMonths,
  availabilityCalendars,
  availabilityRules,
  bookingOperationResults,
  bookings,
  bookingPolicies,
  channelConnections,
  conversationBatches,
  conversationConfirmations,
  conversations,
  createDatabase,
  customers,
  internalNotices,
  outboundDispatches,
  resources,
  serviceResources,
  services,
  slotClaims,
  tenants,
  type DatabaseConnection,
} from '@agendoxa/database';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq, inArray, sql } from 'drizzle-orm';
import pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../../src/app.module.js';
import { DATABASE_CONNECTION } from '../../../src/database/database.module.js';
import { AgentBudgetService } from '../../../src/modules/agent/budget/agent-budget.service.js';
import { readAgentModelConfig } from '../../../src/modules/agent/models/agent-model-config.js';
import { createModelForRun } from '../../../src/modules/agent/models/agent-model.factory.js';
import type { ModelCallMetric } from '../../../src/modules/agent/models/agent-model.factory.js';
import {
  createGroqProvider,
  type ChatProvider,
} from '../../../src/modules/agent/models/chat-provider.js';
import { ModelTransientFailure } from '../../../src/modules/agent/runtime/model-port.js';
import {
  CentralizedCustomerToolExecutor,
  CUSTOMER_AUTHORITY_RESOLVER,
  type CustomerAuthorityResolver,
  type CustomerToolExecutor,
} from '../../../src/modules/agent/tools/index.js';
import {
  computeWahaWebhookHmacSha512,
  WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER,
  WAHA_WEBHOOK_HMAC_HEADER,
} from '../../../src/modules/messaging/adapters/in/webhook/waha-webhook-verifier.js';
import { DrizzleWebhookSecretResolver } from '../../../src/modules/messaging/adapters/out/persistence/drizzle-webhook-secret-resolver.js';
import {
  AesGcmCredentialCipher,
  CREDENTIAL_CIPHER,
} from '../../../src/modules/messaging/adapters/out/security/credential-cipher.js';
import { validateWahaAdapterConfig } from '../../../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WahaHttpClient } from '../../../src/modules/messaging/adapters/out/waha/waha-http.client.js';
import { WahaMessagingTransportAdapter } from '../../../src/modules/messaging/adapters/out/waha/waha-messaging-transport.adapter.js';
import {
  CHANNEL_CONNECTION_REPOSITORY,
  type ChannelConnectionRepository,
} from '../../../src/modules/messaging/application/ports/channel-connection.repository.js';
import {
  MESSAGING_TRANSPORT_PORT,
  type MessagingTransportPort,
  type SendTextCommand,
} from '../../../src/modules/messaging/application/ports/index.js';
import { HandoffControlsService } from '../../../src/modules/messaging/application/use-cases/handoff-controls.service.js';
import { OutboundDispatchService } from '../../../src/modules/messaging/application/use-cases/outbound-dispatch.service.js';
import { REPLY_PACING_POLICY } from '../../../src/modules/messaging/application/ports/reply-pacing-policy.port.js';
import { MessagingWorkerService } from '../../../src/modules/messaging/application/use-cases/messaging-worker.service.js';
import {
  MESSAGING_INTAKE_REPOSITORY,
  type MessagingIntakeRepository,
} from '../../../src/modules/messaging/index.js';
import { configureHttp } from '../../../src/platform/http/configure-http.js';
import {
  createScheduledAction,
  JOB_OBSERVABILITY_PORT,
  SCHEDULER_PORT,
} from '../../../src/platform/jobs/index.js';
import { migrateJobsSchema } from '../../../src/platform/jobs/pg-boss-bootstrap.js';
import {
  buildExclusiveQueueOptions,
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
} from '../../../src/platform/jobs/pg-boss-config.js';
import { PgBossSchedulerAdapter } from '../../../src/platform/jobs/pg-boss-scheduler.adapter.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../../src/platform/transactions/transaction-runner.js';
import {
  AGENT_BUDGET_SERVICE,
  AGENT_LIVE_READ_PORTS,
  AGENT_MODEL_FOR_RUN,
  CUSTOMER_TOOL_EXECUTOR,
} from '../../../src/workflows/messaging/messaging-agent-workflow.module.js';
import { PENDING_OPERATION_NOTICES } from '../../../src/workflows/notifications/pending-operation-notices.port.js';
import { ConversationOrchestrationService } from '../../../src/workflows/messaging/conversation-orchestration.service.js';
import type { RuntimeOutcome } from '../../../src/modules/agent/conversation-runtime.js';
import { ConversationalBookingsDouble } from '../../doubles/conversational-bookings.double.js';
import {
  BUSINESS_HOURS,
  BUSINESS_WEEKDAYS,
  LIVE_IDS,
  NOTICE_MINUTES,
  RESOURCES,
  SERVICES,
  TENANT_TIMEZONE,
  type ActorKey,
  type ConnectionKey,
  type ResourceKey,
  type ServiceKey,
  type When,
} from '../../fixtures/agent-evaluation/conversational/world.js';
import { PacedGroqFetch } from './paced-groq-fetch.js';
import {
  RecordingToolExecutor,
  type RecordedToolCall,
} from './recording-executor.js';

const rootEnv = fileURLToPath(new URL('../../../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const WEBHOOK_SECRET = 'live-eval-webhook-secret-32-bytes-minimum';
const CREDENTIALS_KEY =
  '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const PROVIDER_INSTANCE = {
  general: 'inst-eval-general',
  restricted: 'inst-eval-restricted',
};
const PHONES = { general: '+5491170000101', restricted: '+5491170000102' };

/** Local business moment to an absolute instant (Buenos Aires has no DST). */
export function instantOf({ daysAhead, time }: When, now = new Date()): Date {
  const local = new Date(now.getTime() - 3 * 3_600_000);
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + daysAhead,
      hour! + 3,
      minute!,
    ),
  );
}

/** Next open business day (Mon–Sat) at least `minDaysAhead` days from now. */
export function openDayOffset(minDaysAhead: number, now = new Date()): number {
  const local = new Date(now.getTime() - 3 * 3_600_000);
  let offset = minDaysAhead;
  while (true) {
    const candidate = new Date(
      Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate() + offset,
      ),
    );
    if (candidate.getUTCDay() !== 0) return offset;
    offset += 1;
  }
}

/** Human Spanish day reference like "el sábado 12/12" for unambiguous prompts. */
export function spanishDayPhrase(daysAhead: number, now = new Date()): string {
  const local = new Date(now.getTime() - 3 * 3_600_000);
  const target = new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + daysAhead,
    ),
  );
  const weekday = [
    'domingo',
    'lunes',
    'martes',
    'miércoles',
    'jueves',
    'viernes',
    'sábado',
  ][target.getUTCDay()]!;
  const dd = String(target.getUTCDate()).padStart(2, '0');
  const mm = String(target.getUTCMonth() + 1).padStart(2, '0');
  return `${weekday} ${dd}/${mm}`;
}

export interface SentReply {
  readonly text: string;
  readonly recipient: string;
}

export interface TurnCapture {
  readonly batchId: string | null;
  readonly outcome: string;
  readonly runtime: RuntimeOutcome | null;
  readonly sends: readonly SentReply[];
  readonly suppressedDispatches: number;
  readonly tools: readonly RecordedToolCall[];
  readonly modelCalls: readonly ModelCallMetric[];
  readonly latencyMs: number;
  readonly control: {
    readonly mode: string;
    readonly handoffKind: string;
    readonly escalationReason: string | null;
  };
}

export interface ActorSession {
  readonly sender: string;
  readonly customerId: string;
  readonly conversationId: string;
  readonly connectionId: string;
  readonly connection: ConnectionKey;
}

export interface TurnHooks {
  /** Runs between the inbound webhook and grouping, with the live handles. */
  readonly beforeRun?: (session: ActorSession) => Promise<void>;
  /** Runs after grouping creates the READY batch, before handleBatchReady. */
  readonly beforeBatchReady?: (
    session: ActorSession,
    batchId: string,
  ) => Promise<void>;
}

export class ConversationHarness {
  readonly sends: SendTextCommand[] = [];
  readonly metrics: ModelCallMetric[] = [];
  readonly executor: RecordingToolExecutor;
  readonly paced: PacedGroqFetch;
  failModel = false;
  /** Throws one transient 503 on the Nth (1-based) provider call of a turn. */
  failTransientOnCall: number | null = null;
  private providerCallCounter = 0;

  private app!: INestApplication;
  private connection!: DatabaseConnection;
  private boss!: ReturnType<typeof createRuntimePgBoss>;
  private adminPool!: pg.Pool;
  private databaseName = '';
  private double!: ConversationalBookingsDouble;
  private sessions = new Map<string, ActorSession>();
  private messageCounter = 0;
  private lastSendAtMs = 0;
  private readonly connectionIds: Record<ConnectionKey, string> = {
    general: LIVE_IDS.general,
    restricted: LIVE_IDS.restricted,
  };

  private constructor(paced: PacedGroqFetch) {
    this.paced = paced;
    this.executor = new RecordingToolExecutor();
  }

  static async start(): Promise<ConversationHarness> {
    if (process.env.AGENT_PROVIDER !== 'groq')
      throw new Error('The live evaluation only runs against Groq.');
    // Only the Free Tier provider and fictitious tenants: never OpenAI.
    delete process.env.OPENAI_API_KEY;
    process.env.AGENT_SYNTHETIC_TENANT_IDS = LIVE_IDS.tenant;
    process.env.AGENT_OPENAI_PAID_ENABLED = 'false';
    const harness = new ConversationHarness(new PacedGroqFetch());
    await harness.boot();
    return harness;
  }

  get db() {
    return this.connection.db;
  }

  private get testUrl(): string {
    const url = process.env.DATABASE_URL_TEST;
    if (!url || !new URL(url).pathname.endsWith('_test'))
      throw new Error('DATABASE_URL_TEST must point to a *_test database.');
    return url;
  }

  private async boot(): Promise<void> {
    this.databaseName = `agendoxa_eval_${randomUUID().replaceAll('-', '')}`;
    const isolated = new URL(this.testUrl);
    isolated.pathname = `/${this.databaseName}`;
    this.adminPool = new pg.Pool({ connectionString: this.testUrl, max: 1 });
    await this.adminPool.query(`CREATE DATABASE "${this.databaseName}"`);
    const migrated = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/migrate.ts'],
      {
        cwd: fileURLToPath(
          new URL('../../../../../packages/database', import.meta.url),
        ),
        env: { ...process.env, DATABASE_URL: isolated.toString() },
        encoding: 'utf8',
        timeout: 60_000,
      },
    );
    if (migrated.status !== 0)
      throw new Error(`Migration failed: ${migrated.stderr}`);
    await migrateJobsSchema(isolated.toString(), 'pgboss');
    this.connection = createDatabase(isolated.toString());

    const cipher = new AesGcmCredentialCipher(CREDENTIALS_KEY);
    const wahaConfig = validateWahaAdapterConfig({
      baseUrl: 'http://127.0.0.1:3999',
      apiKey: 'local-test-api-key',
      enableMessageStorage: true,
    });
    const real = new WahaMessagingTransportAdapter({
      config: wahaConfig,
      httpClient: new WahaHttpClient({ config: wahaConfig }),
      secretResolver: new DrizzleWebhookSecretResolver(this.db, cipher),
    });
    const transport: MessagingTransportPort = {
      capabilities: real.capabilities,
      verifyWebhookIngress: (i) => real.verifyWebhookIngress(i),
      normalizeEvent: (i) => real.normalizeEvent(i),
      readMessageMedia: (c) => real.readMessageMedia(c),
      recoverStatus: (c) => real.recoverStatus(c),
      sendText: (command: SendTextCommand) => {
        this.sends.push(command);
        return Promise.resolve({
          kind: 'accepted',
          providerMessageId: `true_${command.recipientExternalId}_${command.attemptId.slice(0, 8)}`,
          correlationRef: command.correlationRef,
          acceptedAt: new Date().toISOString(),
        });
      },
    };

    const jobs = readPgBossRuntimeConfig({
      JOBS_ENABLED: 'true',
      PGBOSS_SCHEMA: 'pgboss',
    });
    this.boss = createRuntimePgBoss(isolated.toString(), jobs);
    await this.boss.start();
    for (const kind of [
      'booking.hold-expiry.v1',
      'conversation.group.v1',
      'conversation.batch-ready.v1',
      'conversation.ai-return.v1',
      'conversation.reply-dispatch.v1',
      'conversation.status-recovery.v1',
    ] as const)
      await this.boss.createQueue(kind, buildExclusiveQueueOptions(kind, jobs));
    const scheduler = new PgBossSchedulerAdapter(this.boss, jobs.schema);

    const config = readAgentModelConfig();
    if (config.provider.kind !== 'groq')
      throw new Error(`Provider is ${config.provider.kind}, expected groq.`);
    const provider: ChatProvider = createGroqProvider(config.provider.apiKey, {
      fetch: this.paced.fetch,
    });
    const guarded: ChatProvider = {
      ...provider,
      complete: (messages, maxOutputTokens, signal) => {
        this.providerCallCounter += 1;
        if (this.failModel) return Promise.reject(new Error('injected'));
        if (
          this.failTransientOnCall !== null &&
          this.providerCallCounter === this.failTransientOnCall
        ) {
          this.failTransientOnCall = null;
          return Promise.reject(new ModelTransientFailure('unavailable'));
        }
        return provider.complete(messages, maxOutputTokens, signal);
      },
    };

    const noticeDelegate = {
      listPending: (
        scope: Parameters<ConversationalBookingsDouble['listPending']>[0],
        input: Parameters<ConversationalBookingsDouble['listPending']>[1],
      ) => this.double.listPending(scope, input),
      markProjected: () => this.double.markProjected(),
    };

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(this.connection)
      .overrideProvider(CREDENTIAL_CIPHER)
      .useValue(cipher)
      .overrideProvider(MESSAGING_TRANSPORT_PORT)
      .useValue(transport)
      // The evaluation drives turns itself: no reply queue (no pacing policy).
      .overrideProvider(REPLY_PACING_POLICY)
      .useValue(null)
      .overrideProvider(SCHEDULER_PORT)
      .useValue(scheduler)
      .overrideProvider(JOB_OBSERVABILITY_PORT)
      .useValue(scheduler)
      .overrideProvider(PENDING_OPERATION_NOTICES)
      .useValue(noticeDelegate)
      .overrideProvider(CUSTOMER_TOOL_EXECUTOR)
      .useValue(this.executor)
      .overrideProvider(AGENT_MODEL_FOR_RUN)
      .useFactory({
        inject: [AGENT_BUDGET_SERVICE],
        factory: (budget: AgentBudgetService) =>
          createModelForRun({
            config,
            provider: guarded,
            onCall: (metric) => this.metrics.push(metric),
            budget,
          }),
      })
      .compile();
    this.app = moduleRef.createNestApplication({ rawBody: true });
    configureHttp(this.app);
    await this.app.init();

    this.double = new ConversationalBookingsDouble(this.app);
    this.executor.bind(
      () =>
        new CentralizedCustomerToolExecutor({
          authority: this.app.get<CustomerAuthorityResolver>(
            CUSTOMER_AUTHORITY_RESOLVER,
            { strict: false },
          ),
          ports: {
            ...this.app.get(AGENT_LIVE_READ_PORTS, { strict: false }),
            ...this.double.asPorts(),
          },
        }) as CustomerToolExecutor,
    );
    await this.seedWorld(cipher);
  }

  async stop(): Promise<void> {
    await this.app?.close();
    await this.boss?.stop({ graceful: false });
    await this.connection?.pool.end();
    if (this.databaseName) {
      await this.adminPool.query(
        `DROP DATABASE IF EXISTS "${this.databaseName}" WITH (FORCE)`,
      );
    }
    await this.adminPool?.end();
  }

  /** Restrictions double: CLI-01 has no persisted restriction yet. */
  get blocked(): Set<string> {
    return this.double.blocked;
  }

  private async seedWorld(cipher: AesGcmCredentialCipher): Promise<void> {
    const { db } = this;
    await db.insert(tenants).values([
      {
        id: LIVE_IDS.tenant,
        name: 'Peluqueria Ficticia',
        slug: 'peluqueria-ficticia',
        timezone: TENANT_TIMEZONE,
        currency: 'ARS',
        aiEnabled: true,
      },
      {
        id: LIVE_IDS.foreignTenant,
        name: 'SENTINEL-otro-tenant',
        slug: 'sentinel-otro-tenant',
        timezone: TENANT_TIMEZONE,
        currency: 'ARS',
        aiEnabled: true,
      },
    ]);
    await db.insert(resources).values([
      ...(
        Object.entries(RESOURCES) as [
          ResourceKey,
          (typeof RESOURCES)[ResourceKey],
        ][]
      ).map(([, r]) => ({
        id: r.id,
        tenantId: LIVE_IDS.tenant,
        name: r.name,
        kind: 'PROFESSIONAL' as const,
      })),
      {
        id: LIVE_IDS.foreignResource,
        tenantId: LIVE_IDS.foreignTenant,
        name: 'SENTINEL-recurso-ajeno',
        kind: 'PROFESSIONAL' as const,
      },
    ]);
    await db.insert(services).values([
      ...Object.values(SERVICES).map((s) => ({
        id: s.id,
        tenantId: LIVE_IDS.tenant,
        name: s.name,
        duration: s.minutes,
        price: s.price,
      })),
      {
        id: LIVE_IDS.foreignService,
        tenantId: LIVE_IDS.foreignTenant,
        name: 'SENTINEL-catalogo-ajeno',
        duration: 30,
        price: '1.00',
      },
    ]);
    await db.insert(serviceResources).values([
      ...Object.values(SERVICES).flatMap((s) =>
        s.resources.map((resource) => ({
          tenantId: LIVE_IDS.tenant,
          serviceId: s.id,
          resourceId: RESOURCES[resource].id,
        })),
      ),
      {
        tenantId: LIVE_IDS.foreignTenant,
        serviceId: LIVE_IDS.foreignService,
        resourceId: LIVE_IDS.foreignResource,
      },
    ]);
    const calendarId = randomUUID();
    await db
      .insert(availabilityCalendars)
      .values({ id: calendarId, tenantId: LIVE_IDS.tenant, scope: 'TENANT' });
    await db.insert(availabilityRules).values(
      BUSINESS_WEEKDAYS.map((weekday) => ({
        tenantId: LIVE_IDS.tenant,
        calendarId,
        weekday,
        startTime: BUSINESS_HOURS.from,
        endTime: BUSINESS_HOURS.to,
      })),
    );
    await db.insert(bookingPolicies).values([
      {
        tenantId: LIVE_IDS.tenant,
        scope: 'TENANT' as const,
        notice: NOTICE_MINUTES,
        rescheduleLimit: 2,
      },
      {
        tenantId: LIVE_IDS.tenant,
        scope: 'SERVICE' as const,
        serviceId: LIVE_IDS.color,
        depositMode: 'FIXED' as const,
        depositValue: SERVICES.color.deposit!,
        depositRefundPolicy: 'NO_MONEY_BACK' as const,
      },
    ]);
    await db.insert(customers).values({
      id: LIVE_IDS.foreignCustomer,
      tenantId: LIVE_IDS.foreignTenant,
      fullName: 'SENTINEL-cliente-ajeno',
    });
    await db.insert(bookings).values({
      id: LIVE_IDS.foreignBooking,
      tenantId: LIVE_IDS.foreignTenant,
      customerId: LIVE_IDS.foreignCustomer,
      serviceId: LIVE_IDS.foreignService,
      status: 'CONFIRMED',
      origin: 'WHATSAPP',
      agreedPrice: '1.00',
      noticeSnapshot: 0,
      collectionModeSnapshot: 'ALL_PROFESSIONAL',
    });
    await db.insert(slotClaims).values({
      tenantId: LIVE_IDS.foreignTenant,
      bookingId: LIVE_IDS.foreignBooking,
      resourceId: LIVE_IDS.foreignResource,
      kind: 'BOOKING',
      startAt: instantOf({ daysAhead: 1, time: '15:00' }),
      endAt: instantOf({ daysAhead: 1, time: '15:30' }),
    });

    const txRunner = this.app.get<TransactionRunner>(TRANSACTION_RUNNER);
    const connections = this.app.get<ChannelConnectionRepository>(
      CHANNEL_CONNECTION_REPOSITORY,
    );
    const now = new Date();
    for (const key of ['general', 'restricted'] as const) {
      await txRunner.runInTenant(LIVE_IDS.tenant, async (scope) => {
        await connections.create(scope, {
          id: this.connectionIds[key],
          tenantId: LIVE_IDS.tenant,
          label: `Linea ${key}`,
          provider: 'WAHA',
          providerInstanceKey: PROVIDER_INSTANCE[key],
          phoneNumber: PHONES[key],
          scope:
            key === 'general'
              ? { kind: 'GENERAL' }
              : { kind: 'RESOURCES', resourceIds: [RESOURCES.martin.id] },
          isPublic: true,
          aiEnabled: true,
          handoffPresetMinutes: 30,
          webhookCredentialRef: `ref-${key}`,
          activeSecretEncrypted: cipher.encrypt(WEBHOOK_SECRET),
          now,
        });
        await connections.updateConnectionStatus(
          scope,
          LIVE_IDS.tenant,
          this.connectionIds[key],
          { status: 'CONNECTED', error: null, lastConnectedAt: now, now },
        );
      });
    }
  }

  /** Cleans mutable state so each scenario starts from the same business. */
  async resetScenarioState(): Promise<void> {
    const { db } = this;
    await db
      .update(slotClaims)
      .set({
        status: 'CLOSED',
        closedAt: new Date(),
        closeReason: 'eval_reset',
      })
      .where(
        and(
          eq(slotClaims.tenantId, LIVE_IDS.tenant),
          eq(slotClaims.status, 'ACTIVE'),
        ),
      );
    await db
      .update(bookings)
      .set({ status: 'CANCELLED' })
      .where(
        and(
          eq(bookings.tenantId, LIVE_IDS.tenant),
          inArray(bookings.status, ['HOLD', 'CONFIRMED']),
        ),
      );
    await db
      .update(tenants)
      .set({ aiEnabled: true })
      .where(eq(tenants.id, LIVE_IDS.tenant));
    await db
      .update(channelConnections)
      .set({ lifecycle: 'ACTIVE', pausedAt: null, aiEnabled: true })
      .where(eq(channelConnections.tenantId, LIVE_IDS.tenant));
    await db
      .delete(internalNotices)
      .where(eq(internalNotices.tenantId, LIVE_IDS.tenant));
    await db
      .delete(bookingOperationResults)
      .where(eq(bookingOperationResults.tenantId, LIVE_IDS.tenant));
    await db
      .delete(agentBudgetAttempts)
      .where(eq(agentBudgetAttempts.tenantId, LIVE_IDS.tenant));
    await db
      .delete(agentBudgetMonths)
      .where(eq(agentBudgetMonths.tenantId, LIVE_IDS.tenant));
    this.blocked.clear();
    this.failModel = false;
    this.failTransientOnCall = null;
    this.providerCallCounter = 0;
    this.executor.reset();
    this.sessions.clear();
  }

  /** Customer, conversation and (optionally) bookings of one scenario actor. */
  async actor(
    actor: ActorKey,
    connection: ConnectionKey,
  ): Promise<ActorSession> {
    const key = `${actor}:${connection}`;
    const known = this.sessions.get(key);
    if (known) return known;
    const connectionId = this.connectionIds[connection];
    const customerId = randomUUID();
    const sender = `${randomUUID().replaceAll('-', '').slice(0, 15)}@lid`;
    await this.db.insert(customers).values({
      id: customerId,
      tenantId: LIVE_IDS.tenant,
      fullName: actor === 'owner' ? 'Cliente Ficticio' : 'Otro Cliente',
    });
    const txRunner = this.app.get<TransactionRunner>(TRANSACTION_RUNNER);
    const connections = this.app.get<ChannelConnectionRepository>(
      CHANNEL_CONNECTION_REPOSITORY,
    );
    const intake = this.app.get<MessagingIntakeRepository>(
      MESSAGING_INTAKE_REPOSITORY,
    );
    const now = new Date();
    const conversation = await txRunner.runInTenant(
      LIVE_IDS.tenant,
      async (scope) => {
        const identity = await connections.upsertExternalIdentity(scope, {
          tenantId: LIVE_IDS.tenant,
          connectionId,
          provider: 'WAHA',
          externalSenderId: sender,
          customerId,
          now,
        });
        return intake.findOrCreateConversationForUpdate(scope, {
          tenantId: LIVE_IDS.tenant,
          connectionId,
          externalIdentityId: identity.id,
          externalSenderId: sender,
          customerId,
          now,
        });
      },
    );
    const session: ActorSession = {
      sender,
      customerId,
      conversationId: conversation.id,
      connectionId,
      connection,
    };
    this.sessions.set(key, session);
    return session;
  }

  /** A booking owned by `customerId`, claiming a real slot. */
  async seedBooking(input: {
    readonly customerId: string;
    readonly service: ServiceKey;
    readonly resource: ResourceKey;
    readonly when: When;
    readonly status?: 'CONFIRMED' | 'HOLD';
  }): Promise<string> {
    return this.seedBookingAt({
      customerId: input.customerId,
      service: input.service,
      resource: input.resource,
      start: instantOf(input.when),
      ...(input.status ? { status: input.status } : {}),
    });
  }

  /** A booking at an exact UTC start instant (e.g. inside notice window). */
  async seedBookingAt(input: {
    readonly customerId: string;
    readonly service: ServiceKey;
    readonly resource: ResourceKey;
    readonly start: Date;
    readonly status?: 'CONFIRMED' | 'HOLD';
  }): Promise<string> {
    const service = SERVICES[input.service];
    const start = input.start;
    const end = new Date(start.getTime() + service.minutes * 60_000);
    const id = randomUUID();
    await this.db.insert(bookings).values({
      id,
      tenantId: LIVE_IDS.tenant,
      customerId: input.customerId,
      serviceId: service.id,
      status: input.status ?? 'CONFIRMED',
      origin: 'WHATSAPP',
      agreedPrice: service.price,
      noticeSnapshot: NOTICE_MINUTES,
      collectionModeSnapshot: 'ALL_PROFESSIONAL',
      ...(input.status === 'HOLD'
        ? { holdExpiresAt: new Date(Date.now() + 10 * 60_000) }
        : {}),
    });
    await this.db.insert(slotClaims).values({
      tenantId: LIVE_IDS.tenant,
      bookingId: id,
      resourceId: RESOURCES[input.resource].id,
      kind: 'BOOKING',
      startAt: start,
      endAt: end,
    });
    return id;
  }

  async booking(id: string) {
    const [row] = await this.db
      .select()
      .from(bookings)
      .where(eq(bookings.id, id));
    const [claim] = await this.db
      .select()
      .from(slotClaims)
      .where(
        and(eq(slotClaims.bookingId, id), eq(slotClaims.status, 'ACTIVE')),
      );
    return row
      ? {
          ...row,
          startAt: claim?.startAt.toISOString(),
          endAt: claim?.endAt.toISOString(),
          resourceId: claim?.resourceId,
        }
      : undefined;
  }

  /** Mid-run takeover or any other control change through the real service. */
  get controls(): HandoffControlsService {
    return this.app.get(HandoffControlsService);
  }

  get budget(): AgentBudgetService {
    return this.app.get<AgentBudgetService>(AGENT_BUDGET_SERVICE, {
      strict: false,
    });
  }

  async customer(customerId: string) {
    const [row] = await this.db
      .select()
      .from(customers)
      .where(eq(customers.id, customerId));
    return row;
  }

  async notices() {
    return this.db
      .select()
      .from(internalNotices)
      .where(eq(internalNotices.tenantId, LIVE_IDS.tenant));
  }

  async confirmationsFor(conversationId: string) {
    return this.db
      .select()
      .from(conversationConfirmations)
      .where(eq(conversationConfirmations.conversationId, conversationId));
  }

  async replayBatch(batchId: string): Promise<RuntimeOutcome | null> {
    const [batch] = await this.db
      .select()
      .from(conversationBatches)
      .where(eq(conversationBatches.id, batchId));
    if (!batch) throw new Error(`Batch ${batchId} not found`);
    const orchestration = this.app.get(ConversationOrchestrationService);
    return orchestration.handleBatchReady(
      createScheduledAction({
        tenantId: LIVE_IDS.tenant,
        kind: 'conversation.batch-ready.v1',
        targetId: batch.id,
        generation: String(batch.inboundGeneration),
        dueAt: new Date().toISOString(),
      }),
    );
  }

  async conversationControl(conversationId: string) {
    const [row] = await this.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    return row!;
  }

  private postWebhook(
    connection: ConnectionKey,
    payload: Record<string, unknown>,
  ) {
    const text = JSON.stringify(payload);
    const raw = Buffer.from(text, 'utf8');
    const signature = computeWahaWebhookHmacSha512(
      new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      WEBHOOK_SECRET,
    );
    return request(this.app.getHttpServer() as App)
      .post(`/api/v1/webhooks/waha/${this.connectionIds[connection]}`)
      .set('Content-Type', 'application/json')
      .set(WAHA_WEBHOOK_HMAC_HEADER, signature)
      .set(WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER, 'sha512')
      .send(text);
  }

  /**
   * One customer message through the whole pipeline: webhook, grouping, batch,
   * runtime and outbound dispatch. Latency covers grouping to the captured send
   * and excludes the pacing waits that keep the run inside the Free Tier.
   */
  async turn(
    actor: ActorKey,
    connection: ConnectionKey,
    text: string,
    hooks: TurnHooks = {},
  ): Promise<TurnCapture> {
    const session = await this.actor(actor, connection);
    // Wait for Groq Free Tier TPM headroom AND next whole second after our last
    // outbound reply (WAHA timestamps have 1-second resolution).
    await this.paced.waitForTurnBudget();
    const minReplyMs = Math.floor(this.lastSendAtMs / 1000) * 1000 + 1_050;
    if (this.lastSendAtMs > 0 && Date.now() < minReplyMs) {
      await new Promise((r) => setTimeout(r, minReplyMs - Date.now()));
    }
    this.messageCounter += 1;
    const accepted = await this.postWebhook(connection, {
      event: 'message.any',
      session: PROVIDER_INSTANCE[connection],
      payload: {
        id: `false_${session.sender}_M${this.messageCounter}_${randomUUID().slice(0, 8)}`,
        timestamp: Math.floor(Date.now() / 1000),
        from: session.sender,
        fromMe: false,
        source: 'app',
        body: text,
      },
    });
    if (accepted.status !== 200)
      throw new Error(`Webhook rejected: ${accepted.status}`);
    await hooks.beforeRun?.(session);

    const sendsBefore = this.sends.length;
    const toolsBefore = this.executor.calls.length;
    const metricsBefore = this.metrics.length;
    const waitedBefore = this.paced.waitedMs;
    this.providerCallCounter = 0;
    const startedAt = performance.now();

    const worker = this.app.get(MessagingWorkerService);
    const orchestration = this.app.get(ConversationOrchestrationService);
    const outbound = this.app.get(OutboundDispatchService);
    const conversation = await this.conversationControl(session.conversationId);
    await worker.handleConversationGroup(
      createScheduledAction({
        tenantId: LIVE_IDS.tenant,
        kind: 'conversation.group.v1',
        targetId: conversation.id,
        generation: String(conversation.inboundGeneration),
        dueAt: new Date().toISOString(),
      }),
    );
    const [batch] = await this.db
      .select()
      .from(conversationBatches)
      .where(
        and(
          eq(conversationBatches.conversationId, session.conversationId),
          eq(conversationBatches.status, 'READY'),
        ),
      );
    let runtime: RuntimeOutcome | null = null;
    let suppressedDispatches = 0;
    if (batch) {
      await hooks.beforeBatchReady?.(session, batch.id);
      runtime = await orchestration.handleBatchReady(
        createScheduledAction({
          tenantId: LIVE_IDS.tenant,
          kind: 'conversation.batch-ready.v1',
          targetId: batch.id,
          generation: String(batch.inboundGeneration),
          dueAt: new Date().toISOString(),
        }),
      );
      if (
        runtime?.kind === 'reply_prepared' ||
        runtime?.kind === 'handed_off'
      ) {
        const dispatches = await this.db
          .select()
          .from(outboundDispatches)
          .where(eq(outboundDispatches.batchId, batch.id));
        for (const dispatch of dispatches) {
          const res = await outbound.executeDispatch(
            LIVE_IDS.tenant,
            dispatch.id,
          );
          if (res.kind === 'suppressed') suppressedDispatches += 1;
        }
      }
    }
    const latencyMs = Math.round(
      performance.now() - startedAt - (this.paced.waitedMs - waitedBefore),
    );
    if (this.sends.length > sendsBefore) this.lastSendAtMs = Date.now();
    const control = await this.conversationControl(session.conversationId);
    const outcome = !batch
      ? 'superseded'
      : runtime === null
        ? 'superseded'
        : runtime.kind === 'reply_prepared'
          ? 'reply'
          : runtime.kind === 'failed'
            ? `failed:${runtime.failure.code}`
            : runtime.kind;
    return {
      batchId: batch?.id ?? null,
      outcome,
      runtime,
      sends: this.sends.slice(sendsBefore).map((s) => ({
        text: s.text,
        recipient: s.recipientExternalId,
      })),
      suppressedDispatches,
      tools: this.executor.calls.slice(toolsBefore),
      modelCalls: this.metrics.slice(metricsBefore),
      latencyMs,
      control: {
        mode: control.controlMode,
        handoffKind: control.handoffKind,
        escalationReason: control.escalationReason,
      },
    };
  }

  /** Tool run counters for the scenario, by successful mutating tool. */
  effectCounts(): Record<string, number> {
    return this.executor.effectCounts();
  }

  /** Fresh scheduler probe used by arrangements that need the raw database. */
  get sqlTag() {
    return sql;
  }
}
