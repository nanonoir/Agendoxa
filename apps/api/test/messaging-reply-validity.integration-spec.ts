// Validity of a prepared offer or confirmation, end to end on PostgreSQL
// (BR-AGT-12, #355): the artifact store captures what the reply depends on, the
// orchestration copies it to the dispatch, and the real verifier asks the real
// Booking owners just before the send. No provider, model or job runs.

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  availabilityCalendars,
  availabilityRules,
  bookingPolicies,
  bookings,
  channelConnections,
  channelExternalIdentities,
  conversationArtifacts,
  conversationBatches,
  conversationConfirmations,
  conversations,
  createDatabase,
  customers,
  messages,
  outboundDispatches,
  resources,
  serviceResources,
  services,
  slotClaims,
  tenants,
} from '@agendoxa/database';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import type { ConversationBatch } from '../src/modules/agent/conversation-runtime.js';
import type { ReplyDraft } from '../src/modules/agent/runtime/conversation-graph.js';
import type {
  DraftToolOutcome,
  SlotSelection,
} from '../src/modules/agent/tools/index.js';
import {
  AVAILABILITY_READER,
  type AvailabilityReader,
} from '../src/modules/bookings/contracts/availability-reader.js';
import {
  OWN_BOOKINGS_READER,
  type OwnBookingsReader,
} from '../src/modules/bookings/contracts/own-bookings.js';
import { DrizzleReplyQueueRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-reply-queue.repository.js';
import {
  readWahaPacingConfig,
  WahaReplyPacingPolicy,
} from '../src/modules/messaging/adapters/out/waha/waha-reply-pacing.policy.js';
import {
  MESSAGING_INTAKE_REPOSITORY,
  type MessagingIntakeRepository,
} from '../src/modules/messaging/application/ports/messaging-intake.repository.js';
import type { ReplyValidityVerifier } from '../src/modules/messaging/application/ports/reply-validity.port.js';
import { ConversationConfirmationService } from '../src/modules/messaging/application/use-cases/conversation-confirmation.service.js';
import { HandoffControlsService } from '../src/modules/messaging/application/use-cases/handoff-controls.service.js';
import { OutboundDispatchService } from '../src/modules/messaging/application/use-cases/outbound-dispatch.service.js';
import { ReplyPacingService } from '../src/modules/messaging/application/use-cases/reply-pacing.service.js';
import { SendPacingService } from '../src/modules/messaging/application/use-cases/send-pacing.service.js';
import type { ConfirmationAction } from '../src/modules/messaging/contracts/confirmation-reply.js';
import {
  createScheduledAction,
  type SchedulerPort,
} from '../src/platform/jobs/index.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import {
  ConversationOrchestrationService,
  DRAFT_TEXT_RESOLVER,
  type MessagingArtifactStore,
} from '../src/workflows/messaging/conversation-orchestration.service.js';
import { createReplyValidityVerifier } from '../src/workflows/messaging/reply-validity.verifier.js';
import type { OperationNoticeConnector } from '../src/workflows/notifications/operation-notice-connector.js';
import { FakeMessagingTransportDouble } from './doubles/messaging-transport.double.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}
const databaseName = `agendoxa_msg_valid_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrations = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);

const business = randomUUID();
const cut = randomUUID();
const ana = randomUUID();
const bruno = randomUUID();
const stranger = randomUUID();
// A Monday. Buenos Aires is UTC-3: open 09:00-17:00 is 12:00Z-20:00Z.
const at = (time: string) => new Date(`2031-06-09T${time}:00Z`);
const NOW = at('11:30');

interface Chat {
  readonly batch: ConversationBatch;
  readonly requesterId: string;
}

type Change = (chat: Chat) => Promise<unknown> | void;

describe('validity of prepared replies (PostgreSQL 18)', () => {
  const admin = createDatabase(testUrl);
  const connection = createDatabase(isolatedUrl.toString());
  const { db } = connection;
  let created = false;
  let app: TestingModule | undefined;
  let transactions: TransactionRunner;
  let store: MessagingArtifactStore;
  let confirmations: ConversationConfirmationService;
  let transport: FakeMessagingTransportDouble;
  let outbound: OutboundDispatchService;
  let sendPacing: SendPacingService;
  let verifier: ReplyValidityVerifier;
  let orchestrate: (
    runBatch: (batch: ConversationBatch) => ReturnType<typeof prepare>,
  ) => ConversationOrchestrationService;

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await migrate(db, { migrationsFolder: migrations });
    await seed();
    app = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(connection)
      .compile();
    const get = <T>(token: string | symbol | (abstract new () => T)) =>
      app!.get<T>(token as symbol, { strict: false });
    transactions = get<TransactionRunner>(TRANSACTION_RUNNER);
    store = get<MessagingArtifactStore>(DRAFT_TEXT_RESOLVER);
    confirmations = app.get(ConversationConfirmationService, {
      strict: false,
    });
    const controls = app.get(HandoffControlsService, { strict: false });
    verifier = createReplyValidityVerifier(
      controls,
      get<AvailabilityReader>(AVAILABILITY_READER),
      get<OwnBookingsReader>(OWN_BOOKINGS_READER),
    );
    const intake = get<MessagingIntakeRepository>(MESSAGING_INTAKE_REPOSITORY);
    const scheduler: SchedulerPort = {
      enqueue: () =>
        Promise.resolve({ kind: 'scheduled', jobId: randomUUID() }),
      cancel: () => Promise.reject(new Error('unexpected cancel')),
    };
    const queue = new DrizzleReplyQueueRepository(db);
    const policy = new WahaReplyPacingPolicy(
      readWahaPacingConfig({}),
      () => 0.5,
    );
    const pacing = new ReplyPacingService(
      transactions,
      intake,
      queue,
      scheduler,
      policy,
    );
    sendPacing = new SendPacingService(
      transactions,
      intake,
      queue,
      scheduler,
      policy,
      pacing,
    );
    transport = new FakeMessagingTransportDouble();
    outbound = new OutboundDispatchService(
      transactions,
      intake,
      scheduler,
      transport,
      undefined,
      null,
      sendPacing,
    );
    orchestrate = (runBatch) =>
      new ConversationOrchestrationService(
        null,
        transactions,
        intake,
        scheduler,
        { runBatch },
        outbound,
        controls,
        store,
        confirmations,
        {
          projectPending: () => Promise.resolve(),
        } as unknown as OperationNoticeConnector,
        undefined,
        undefined,
        null,
        pacing,
        sendPacing,
      );
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    try {
      await app?.close();
      await connection.close();
    } finally {
      try {
        if (created)
          await admin.pool.query(
            `DROP DATABASE "${databaseName}" WITH (FORCE)`,
          );
      } finally {
        await admin.close();
      }
    }
  });

  beforeEach(async () => {
    await connection.pool.query(
      'TRUNCATE channel_connections, bookings CASCADE',
    );
    vi.setSystemTime(NOW);
    sendPacing.useValidityVerifier(verifier);
    transport.recordedSends.length = 0;
  });

  async function seed() {
    await db.insert(tenants).values({
      id: business,
      name: 'Negocio ficticio',
      slug: 'validity',
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      aiEnabled: true,
    });
    await db.insert(customers).values({ id: stranger, tenantId: business });
    await db.insert(services).values({
      id: cut,
      tenantId: business,
      name: 'Corte',
      duration: 30,
      price: '7500.00',
    });
    await db.insert(resources).values(
      [
        { id: ana, name: 'Ana' },
        { id: bruno, name: 'Bruno' },
      ].map((row) => ({
        ...row,
        tenantId: business,
        kind: 'PROFESSIONAL' as const,
      })),
    );
    await db.insert(serviceResources).values(
      [ana, bruno].map((resourceId) => ({
        tenantId: business,
        serviceId: cut,
        resourceId,
      })),
    );
    await db
      .insert(bookingPolicies)
      .values({ tenantId: business, scope: 'TENANT', bookingLead: 45 });
    const calendarId = randomUUID();
    await db
      .insert(availabilityCalendars)
      .values({ id: calendarId, tenantId: business, scope: 'TENANT' });
    await db.insert(availabilityRules).values({
      tenantId: business,
      calendarId,
      weekday: 1,
      startTime: '09:00',
      endTime: '17:00',
    });
  }

  /** A connected chat whose customer has just written one message. */
  async function openChat(): Promise<Chat> {
    const [connectionId, identityId, conversationId, requesterId, batchId] =
      Array.from({ length: 5 }, () => randomUUID()) as [
        string,
        string,
        string,
        string,
        string,
      ];
    const messageId = randomUUID();
    const keys = { tenantId: business, connectionId };
    await db.insert(customers).values({ id: requesterId, tenantId: business });
    await db.insert(channelConnections).values({
      id: connectionId,
      tenantId: business,
      label: 'Linea de prueba',
      providerInstanceKey: connectionId,
      phoneNumber: `+549${Math.floor(Math.random() * 1e10)}`,
      scopeKind: 'GENERAL',
      connectionStatus: 'CONNECTED',
      webhookCredentialRef: connectionId,
    });
    await db.insert(channelExternalIdentities).values({
      ...keys,
      id: identityId,
      externalSenderId: 'sender@lid',
      customerId: requesterId,
    });
    await db.insert(conversations).values({
      ...keys,
      id: conversationId,
      externalIdentityId: identityId,
      externalSenderId: 'sender@lid',
      customerId: requesterId,
      inboundGeneration: 1,
      lastMessageAt: NOW,
    });
    await db.insert(conversationBatches).values({
      ...keys,
      id: batchId,
      conversationId,
      inboundGeneration: 1,
      controlRevision: 'rev-1',
      messageIds: [messageId],
      createdAt: NOW,
    });
    await db.insert(messages).values({
      ...keys,
      id: messageId,
      conversationId,
      batchId,
      direction: 'INBOUND',
      authorKind: 'CUSTOMER',
      technicalOrigin: 'customer_inbound',
      authorshipEvidence: 'customer_inbound_signal',
      contentKind: 'TEXT',
      body: 'synthetic',
      receivedAt: NOW,
      timelinessInstant: NOW,
      timelinessBasis: 'RECEIVED_AT',
      occurredAt: NOW,
      eligibleForAi: true,
    });
    return {
      requesterId,
      batch: {
        version: 1,
        batchId,
        messageIds: [messageId],
        deadlineAt: new Date(NOW.getTime() + 30_000).toISOString(),
        context: {
          tenantId: business,
          connectionId,
          conversationId,
          requesterId,
          sourceMessageIds: [messageId],
          controlRevision: 'rev-1',
        },
      },
    };
  }

  async function book(
    customerId: string,
    resourceId: string,
    start: string,
    end: string,
    status: 'HOLD' | 'CONFIRMED' = 'CONFIRMED',
  ): Promise<string> {
    const id = randomUUID();
    await db.insert(bookings).values({
      id,
      tenantId: business,
      customerId,
      serviceId: cut,
      status,
      origin: 'WHATSAPP',
      agreedPrice: '7500.00',
      noticeSnapshot: 0,
      collectionModeSnapshot: 'ALL_PROFESSIONAL',
      holdExpiresAt: status === 'HOLD' ? at('11:40') : null,
    });
    await db.insert(slotClaims).values({
      tenantId: business,
      bookingId: id,
      resourceId,
      startAt: at(start),
      endAt: at(end),
    });
    return id;
  }

  const slotOf = (
    start: string,
    resourceId: string | null = ana,
  ): SlotSelection => ({
    serviceId: cut,
    resource: resourceId ? { mode: 'SPECIFIC', resourceId } : { mode: 'ANY' },
    startAt: at(start).toISOString(),
  });

  /** What the runtime does with the tool outcome of the turn. */
  async function prepare(
    batch: ConversationBatch,
    toolOutcome: DraftToolOutcome | null,
    draft?: ReplyDraft,
  ) {
    const stored = await store.prepareDraft(batch, toolOutcome, draft);
    return {
      kind: 'reply_prepared' as const,
      draftId: stored!.id,
      sourceMessageIds: [...batch.context.sourceMessageIds],
    };
  }

  const claimAction = (batch: ConversationBatch) =>
    createScheduledAction({
      tenantId: business,
      kind: 'conversation.batch-ready.v1',
      targetId: batch.batchId,
      generation: '1',
      dueAt: NOW.toISOString(),
    });

  const dispatchOf = async ({ batch }: Chat) =>
    (
      await db
        .select()
        .from(outboundDispatches)
        .where(eq(outboundDispatches.batchId, batch.batchId))
    )[0]!;

  const offerOutcome = (...slots: SlotSelection[]): DraftToolOutcome => ({
    kind: 'ok',
    tool: 'findFreeSlots',
    value: {
      items: slots.map((selection) => ({
        selection,
        endAt: new Date(
          Date.parse(selection.startAt) + 30 * 60_000,
        ).toISOString(),
        price: '7500.00',
      })),
    },
  });

  /** Issues the challenge as Booking does, then prepares its question. */
  async function askConfirmation(
    chat: Chat,
    action: ConfirmationAction,
  ): Promise<string> {
    const confirmationId = randomUUID();
    const { batch, requesterId } = chat;
    await orchestrate(async (claimed) => {
      const issued = await transactions.runInTenant(business, (scope) =>
        confirmations.issueInScope(scope, {
          tenantId: business,
          connectionId: batch.context.connectionId,
          conversationId: batch.context.conversationId,
          requesterId,
          batchId: batch.batchId,
          confirmationId,
          action,
          termsFingerprint: 'a'.repeat(64),
          expiresAt: at('11:40'),
        }),
      );
      expect(issued).toBe('issued');
      return prepare(claimed, {
        kind: 'ok',
        tool: 'prepareCustomerAction',
        value: { confirmationId, summary: 'Cambiar tu turno' },
      });
    }).handleBatchReady(claimAction(batch));
    return confirmationId;
  }

  /** The send, five minutes after the reply was prepared unless told so. */
  async function send(chat: Chat, now = at('11:35')) {
    vi.setSystemTime(now);
    return outbound.executeDispatch(business, (await dispatchOf(chat)).id);
  }

  async function expectSent(chat: Chat, sent: boolean, now?: Date) {
    await send(chat, now);
    expect(transport.recordedSends).toHaveLength(sent ? 1 : 0);
    expect(await dispatchOf(chat)).toMatchObject(
      sent
        ? { dispatchStatus: 'ACCEPTED', suppressionReason: null }
        : { dispatchStatus: 'SUPPRESSED', suppressionReason: 'offer_expired' },
    );
  }

  describe('offers', () => {
    async function offer(...slots: SlotSelection[]): Promise<Chat> {
      const chat = await openChat();
      await orchestrate((batch) =>
        prepare(batch, offerOutcome(...slots), { offer: slots }),
      ).handleBatchReady(claimAction(chat.batch));
      return chat;
    }

    it('carries the offered slots from the draft to the dispatch', async () => {
      const slots = [slotOf('13:00'), slotOf('14:00', bruno)];
      const chat = await offer(...slots);
      expect(await dispatchOf(chat)).toMatchObject({
        replyPurpose: 'OFFER',
        validityRef: { kind: 'offer', slots },
      });
    });

    it.each<[string, SlotSelection[], Change, boolean, Date?]>([
      ['still free', [slotOf('13:00')], () => {}, true],
      [
        'one of them taken',
        [slotOf('13:00'), slotOf('14:00')],
        () => book(stranger, ana, '14:00', '14:30'),
        false,
      ],
      [
        'taken for the offered professional only',
        [slotOf('13:00', bruno)],
        () => book(stranger, ana, '13:00', '13:30'),
        true,
      ],
      [
        'now inside the lead time',
        [slotOf('12:15')],
        () => {},
        false,
        at('11:31'),
      ],
    ])('%s', async (_case, slots, change, sent, now) => {
      const chat = await offer(...slots);
      await change(chat);
      await expectSent(chat, sent, now);
    });

    it('keeps the reply unsent when the read fails', async () => {
      const chat = await offer(slotOf('13:00'));
      const down: TransactionRunner = {
        runInTenant: () => Promise.reject(new Error('database down')),
      };
      const unused = {} as never;
      sendPacing.useValidityVerifier(
        createReplyValidityVerifier(
          new HandoffControlsService(
            down,
            unused,
            unused,
            unused,
            unused,
            unused,
          ),
          app!.get<AvailabilityReader>(AVAILABILITY_READER, { strict: false }),
          app!.get<OwnBookingsReader>(OWN_BOOKINGS_READER, { strict: false }),
        ),
      );
      await expect(send(chat)).rejects.toThrow(
        'Reply validity could not be read',
      );
      expect(transport.recordedSends).toEqual([]);
      expect(await dispatchOf(chat)).toMatchObject({
        dispatchStatus: 'PENDING_SEND',
      });

      // Nothing was decided: the next attempt reads again and sends.
      sendPacing.useValidityVerifier(verifier);
      await expectSent(chat, true);
    });
  });

  describe('confirmations', () => {
    async function confirmHold() {
      const chat = await openChat();
      const bookingId = await book(
        chat.requesterId,
        ana,
        '13:00',
        '13:30',
        'HOLD',
      );
      const confirmationId = await askConfirmation(chat, {
        command: 'confirmHoldWithoutDeposit',
        bookingId,
      });
      const confirmation = eq(
        conversationConfirmations.confirmationId,
        confirmationId,
      );
      return { chat, bookingId, confirmationId, confirmation };
    }

    it('carries the confirmation from the draft to the dispatch', async () => {
      const { chat, confirmationId } = await confirmHold();
      expect(await dispatchOf(chat)).toMatchObject({
        replyPurpose: 'CONFIRMATION',
        validityRef: { kind: 'confirmation', confirmationId },
      });
      await expectSent(chat, true);
    });

    it('never asks to confirm a hold that expired', async () => {
      const { chat, bookingId } = await confirmHold();
      await db
        .update(slotClaims)
        .set({ status: 'CLOSED', closedAt: at('11:34') })
        .where(eq(slotClaims.bookingId, bookingId));
      await db
        .update(bookings)
        .set({ status: 'CANCELLED' })
        .where(eq(bookings.id, bookingId));
      await expectSent(chat, false);
    });

    it('never asks again about a hold already confirmed', async () => {
      const { chat, bookingId } = await confirmHold();
      await db
        .update(bookings)
        .set({ status: 'CONFIRMED' })
        .where(eq(bookings.id, bookingId));
      await expectSent(chat, false);
    });

    it('never shows an expired confirmation', async () => {
      const { chat } = await confirmHold();
      await expectSent(chat, false, at('11:41'));
    });

    it.each(['answered', 'replaced'])(
      'never shows a resolved confirmation: %s',
      async (resolution) => {
        const { chat, confirmation } = await confirmHold();
        await db
          .update(conversationConfirmations)
          .set(
            resolution === 'answered'
              ? {
                  consumedAt: at('11:34'),
                  consumedOperationId: randomUUID(),
                  consumedMessageId: chat.batch.messageIds[0],
                }
              : { supersededAt: at('11:34') },
          )
          .where(confirmation);
        await expectSent(chat, false);
      },
    );

    // The customer's booking is with Ana, 13:00 to 13:30.
    it.each<[string, SlotSelection, Change, boolean, Date?]>([
      [
        'the same professional, overlapping it',
        slotOf('13:15'),
        () => {},
        true,
      ],
      [
        'the same professional, when another customer took the rest',
        slotOf('13:15'),
        () => book(stranger, ana, '13:30', '14:00'),
        false,
      ],
      [
        'the same professional, over the private rest of its own time',
        slotOf('13:15'),
        async ({ requesterId }) => {
          const [own] = await db
            .select()
            .from(bookings)
            .where(eq(bookings.customerId, requesterId));
          await db.insert(slotClaims).values({
            tenantId: business,
            bookingId: own!.id,
            resourceId: ana,
            kind: 'PRIVATE_REMAINDER',
            startAt: at('13:30'),
            endAt: at('14:00'),
          });
        },
        false,
      ],
      [
        'another professional who is free',
        slotOf('13:00', bruno),
        () => {},
        true,
      ],
      [
        'another professional who is busy then',
        slotOf('13:00', bruno),
        () => book(stranger, bruno, '13:00', '13:30'),
        false,
      ],
      [
        'the same professional, now inside the lead time',
        slotOf('12:45'),
        () => {},
        false,
        at('11:39'),
      ],
    ])(
      'checks a reschedule with %s',
      async (_case, slot, change, sent, now) => {
        const chat = await openChat();
        const bookingId = await book(chat.requesterId, ana, '13:00', '13:30');
        const lead = _case.includes('lead time');
        if (lead) {
          await db.update(bookingPolicies).set({ bookingLead: 70 });
        }
        try {
          await askConfirmation(chat, {
            command: 'rescheduleOwnBooking',
            bookingId,
            slot,
          });
          await change(chat);
          await expectSent(chat, sent, now);
        } finally {
          if (lead) await db.update(bookingPolicies).set({ bookingLead: 45 });
        }
      },
    );
  });

  describe('purpose of the other replies', () => {
    const cancelled: DraftToolOutcome = {
      kind: 'ok',
      tool: 'cancelOwnBooking',
      value: {
        bookingId: randomUUID(),
        status: 'CANCELLED',
        financialHandling: 'NONE',
      },
    };
    const refused: DraftToolOutcome = {
      kind: 'refused',
      tool: 'createHold',
      code: 'conflict',
      reason: 'slot_unavailable',
    };

    it.each<[string, DraftToolOutcome | null, string]>([
      ['a completed command', cancelled, 'RESULT'],
      ['a refused command', refused, 'CONVERSATIONAL'],
      ['a question', null, 'CONVERSATIONAL'],
    ])(
      'keeps the purpose of %s when the run is recovered',
      async (_case, outcome, purpose) => {
        const chat = await openChat();
        // The first run stored its draft and died before the dispatch.
        await prepare(chat.batch, outcome);
        const runBatch = vi.fn();
        await orchestrate(runBatch).handleBatchReady(claimAction(chat.batch));

        expect(runBatch).not.toHaveBeenCalled();
        expect((await dispatchOf(chat)).replyPurpose).toBe(purpose);

        // A newer message replaces everything but the report of a command.
        await db
          .update(conversations)
          .set({ inboundGeneration: 2 })
          .where(eq(conversations.id, chat.batch.context.conversationId));
        await send(chat);
        expect((await dispatchOf(chat)).dispatchStatus).toBe(
          purpose === 'RESULT' ? 'ACCEPTED' : 'SUPPRESSED',
        );
      },
    );

    it('does not affirm a draft stored before paced sends', async () => {
      const chat = await openChat();
      await prepare(chat.batch, offerOutcome(slotOf('13:00')), {
        offer: [slotOf('13:00')],
      });
      await db
        .update(conversationArtifacts)
        .set({ replyPurpose: null, validity: null });
      await orchestrate(vi.fn()).handleBatchReady(claimAction(chat.batch));
      await send(chat);

      expect(transport.recordedSends).toEqual([]);
      expect(await dispatchOf(chat)).toMatchObject({
        dispatchStatus: 'SUPPRESSED',
        suppressionReason: 'unverified_legacy',
      });
    });
  });
});
