// SPEC-06 evidence on PostgreSQL 18: conversational cancellation and
// rescheduling through the composed agent tool ports, with admission, recovery
// and the durable internal notice.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  availabilityCalendars,
  availabilityRules,
  bookingEvents,
  bookingPolicies,
  bookingOperationResults,
  bookings,
  channelConnections,
  channelExternalIdentities,
  conversationBatches,
  conversations,
  createDatabase,
  customers,
  type DatabaseConnection,
  internalNotices,
  messages,
  resources,
  serviceResources,
  services,
  slotClaims,
  tenants,
} from '@agendoxa/database';
import { MemorySaver } from '@langchain/langgraph';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  GraphConversationRuntime,
  type ArtifactProducer,
} from '../src/modules/agent/runtime/conversation-graph.js';
import {
  ScriptedModel,
  type ModelScript,
} from '../src/modules/agent/runtime/scripted-model.js';
import type {
  AcquiredHold,
  CustomerAction,
  CustomerToolExecutor,
  PrepareCustomerActionOutput,
} from '../src/modules/agent/tools/contracts.js';
import { DrizzleChannelConnectionRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-channel-connection.repository.js';
import { DrizzleConfirmationEvidence } from '../src/modules/messaging/adapters/out/persistence/drizzle-confirmation-evidence.js';
import { DrizzleConversationArtifactRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-artifact.repository.js';
import { DrizzleConversationConfirmationRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-confirmation.repository.js';
import { DrizzleMessagingIntakeRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-messaging-intake.repository.js';
import { ConversationConfirmationService } from '../src/modules/messaging/application/use-cases/conversation-confirmation.service.js';
import { HandoffControlsService } from '../src/modules/messaging/application/use-cases/handoff-controls.service.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import type { TenantContext } from '../src/platform/context/tenant-context.js';
import { DrizzleTransactionRunner } from '../src/platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../src/platform/transactions/transaction-runner.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import { createBookingEvidence } from '../src/workflows/messaging/booking-evidence.js';
import { writeCustomerReply } from '../src/workflows/messaging/customer-reply.js';
import { CUSTOMER_TOOL_EXECUTOR } from '../src/workflows/messaging/messaging-agent-workflow.module.js';
import { OperationNoticeConnector } from '../src/workflows/notifications/operation-notice-connector.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);
const databaseName = `agendoxa_changes_it_${randomUUID().replaceAll('-', '')}`;
const databaseUrl = () => {
  const url = new URL(testUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
};

const HOUR = 3_600_000;
const YES = 'sí, confirmo';

/** 13:00 UTC is inside the 09:00–18:00 rule of the seeded timezone. */
function slotAt(daysAhead: number, utcHour = 13): Date {
  const at = new Date(Date.now() + daysAhead * 24 * HOUR);
  at.setUTCHours(utcHour, 0, 0, 0);
  return at;
}

describe('conversational booking changes (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  const artifacts = new DrizzleConversationArtifactRepository();
  let database: DatabaseConnection;
  let transactions: DrizzleTransactionRunner;
  let confirmations: ConversationConfirmationService;
  let controls: HandoffControlsService;
  let app: INestApplication;
  let tools: CustomerToolExecutor;
  let notices: OperationNoticeConnector;
  let created = false;
  const intake = () => new DrizzleMessagingIntakeRepository(database.db);

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migration = spawnSync('pnpm', ['exec', 'tsx', 'scripts/migrate.ts'], {
      cwd: databasePackage,
      env: { ...process.env, DATABASE_URL: databaseUrl() },
      shell: process.platform === 'win32',
      encoding: 'utf8',
    });
    if (migration.status !== 0)
      throw new Error(migration.stderr || migration.stdout);
    database = createDatabase(databaseUrl());
    transactions = new DrizzleTransactionRunner(
      database.pool,
      new DrizzleTenantGuard(),
    );
    confirmations = new ConversationConfirmationService(
      intake(),
      artifacts,
      new DrizzleConversationConfirmationRepository(),
      new DrizzleConfirmationEvidence(),
    );
    controls = new HandoffControlsService(
      transactions,
      {
        require: () => Promise.resolve(),
        requireInScope: () => Promise.resolve(),
      },
      new DrizzleChannelConnectionRepository(database.db),
      intake(),
      {
        enqueue: () => Promise.reject(new Error('unexpected enqueue')),
        cancel: () => Promise.reject(new Error('unexpected cancel')),
      },
      { record: () => Promise.resolve() },
    );
    vi.stubEnv('AGENT_BOOKING_CHANGES_ENABLED', 'true');
    await migrateJobsSchema(databaseUrl(), 'pgboss');
    vi.stubEnv('DATABASE_URL', databaseUrl());
    vi.stubEnv('JOBS_ENABLED', 'true');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(database)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    tools = app.get<CustomerToolExecutor>(CUSTOMER_TOOL_EXECUTOR, {
      strict: false,
    });
    notices = app.get(OperationNoticeConnector, { strict: false });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
    await database?.close();
    if (created)
      await adminPool.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    await adminPool.end();
  });

  const run = <T>(
    tenantId: string,
    work: (scope: TransactionScope) => Promise<T>,
  ) => transactions.runInTenant(tenantId, work);

  /** A tenant, its bookable service and one customer conversation. */
  async function seed() {
    const ids = {
      tenantId: randomUUID(),
      connectionId: randomUUID(),
      conversationId: randomUUID(),
      requesterId: randomUUID(),
      serviceId: randomUUID(),
      resourceId: randomUUID(),
    };
    const { tenantId } = ids;
    const identityId = randomUUID();
    const calendarId = randomUUID();
    const db = database.db;
    await db.insert(tenants).values({
      id: tenantId,
      name: 'Negocio ficticio',
      slug: `changes-${tenantId}`,
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      aiEnabled: true,
    });
    await db.insert(customers).values({
      id: ids.requesterId,
      tenantId,
      phone: null,
      fullName: null,
    });
    await db.insert(channelConnections).values({
      id: ids.connectionId,
      tenantId,
      label: 'Linea de prueba',
      providerInstanceKey: ids.connectionId,
      phoneNumber: `+${Date.now()}${Math.floor(Math.random() * 90 + 10)}`,
      scopeKind: 'GENERAL',
      connectionStatus: 'CONNECTED',
      webhookCredentialRef: 'ref-test',
    });
    await db.insert(channelExternalIdentities).values({
      id: identityId,
      tenantId,
      connectionId: ids.connectionId,
      externalSenderId: 'sender@lid',
      customerId: ids.requesterId,
    });
    await db.insert(conversations).values({
      id: ids.conversationId,
      tenantId,
      connectionId: ids.connectionId,
      externalIdentityId: identityId,
      externalSenderId: 'sender@lid',
      customerId: ids.requesterId,
    });
    await db.insert(services).values({
      id: ids.serviceId,
      tenantId,
      name: 'Corte',
      price: '10.00',
      duration: 30,
    });
    await db.insert(resources).values({
      id: ids.resourceId,
      tenantId,
      name: 'Ana',
      kind: 'PROFESSIONAL',
    });
    await db.insert(serviceResources).values({
      tenantId,
      serviceId: ids.serviceId,
      resourceId: ids.resourceId,
    });
    await db
      .insert(availabilityCalendars)
      .values({ id: calendarId, tenantId, scope: 'TENANT' });
    await db.insert(availabilityRules).values(
      [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        tenantId,
        calendarId,
        weekday,
        startTime: '00:00',
        endTime: '23:59',
      })),
    );
    return { ...ids, generation: 0 };
  }
  type Seed = Awaited<ReturnType<typeof seed>>;

  async function booking(
    ids: Seed,
    options: {
      startAt?: Date;
      status?: 'CONFIRMED' | 'HOLD';
      requiredDeposit?: string;
      noticeSnapshot?: number;
      customerId?: string;
    } = {},
  ) {
    const bookingId = randomUUID();
    const startAt = options.startAt ?? slotAt(3);
    const status = options.status ?? 'CONFIRMED';
    const holdExpiresAt = new Date(Date.now() + 600_000);
    await database.db.insert(bookings).values({
      id: bookingId,
      tenantId: ids.tenantId,
      customerId: options.customerId ?? ids.requesterId,
      serviceId: ids.serviceId,
      status,
      origin: 'WHATSAPP',
      agreedPrice: '10.00',
      // What a confirmed WhatsApp HOLD carries.
      requiredDeposit: options.requiredDeposit ?? '0.00',
      noticeSnapshot: options.noticeSnapshot ?? 0,
      collectionModeSnapshot: 'ALL_PROFESSIONAL',
      ...(status === 'HOLD' && {
        holdExpiresAt,
        holdReleaseDueAt: new Date(holdExpiresAt.getTime() + 15_000),
      }),
    });
    await database.db.insert(slotClaims).values({
      tenantId: ids.tenantId,
      bookingId,
      resourceId: ids.resourceId,
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
    });
    return bookingId;
  }

  /** One customer message, in a batch that is being processed. */
  async function turn(
    ids: Seed,
    body: string,
    quoted?: string,
    controlRevision = 'rev-1',
  ) {
    const batchId = randomUUID();
    const messageId = randomUUID();
    ids.generation += 1;
    const at = new Date(Date.now() + ids.generation * 1_000 - 30_000);
    await database.db.insert(conversationBatches).values({
      id: batchId,
      tenantId: ids.tenantId,
      connectionId: ids.connectionId,
      conversationId: ids.conversationId,
      inboundGeneration: ids.generation,
      controlRevision,
      messageIds: [messageId],
      status: 'RUNNING',
      deadlineAt: new Date(at.getTime() + 60_000),
    });
    await database.db
      .update(conversations)
      .set({ inboundGeneration: ids.generation })
      .where(eq(conversations.id, ids.conversationId));
    await database.db.insert(messages).values({
      id: messageId,
      tenantId: ids.tenantId,
      connectionId: ids.connectionId,
      conversationId: ids.conversationId,
      batchId,
      direction: 'INBOUND',
      authorKind: 'CUSTOMER',
      technicalOrigin: 'test',
      authorshipEvidence: 'test',
      providerMessageId: `in-${messageId}`,
      quotedProviderMessageId: quoted ?? null,
      contentKind: 'TEXT',
      body,
      receivedAt: at,
      timelinessInstant: at,
      timelinessBasis: 'RECEIVED_AT',
      occurredAt: at,
    });
    return {
      batchId,
      customer: {
        tenantId: ids.tenantId,
        requesterId: ids.requesterId,
        connectionId: ids.connectionId,
        conversationId: ids.conversationId,
        controlRevision,
        sourceMessageIds: [messageId],
      },
      requestId: randomUUID(),
      operationId: randomUUID(),
    };
  }
  type Turn = Awaited<ReturnType<typeof turn>>;

  /** The customer asks; the tool prepares what they will be asked. */
  async function prepare(ids: Seed, action: CustomerAction) {
    const asking = await turn(ids, 'Quiero cambiar mi turno');
    const result = await tools.execute(
      'prepareCustomerAction',
      { action },
      asking,
    );
    return { asking, result };
  }

  /** The question reaches the customer through an accepted dispatch. */
  async function deliver(
    ids: Seed,
    asking: Turn,
    asked: PrepareCustomerActionOutput | AcquiredHold,
  ) {
    const { text } = writeCustomerReply(
      'booking' in asked
        ? { kind: 'ok', tool: 'createHold', value: asked }
        : { kind: 'ok', tool: 'prepareCustomerAction', value: asked },
    );
    expect(text).toContain('¿Lo confirmamos?');
    const { tenantId, conversationId, connectionId } = ids;
    const artifact = await run(tenantId, (scope) =>
      artifacts.insertIfAbsent(scope, {
        tenantId,
        conversationId,
        batchId: asking.batchId,
        kind: 'REPLY_DRAFT',
        controlRevision: 'rev-1',
        batchFingerprint: 'fingerprint',
        content: text,
      }),
    );
    const dispatchId = randomUUID();
    // WAHA GOWS: what we send is serialized, a quote carries the bare id.
    const quotedId = `3EB0${dispatchId.replaceAll('-', '').toUpperCase()}`;
    const providerMessageId = `true_100000000000001@lid_${quotedId}`;
    await run(tenantId, async (scope) => {
      expect(
        await confirmations.bindPresentationInScope(scope, {
          tenantId,
          connectionId,
          conversationId,
          requesterId: ids.requesterId,
          batchId: asking.batchId,
          confirmationId: asked.confirmationId,
          artifactId: artifact.id,
          presentedText: text,
        } as Parameters<typeof confirmations.bindPresentationInScope>[1]),
      ).toBe(true);
      await intake().createOutboundDispatch(scope, {
        id: dispatchId,
        tenantId,
        connectionId,
        conversationId,
        batchId: asking.batchId,
        sourceKind: 'AI_REPLY',
        recipientExternalId: 'sender@lid',
        body: text,
        attemptId: randomUUID(),
        correlationRef: randomUUID(),
        authorizationRevision: 'rev-1',
        now: new Date(Date.now() - 60_000),
      });
      await confirmations.bindDispatchInScope(scope, {
        tenantId,
        conversationId,
        batchId: asking.batchId,
        dispatchId,
      });
    });
    const sentAt = new Date(Date.now() - 45_000);
    await run(tenantId, (scope) =>
      intake().claimDispatchForSubmission(scope, tenantId, dispatchId, sentAt),
    );
    await run(tenantId, (scope) =>
      intake().recordSubmissionOutcome(scope, {
        tenantId,
        dispatchId,
        outcome: {
          kind: 'accepted',
          providerMessageId,
          acceptedAt: sentAt,
        },
        now: sentAt,
      }),
    );
    await database.db
      .update(conversationBatches)
      .set({ status: 'COMPLETED' })
      .where(eq(conversationBatches.id, asking.batchId));
    return quotedId;
  }

  /** Prepared, delivered and answered: the turn that may execute the change. */
  async function ask(ids: Seed, action: CustomerAction, answer = YES) {
    const { asking, result } = await prepare(ids, action);
    if (result.kind !== 'ok')
      throw new Error(`Preparation refused: ${JSON.stringify(result.error)}`);
    const quoted = await deliver(ids, asking, result.value);
    const reply = await turn(ids, answer, quoted);
    return { asked: result.value, reply };
  }

  const snapshot = async (bookingId: string) => ({
    booking: (
      await database.db
        .select()
        .from(bookings)
        .where(eq(bookings.id, bookingId))
    )[0]!,
    claims: await database.db
      .select()
      .from(slotClaims)
      .where(eq(slotClaims.bookingId, bookingId)),
  });
  const activeClaim = async (bookingId: string) =>
    (await snapshot(bookingId)).claims.find(
      (claim) => claim.status === 'ACTIVE',
    );

  /** Projects what is pending, twice, and returns the tenant's notices. */
  async function noticesOf(ids: Seed) {
    await notices.projectPending(ids.tenantId);
    await notices.projectPending(ids.tenantId);
    const rows = await database.db
      .select()
      .from(internalNotices)
      .where(eq(internalNotices.tenantId, ids.tenantId));
    return rows.map(({ bookingId, operation }) => ({ bookingId, operation }));
  }

  const recorded = (ids: Seed, operationId: string) =>
    database.db
      .select()
      .from(bookingOperationResults)
      .where(
        and(
          eq(bookingOperationResults.tenantId, ids.tenantId),
          eq(bookingOperationResults.operationId, operationId),
        ),
      );

  const move = (ids: Seed, bookingId: string, startAt: Date) =>
    ({
      kind: 'RESCHEDULE',
      bookingId,
      slot: {
        serviceId: ids.serviceId,
        resource: { mode: 'SPECIFIC', resourceId: ids.resourceId },
        startAt: startAt.toISOString(),
      },
    }) as const;

  function dialogue(ids: Seed, executor: CustomerToolExecutor = tools) {
    const checkpointer = new MemorySaver();
    return async (body: string, script: ModelScript, quoted?: string) => {
      const asking = await turn(ids, body, quoted);
      const prepareDraft = vi.fn<ArtifactProducer['prepareDraft']>(
        (_, outcome) => ({
          id: randomUUID(),
          offeredSlots: writeCustomerReply(outcome).offeredSlots,
        }),
      );
      const prepareSummary = vi.fn<ArtifactProducer['prepareSummary']>(() =>
        randomUUID(),
      );
      const runtime = new GraphConversationRuntime({
        checkpointer,
        profile: { provider: 'fake', model: 'scripted-v1', profile: 'tools' },
        tools: executor,
        bookingEvidence: createBookingEvidence(transactions, confirmations),
        model: new ScriptedModel(script),
        artifacts: { prepareDraft, prepareSummary },
      });
      const outcome = await runtime.execute({
        version: 1,
        batchId: asking.batchId,
        context: asking.customer,
        messageIds: asking.customer.sourceMessageIds,
        deadlineAt: new Date(Date.now() + 30_000).toISOString(),
      });
      return {
        asking,
        outcome,
        draft: prepareDraft.mock.lastCall?.[1],
        cause: prepareSummary.mock.lastCall?.[1],
      };
    };
  }

  const listOwn = {
    kind: 'proposal',
    proposal: { name: 'listOwnBookings', arguments: {} },
  } as const;
  const proposeChange = (action: CustomerAction) =>
    ({
      kind: 'proposal',
      proposal: { name: 'prepareCustomerAction', arguments: { action } },
    }) as const;

  async function askMove(
    ids: Seed,
    say: ReturnType<typeof dialogue>,
    action: Extract<CustomerAction, { kind: 'RESCHEDULE' }>,
  ) {
    const change = await say('Quiero mover mi turno', proposeChange(action));
    expect(change.outcome.kind).toBe('reply_prepared');
    if (
      change.draft?.kind !== 'ok' ||
      change.draft.tool !== 'prepareCustomerAction'
    )
      throw new Error('No confirmation requested');
    const asked = change.draft.value;
    const quoted = await deliver(ids, change.asking, asked);
    const confirm = () =>
      say(
        YES,
        {
          kind: 'proposal',
          proposal: {
            name: 'rescheduleOwnBooking',
            arguments: {
              bookingId: action.bookingId,
              slot: action.slot,
              confirmationId: asked.confirmationId,
            },
          },
        },
        quoted,
      );
    return { asked, confirm };
  }

  async function confirmNewBooking(ids: Seed, startAt: Date) {
    await database.db.insert(bookingPolicies).values({
      tenantId: ids.tenantId,
      scope: 'TENANT',
      notice: 120,
      bookingLead: 30,
      depositMode: 'DISABLED',
    });
    const selection = await turn(ids, 'Quiero ese horario');
    const held = await tools.execute(
      'createHold',
      {
        slot: {
          serviceId: ids.serviceId,
          resource: { mode: 'SPECIFIC', resourceId: ids.resourceId },
          startAt: startAt.toISOString(),
        },
      },
      selection,
    );
    if (held.kind !== 'ok') throw new Error(JSON.stringify(held.error));
    const {
      booking: { id: bookingId },
      confirmationId,
    } = held.value;
    const quote = await deliver(ids, selection, held.value);
    expect((await snapshot(bookingId)).booking.status).toBe('HOLD');
    expect(await noticesOf(ids)).toEqual([]);
    const confirmation = await turn(ids, YES, quote);
    await expect(
      tools.execute(
        'confirmHoldWithoutDeposit',
        { bookingId, confirmationId },
        confirmation,
      ),
    ).resolves.toMatchObject({
      kind: 'ok',
      value: { bookingId, status: 'CONFIRMED' },
    });
    expect(await noticesOf(ids)).toEqual([{ bookingId, operation: 'CREATE' }]);
    return bookingId;
  }

  it.each(['CANCEL', 'RESCHEDULE'] as const)(
    'requires a separate reply to %s a booking acquired and confirmed by WhatsApp',
    async (kind) => {
      const ids = await seed();
      const startAt = slotAt(3);
      const bookingId = await confirmNewBooking(ids, startAt);
      const destination = slotAt(4);
      const before = await snapshot(bookingId);
      const action =
        kind === 'RESCHEDULE'
          ? move(ids, bookingId, destination)
          : { kind, bookingId };
      const { asking, result } = await prepare(ids, action);
      if (result.kind !== 'ok') throw new Error(JSON.stringify(result.error));
      expect(result.value.summary).toContain(
        kind === 'CANCEL'
          ? 'Está pendiente la cancelación'
          : 'El cambio pendiente es',
      );
      const quoted = await deliver(ids, asking, result.value);
      const input = { bookingId, confirmationId: result.value.confirmationId };
      const execute = (reply: Turn) =>
        action.kind === 'CANCEL'
          ? tools.execute('cancelOwnBooking', input, reply)
          : tools.execute(
              'rescheduleOwnBooking',
              { ...input, slot: action.slot },
              reply,
            );
      await expect(execute(asking)).resolves.toMatchObject({ kind: 'refused' });
      expect(await snapshot(bookingId)).toEqual(before);
      expect(await noticesOf(ids)).toEqual([
        { bookingId, operation: 'CREATE' },
      ]);
      await expect(
        execute(await turn(ids, YES, quoted)),
      ).resolves.toMatchObject({ kind: 'ok' });
      const after = await snapshot(bookingId);
      expect(after.booking.status).toBe(
        kind === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED',
      );
      expect(after.claims).toContainEqual(
        expect.objectContaining({ startAt, status: 'CLOSED' }),
      );
      expect(
        after.claims
          .filter(({ status }) => status === 'ACTIVE')
          .map((claim) => claim.startAt),
      ).toEqual(kind === 'CANCEL' ? [] : [destination]);
      const eventType = kind === 'CANCEL' ? 'CANCELLED' : 'RESCHEDULED';
      const history = await database.db
        .select()
        .from(bookingEvents)
        .where(
          and(
            eq(bookingEvents.bookingId, bookingId),
            eq(bookingEvents.eventType, eventType),
          ),
        );
      expect(history).toHaveLength(1);
      const projected = await noticesOf(ids);
      expect(projected).toHaveLength(2);
      expect(projected).toEqual(
        expect.arrayContaining([
          { bookingId, operation: 'CREATE' },
          { bookingId, operation: kind },
        ]),
      );
    },
  );

  it('moves after listing appointments and offering free slots in earlier turns', async () => {
    const ids = await seed();
    const bookingId = await confirmNewBooking(ids, slotAt(3));
    const say = dialogue(ids);
    const listed = await say('¿Qué turnos tengo?', listOwn);
    expect(listed.draft).toMatchObject({
      kind: 'ok',
      tool: 'listOwnBookings',
      value: { items: [{ id: bookingId }] },
    });
    const date = slotAt(4).toISOString().slice(0, 10);
    const slots = await say('¿Qué horarios tienen?', {
      kind: 'proposal',
      proposal: {
        name: 'findFreeSlots',
        arguments: {
          serviceId: ids.serviceId,
          resource: { mode: 'SPECIFIC', resourceId: ids.resourceId },
          from: date,
          to: date,
        },
      },
    });
    const [slot] = writeCustomerReply(slots.draft ?? null).offeredSlots;
    if (!slot) throw new Error('No slot offered');
    const { confirm } = await askMove(ids, say, {
      kind: 'RESCHEDULE',
      bookingId,
      slot,
    });
    const moved = await confirm();
    expect(moved.outcome.kind).toBe('reply_prepared');
    expect(moved.draft).toMatchObject({
      kind: 'ok',
      tool: 'rescheduleOwnBooking',
    });
    expect((await activeClaim(bookingId))?.startAt.toISOString()).toBe(
      slot.startAt,
    );
  });

  it('routes disabled changes to the team with a specific inbox reason', async () => {
    vi.stubEnv('AGENT_BOOKING_CHANGES_ENABLED', 'false');
    const disabled = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(database)
      .compile();
    try {
      for (const kind of ['CANCEL', 'RESCHEDULE'] as const) {
        const ids = await seed();
        const bookingId = await booking(ids);
        const before = await snapshot(bookingId);
        const say = dialogue(ids, disabled.get(CUSTOMER_TOOL_EXECUTOR));
        await say('¿Qué turnos tengo?', listOwn);
        const action =
          kind === 'CANCEL'
            ? { kind, bookingId }
            : move(ids, bookingId, slotAt(4));
        const result = await say(
          'Quiero cambiar mi turno',
          proposeChange(action),
        );
        expect(result.outcome.kind).toBe('handed_off');
        expect(result.cause).toBe('booking_changes_disabled');
        expect(await snapshot(bookingId)).toEqual(before);
        expect(await noticesOf(ids)).toEqual([]);
      }
    } finally {
      vi.stubEnv('AGENT_BOOKING_CHANGES_ENABLED', 'true');
      await disabled.close();
    }
  });

  it('cancels once, with one notice, and recovers the result under takeover', async () => {
    const ids = await seed();
    const bookingId = await booking(ids);
    const { asked, reply } = await ask(ids, { kind: 'CANCEL', bookingId });
    expect(asked.summary).toContain('cancelación de tu turno de Corte con Ana');
    const input = { bookingId, confirmationId: asked.confirmationId };

    const result = await tools.execute('cancelOwnBooking', input, reply);

    expect(result).toEqual({
      kind: 'ok',
      value: { bookingId, status: 'CANCELLED', financialHandling: 'NONE' },
    });
    await expect(snapshot(bookingId)).resolves.toMatchObject({
      booking: { status: 'CANCELLED' },
      claims: [{ status: 'CLOSED' }],
    });
    // The reply to the customer never leaves: recovery does not depend on it.
    await controls.escalateToHuman({
      ...ids,
      reason: 'REQUESTED',
      summary: 'Prueba',
    });
    await expect(
      tools.recoverMutation!('cancelOwnBooking', input, reply),
    ).resolves.toEqual(result);
    await expect(
      tools.execute('cancelOwnBooking', input, reply),
    ).resolves.toEqual(result);
    expect(await recorded(ids, reply.operationId)).toHaveLength(1);
    expect(await noticesOf(ids)).toEqual([{ bookingId, operation: 'CANCEL' }]);
  });

  it('moves a booking created by WhatsApp and announces it once', async () => {
    const ids = await seed();
    const bookingId = await booking(ids);
    const startAt = slotAt(4);
    const action = move(ids, bookingId, startAt);
    const { asked, reply } = await ask(ids, action);
    const input = {
      bookingId,
      slot: action.slot,
      confirmationId: asked.confirmationId,
    };

    const result = await tools.execute('rescheduleOwnBooking', input, reply);

    expect(result).toMatchObject({
      kind: 'ok',
      value: { booking: { id: bookingId }, supplementalDeposit: null },
    });
    expect((await activeClaim(bookingId))?.startAt).toEqual(startAt);
    await expect(
      tools.recoverMutation!('rescheduleOwnBooking', input, reply),
    ).resolves.toEqual(result);
    expect(await noticesOf(ids)).toEqual([
      { bookingId, operation: 'RESCHEDULE' },
    ]);
  });

  it('keeps the service of a move and the origin intact until confirmed', async () => {
    const ids = await seed();
    const bookingId = await booking(ids);
    const otherServiceId = randomUUID();
    const { tenantId, resourceId } = ids;
    await database.db.insert(services).values({
      id: otherServiceId,
      tenantId,
      name: 'Color',
      price: '20.00',
      duration: 30,
    });
    await database.db
      .insert(serviceResources)
      .values({ tenantId, serviceId: otherServiceId, resourceId });
    const action = move(ids, bookingId, slotAt(4));
    const before = await snapshot(bookingId);

    const other = await prepare(ids, {
      ...action,
      slot: { ...action.slot, serviceId: otherServiceId },
    });
    expect(other.result).toMatchObject({
      kind: 'refused',
      error: { reason: 'service_change_not_allowed' },
    });

    const { result } = await prepare(ids, action);
    if (result.kind !== 'ok') throw new Error('Preparation refused');
    // Origin, destination and price are all in what the customer is asked.
    expect(result.value.summary).toMatch(
      /El cambio pendiente es de Corte con Ana, .+ a Corte con Ana, .+, por \$10$/,
    );
    await expect(snapshot(bookingId)).resolves.toEqual(before);
    expect(await noticesOf(ids)).toEqual([]);
  });

  it('keeps the original slot and announces nothing when the destination is taken', async () => {
    const ids = await seed();
    const bookingId = await booking(ids);
    const startAt = slotAt(4);
    const action = move(ids, bookingId, startAt);
    const say = dialogue(ids);
    await say('¿Qué turnos tengo?', listOwn);
    const { confirm } = await askMove(ids, say, action);
    const before = await snapshot(bookingId);
    // Someone else takes the destination between the question and the answer.
    const otherCustomerId = randomUUID();
    await database.db.insert(customers).values({
      id: otherCustomerId,
      tenantId: ids.tenantId,
      phone: null,
      fullName: null,
    });
    await booking(ids, { startAt, customerId: otherCustomerId });

    const result = await confirm();
    expect(result.outcome.kind).toBe('reply_prepared');
    expect(result.draft).toMatchObject({
      kind: 'refused',
      code: 'conflict',
      reason: 'slot_unavailable',
    });
    expect(writeCustomerReply(result.draft ?? null).text).toContain(
      'Ese horario no está disponible. Tu turno original se mantiene.',
    );
    await expect(snapshot(bookingId)).resolves.toEqual(before);
    expect(await noticesOf(ids)).toEqual([]);
  });

  it('refuses a confirmation whose booking changed', async () => {
    const ids = await seed();
    const bookingId = await booking(ids);
    const stale = await ask(ids, { kind: 'CANCEL', bookingId });
    // Personnel move the booking after the customer was asked.
    await database.db
      .update(slotClaims)
      .set({ status: 'CLOSED', closedAt: new Date() })
      .where(eq(slotClaims.bookingId, bookingId));
    const startAt = slotAt(5);
    await database.db.insert(slotClaims).values({
      tenantId: ids.tenantId,
      bookingId,
      resourceId: ids.resourceId,
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
    });
    await expect(
      tools.execute(
        'cancelOwnBooking',
        { bookingId, confirmationId: stale.asked.confirmationId },
        stale.reply,
      ),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: { reason: 'state_changed' },
    });
    await expect(snapshot(bookingId)).resolves.toMatchObject({
      booking: { status: 'CONFIRMED' },
    });
    expect(await noticesOf(ids)).toEqual([]);
  });

  // Messaging proves the reply, the agent reads it: a "no" drops what is pending.
  it('does not run a change the customer declined', async () => {
    const ids = await seed();
    const bookingId = await booking(ids);
    const before = await snapshot(bookingId);
    const say = dialogue(ids);
    await say('¿Qué turnos tengo?', listOwn);
    const change = await say(
      'Quiero cancelar mi turno',
      proposeChange({ kind: 'CANCEL', bookingId }),
    );
    if (
      change.draft?.kind !== 'ok' ||
      change.draft.tool !== 'prepareCustomerAction'
    )
      throw new Error('No confirmation requested');
    const asked = change.draft.value;
    const quoted = await deliver(ids, change.asking, asked);
    const declined = await say(
      'no, dejalo como está',
      { kind: 'reply', discardPending: true },
      quoted,
    );
    expect(declined.outcome.kind).toBe('reply_prepared');

    const late = await say(
      YES,
      {
        kind: 'proposal',
        proposal: {
          name: 'cancelOwnBooking',
          arguments: { bookingId, confirmationId: asked.confirmationId },
        },
      },
      quoted,
    );
    expect(late.draft).toMatchObject({
      kind: 'refused',
      reason: 'confirmation_not_found',
    });
    await expect(snapshot(bookingId)).resolves.toEqual(before);
    expect(await noticesOf(ids)).toEqual([]);
  });

  it('refuses a fresh change under takeover and a booking of another customer', async () => {
    const ids = await seed();
    const bookingId = await booking(ids);
    const stranger = randomUUID();
    await database.db.insert(customers).values({
      id: stranger,
      tenantId: ids.tenantId,
      phone: null,
      fullName: null,
    });
    const foreign = await booking(ids, {
      customerId: stranger,
      startAt: slotAt(6),
    });
    await expect(
      prepare(ids, { kind: 'CANCEL', bookingId: foreign }),
    ).resolves.toMatchObject({
      result: { kind: 'refused', error: { code: 'not_found' } },
    });

    const { asked, reply } = await ask(ids, { kind: 'CANCEL', bookingId });
    await controls.escalateToHuman({
      ...ids,
      reason: 'REQUESTED',
      summary: 'Prueba',
    });
    await expect(
      tools.execute(
        'cancelOwnBooking',
        { bookingId, confirmationId: asked.confirmationId },
        reply,
      ),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: { reason: 'takeover_active' },
    });
    await expect(snapshot(bookingId)).resolves.toMatchObject({
      booking: { status: 'CONFIRMED' },
    });
    expect(await recorded(ids, reply.operationId)).toEqual([]);
    expect(await noticesOf(ids)).toEqual([]);
  });

  it('never runs a change asked before a takeover, even after the handback', async () => {
    const ids = await seed();
    const bookingId = await booking(ids);
    const { asking, result } = await prepare(ids, {
      kind: 'CANCEL',
      bookingId,
    });
    if (result.kind !== 'ok') throw new Error('Preparation refused');
    const quoted = await deliver(ids, asking, result.value);
    const context = {
      tenantId: ids.tenantId,
      actor: { membershipId: randomUUID() },
    } as unknown as TenantContext;
    await controls.escalateToHuman({
      ...ids,
      reason: 'REQUESTED',
      summary: 'Prueba',
    });
    await controls.handbackConversation(context, ids.conversationId, {
      clearAmbiguity: false,
    });
    const reply = await turn(ids, YES, quoted, 'rev-3');

    await expect(
      tools.execute(
        'cancelOwnBooking',
        { bookingId, confirmationId: result.value.confirmationId },
        reply,
      ),
    ).resolves.toMatchObject({ kind: 'refused' });
    await expect(snapshot(bookingId)).resolves.toMatchObject({
      booking: { status: 'CONFIRMED' },
    });
    expect(await noticesOf(ids)).toEqual([]);
  });
  it('requires accepting a late cancellation and leaves the deposit to personnel', async () => {
    const ids = await seed();
    const bookingId = await booking(ids, {
      startAt: new Date(Date.now() + 2 * HOUR),
      noticeSnapshot: 24 * 60,
      requiredDeposit: '5.00',
    });
    const first = await ask(ids, { kind: 'CANCEL', bookingId });
    expect(first.asked.lateConsequence?.notice).toContain('24 horas');
    await expect(
      tools.execute(
        'cancelOwnBooking',
        { bookingId, confirmationId: first.asked.confirmationId },
        first.reply,
      ),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: { reason: 'late_change_requires_acceptance' },
    });

    const { asked, reply } = await ask(ids, { kind: 'CANCEL', bookingId });
    await expect(
      tools.execute(
        'cancelOwnBooking',
        {
          bookingId,
          confirmationId: asked.confirmationId,
          lateAcceptanceId: asked.lateConsequence!.acceptanceId,
        },
        reply,
      ),
    ).resolves.toMatchObject({
      kind: 'ok',
      value: { financialHandling: 'PERSONNEL_REQUIRED' },
    });
    expect(await noticesOf(ids)).toEqual([{ bookingId, operation: 'CANCEL' }]);
  });

  it('requires explicit acceptance of a late move before releasing the original slot', async () => {
    const ids = await seed();
    const bookingId = await booking(ids, {
      startAt: new Date(Date.now() + 2 * HOUR),
      noticeSnapshot: 24 * 60,
    });
    const before = await snapshot(bookingId);
    const action = move(ids, bookingId, slotAt(4));
    const say = dialogue(ids);
    await say('¿Qué turnos tengo?', listOwn);
    const { asked, confirm } = await askMove(ids, say, action);
    expect(asked.lateConsequence?.notice).toContain('24 horas');
    const rejected = await confirm();
    expect(rejected.outcome.kind).toBe('reply_prepared');
    expect(rejected.draft).toMatchObject({
      kind: 'refused',
      code: 'conflict',
      reason: 'late_change_requires_acceptance',
    });
    expect(writeCustomerReply(rejected.draft ?? null).text).toMatch(
      /fuera de término.*No hice ningún cambio/,
    );
    // The owner also refuses a call that bypasses the dialogue guard.
    const result = await tools.execute(
      'rescheduleOwnBooking',
      {
        bookingId,
        slot: action.slot,
        confirmationId: asked.confirmationId,
      },
      rejected.asking,
    );
    expect(result).toMatchObject({
      kind: 'refused',
      error: {
        code: 'rule_violation',
        reason: 'late_change_requires_acceptance',
      },
    });
    expect(await snapshot(bookingId)).toEqual(before);
    expect(await noticesOf(ids)).toEqual([]);
  });

  it('never moves a booking with a deposit, and announces no unchanged one', async () => {
    const ids = await seed();
    const withDeposit = await booking(ids, { requiredDeposit: '5.00' });
    const original = await snapshot(withDeposit);
    const say = dialogue(ids);
    await say('¿Qué turnos tengo?', listOwn);
    const result = await say(
      'Quiero mover mi turno',
      proposeChange(move(ids, withDeposit, slotAt(4))),
    );
    expect(result.outcome.kind).toBe('reply_prepared');
    expect(result.draft).toMatchObject({
      kind: 'refused',
      code: 'rule_violation',
      reason: 'deposit_required',
    });
    expect(writeCustomerReply(result.draft ?? null).text).toMatch(
      /seña.*Tu turno original se mantiene/,
    );
    expect(await snapshot(withDeposit)).toEqual(original);

    const startAt = slotAt(5);
    const bookingId = await booking(ids, { startAt });
    const action = move(ids, bookingId, startAt);
    const { asked, reply } = await ask(ids, action);
    const before = await snapshot(bookingId);
    await expect(
      tools.execute(
        'rescheduleOwnBooking',
        { bookingId, slot: action.slot, confirmationId: asked.confirmationId },
        reply,
      ),
    ).resolves.toMatchObject({ kind: 'ok' });
    await expect(snapshot(bookingId)).resolves.toEqual(before);
    expect(await noticesOf(ids)).toEqual([]);
  });

  it('withdraws a HOLD without announcing a cancellation', async () => {
    const ids = await seed();
    const bookingId = await booking(ids, { status: 'HOLD' });
    const { asked, reply } = await ask(ids, { kind: 'CANCEL', bookingId });

    await expect(
      tools.execute(
        'cancelOwnBooking',
        { bookingId, confirmationId: asked.confirmationId },
        reply,
      ),
    ).resolves.toMatchObject({ kind: 'ok' });

    await expect(snapshot(bookingId)).resolves.toMatchObject({
      claims: [{ status: 'CLOSED' }],
    });
    expect(await noticesOf(ids)).toEqual([]);
  });
});
