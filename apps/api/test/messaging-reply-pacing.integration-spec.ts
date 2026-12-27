// Real PostgreSQL suite for the reply queue (delivery B1, #355): admission
// before generation, concurrency, rollback, lost jobs and restart at each
// boundary, takeover, restriction, urgency and tenant isolation. The clock and
// randomness are injected and the scheduler is driven by the test; no provider
// or model is called.

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Logger } from '@nestjs/common';
import {
  bookings,
  channelConnections,
  channelExternalIdentities,
  connectionPacing,
  connectionReplyActivity,
  connectionReplyContacts,
  conversationAdmissions,
  conversationArtifacts,
  conversationBatches,
  conversationConfirmations,
  conversationReplyWaits,
  conversations,
  createDatabase,
  customers,
  type DatabaseConnection,
  messages,
  outboundDispatches,
  roles,
  services,
  tenantMemberships,
  tenants,
  users,
} from '@agendoxa/database';
import { and, asc, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { DrizzleBookingReadRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-read-repository.js';
import { DrizzleChannelConnectionRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-channel-connection.repository.js';
import { DrizzleMessagingAuditWriter } from '../src/modules/messaging/adapters/out/persistence/drizzle-messaging-audit.writer.js';
import { DrizzleMessagingIntakeRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-messaging-intake.repository.js';
import { DrizzleReplyQueueRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-reply-queue.repository.js';
import {
  readWahaPacingConfig,
  WahaReplyPacingPolicy,
} from '../src/modules/messaging/adapters/out/waha/waha-reply-pacing.policy.js';
import { ConnectionObservationService } from '../src/modules/messaging/application/use-cases/connection-observation.service.js';
import { HandoffControlsService } from '../src/modules/messaging/application/use-cases/handoff-controls.service.js';
import { OutboundDispatchService } from '../src/modules/messaging/application/use-cases/outbound-dispatch.service.js';
import { SendPacingService } from '../src/modules/messaging/application/use-cases/send-pacing.service.js';
import { DrizzleConversationsQueryRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversations-query.repository.js';
import type { MessagingPresencePort } from '../src/modules/messaging/application/ports/messaging-presence.port.js';
import type {
  MessagingTransportPort,
  SendOutcome,
  SendTextCommand,
} from '../src/modules/messaging/application/ports/messaging-transport.port.js';
import type {
  ReplyPurpose,
  ReplyValidity,
} from '../src/modules/messaging/contracts/reply-validity.js';
import type { ConversationBatch } from '../src/modules/agent/conversation-runtime.js';
import { MessagingWorkerService } from '../src/modules/messaging/application/use-cases/messaging-worker.service.js';
import { ReplyPacingService } from '../src/modules/messaging/application/use-cases/reply-pacing.service.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  createScheduledAction,
  type ScheduledAction,
} from '../src/platform/jobs/index.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import {
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
} from '../src/platform/jobs/pg-boss-config.js';
import { PgBossSchedulerAdapter } from '../src/platform/jobs/pg-boss-scheduler.adapter.js';
import { PgBossWorkerService } from '../src/platform/jobs/pg-boss-worker.service.js';
import { DrizzleTransactionRunner } from '../src/platform/transactions/drizzle-transaction-runner.js';
import { ConversationOrchestrationService } from '../src/workflows/messaging/conversation-orchestration.service.js';
import { ReplyPacingCoordinator } from '../src/workflows/messaging/reply-pacing.coordinator.js';
import { FakeMessagingTransportDouble } from './doubles/messaging-transport.double.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_msg_b_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrations = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);

const T0 = Date.parse('2026-01-10T12:00:00.000Z');
const tenantA = randomUUID();
const tenantB = randomUUID();
const membershipA = randomUUID();

interface Line {
  readonly tenantId: string;
  readonly connectionId: string;
}

interface Chat extends Line {
  readonly conversationId: string;
  readonly identityId: string;
  readonly customerId: string;
  readonly name: string;
}

/** The shared double, with the outcome of each send decided by the test. */
class ScriptedTransport extends FakeMessagingTransportDouble {
  constructor(private readonly onSend: MessagingTransportPort['sendText']) {
    super();
  }

  override sendText(command: SendTextCommand): Promise<SendOutcome> {
    return this.onSend(command);
  }
}

// Each case drives many durable transactions against a real database, which
// exceeds the default 5 s when the suites run in parallel.
const SUITE_TIMEOUT_MS = 30_000;

describe(
  'messaging reply queue (PostgreSQL 18)',
  { timeout: SUITE_TIMEOUT_MS },
  () => {
    const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
    let database: DatabaseConnection;
    let created = false;
    let runner: DrizzleTransactionRunner;
    let intake: DrizzleMessagingIntakeRepository;
    let queue: DrizzleReplyQueueRepository;

    let clock = T0;
    const now = () => new Date(clock);
    const seconds = () => (clock - T0) / 1000;
    let jobs: ScheduledAction[] = [];
    let starts: Array<{ name: string; at: number }> = [];
    let chats = new Map<string, Chat>();
    let holds = new Map<string, Date>();
    let failKind: string | null = null;

    const scheduler = {
      enqueue: (_scope: unknown, action: ScheduledAction) => {
        if (action.kind === failKind) return Promise.reject(new Error('boom'));
        jobs.push(action);
        return Promise.resolve({ kind: 'scheduled', jobId: randomUUID() });
      },
      cancel: () => Promise.resolve(),
    } as never;

    let pacing: ReplyPacingService;
    let worker: MessagingWorkerService;
    let unpacedWorker: MessagingWorkerService;
    let orchestration: ConversationOrchestrationService;
    let coordinator: ReplyPacingCoordinator;
    let observations: ConnectionObservationService;
    let controls: HandoffControlsService;
    let outbound: OutboundDispatchService;
    let sendPacing: SendPacingService;

    // Paced sends (B2). The runtime fails by default, so queue cases never send.
    interface Reply {
      text: string;
      purpose?: ReplyPurpose | null;
      validity?: ReplyValidity | null;
      /** Time spent generating, and what happens meanwhile. */
      during?: (batch: ConversationBatch) => Promise<void>;
    }
    const purposeOf = ({ purpose, validity }: Reply): ReplyPurpose | null => {
      if (purpose !== undefined) return purpose;
      if (!validity) return 'CONVERSATIONAL';
      return validity.kind === 'offer' ? 'OFFER' : 'CONFIRMATION';
    };
    let reply: Reply | null = null;
    let lastReply: Reply | null = null;
    let sends: Array<{ name: string; at: number; text: string }> = [];
    let outcomes: SendOutcome[] = [];
    let signals: string[] = [];
    /** Holds back the next typing renewals until it settles. */
    let typingGate: Promise<void> | null = null;
    let presence: MessagingPresencePort | null = null;
    let verdict: boolean | null = null;

    function fakePresence(): MessagingPresencePort {
      const record = (signal: string) => async () => {
        if (signal === 'start' && typingGate) await typingGate;
        signals.push(signal);
        return { kind: 'applied' as const };
      };
      return {
        capabilities: {} as never,
        markRead: record('read'),
        startTyping: record('start'),
        stopTyping: record('stop'),
      };
    }

    /** A fresh set of services, as after an API restart. */
    function boot() {
      runner = new DrizzleTransactionRunner(
        database.pool,
        new DrizzleTenantGuard(),
      );
      intake = new DrizzleMessagingIntakeRepository(database.db);
      queue = new DrizzleReplyQueueRepository(database.db);
      const connections = new DrizzleChannelConnectionRepository(database.db);
      const audit = new DrizzleMessagingAuditWriter();
      pacing = new ReplyPacingService(
        runner,
        intake,
        queue,
        scheduler,
        new WahaReplyPacingPolicy(readWahaPacingConfig({}), () => 0.5),
        now,
      );
      const policy = new WahaReplyPacingPolicy(
        readWahaPacingConfig({}),
        () => 0.5,
      );
      sendPacing = new SendPacingService(
        runner,
        intake,
        queue,
        scheduler,
        policy,
        pacing,
        now,
      );
      if (verdict !== null) {
        sendPacing.useValidityVerifier(() => Promise.resolve(verdict === true));
      }
      outbound = new OutboundDispatchService(
        runner,
        intake,
        scheduler,
        new ScriptedTransport((command) => {
          sends.push({
            name: chats.get(command.conversationId)!.name,
            at: seconds(),
            text: command.text,
          });
          signals.push('send');
          return Promise.resolve(
            outcomes.shift() ?? {
              kind: 'accepted',
              providerMessageId: randomUUID(),
              correlationRef: command.correlationRef,
              acceptedAt: now().toISOString(),
            },
          );
        }),
        now,
        null,
        sendPacing,
        presence,
      );
      worker = new MessagingWorkerService(
        null,
        runner,
        intake,
        scheduler,
        outbound,
        audit,
        now,
        null,
        null,
        null,
        pacing,
        sendPacing,
      );
      unpacedWorker = new MessagingWorkerService(
        null,
        runner,
        intake,
        scheduler,
        outbound,
        audit,
        now,
      );
      orchestration = new ConversationOrchestrationService(
        null,
        runner,
        intake,
        scheduler,
        {
          runBatch: async (batch: ConversationBatch) => {
            if (!reply) {
              return { kind: 'failed', failure: { code: 'unavailable' } };
            }
            lastReply = reply;
            await lastReply.during?.(batch);
            return {
              kind: 'reply_prepared',
              draftId: randomUUID(),
              sourceMessageIds: [...batch.context.sourceMessageIds],
              ...(purposeOf(lastReply) === 'CONVERSATIONAL' && {
                conversational: true,
              }),
            };
          },
        } as never,
        outbound,
        {} as never,
        {
          recoverOutcome: () => Promise.resolve(null),
          resolveReplyText: () => Promise.resolve(lastReply!.text),
          resolveReplyPreparation: () =>
            Promise.resolve({
              purpose: purposeOf(lastReply!),
              validity: lastReply!.validity ?? null,
            }),
        } as never,
        {
          bindDispatchInScope: () => Promise.resolve(),
          hasUndispatchedInScope: () => Promise.resolve(false),
        } as never,
        { projectPending: () => Promise.resolve() } as never,
        undefined,
        now,
        presence,
        pacing,
        sendPacing,
      );
      coordinator = new ReplyPacingCoordinator(
        null,
        pacing,
        { listActiveHoldExpiries: () => Promise.resolve(holds) },
        now,
      );
      observations = new ConnectionObservationService(
        runner,
        connections,
        intake,
        audit,
        now,
        pacing,
      );
      controls = new HandoffControlsService(
        runner,
        { require: () => Promise.resolve() } as never,
        connections,
        intake,
        scheduler,
        audit,
        now,
      );
    }

    async function line(tenantId = tenantA): Promise<Line> {
      const connectionId = randomUUID();
      const digits = String(Math.floor(Math.random() * 1e10)).padStart(10, '1');
      await database.db.insert(channelConnections).values({
        id: connectionId,
        tenantId,
        label: 'Line',
        providerInstanceKey: connectionId,
        phoneNumber: `+1${digits}`,
        scopeKind: 'GENERAL',
        connectionStatus: 'CONNECTED',
        webhookCredentialRef: connectionId,
        // Older than the injected clock, so a session read is never stale.
        updatedAt: new Date(T0 - 1_000),
      });
      return { tenantId, connectionId };
    }

    async function chat(
      target: Line,
      name: string,
      options: { readonly known?: boolean } = {},
    ): Promise<Chat> {
      const identityId = randomUUID();
      const conversationId = randomUUID();
      const customerId = randomUUID();
      const { tenantId, connectionId } = target;
      await database.db.insert(customers).values({ id: customerId, tenantId });
      await database.db.insert(channelExternalIdentities).values({
        id: identityId,
        tenantId,
        connectionId,
        externalSenderId: `${name}@lid`,
      });
      await database.db.insert(conversations).values({
        id: conversationId,
        tenantId,
        connectionId,
        externalIdentityId: identityId,
        externalSenderId: `${name}@lid`,
        customerId,
      });
      if (options.known) {
        await database.db.insert(connectionReplyContacts).values({
          tenantId,
          connectionId,
          externalIdentityId: identityId,
          firstOutboundAt: new Date(T0 - 86_400_000),
          source: 'ACCEPTED_SEND',
        });
      }
      const entry = {
        ...target,
        conversationId,
        identityId,
        customerId,
        name,
      };
      chats.set(conversationId, entry);
      return entry;
    }

    /** What the webhook intake commits for one eligible customer message. */
    async function arrive(target: Chat): Promise<void> {
      const [row] = await database.db
        .update(conversations)
        .set({
          inboundGeneration: sql`${conversations.inboundGeneration} + 1`,
          lastMessageAt: now(),
        })
        .where(eq(conversations.id, target.conversationId))
        .returning({ generation: conversations.inboundGeneration });
      await database.db.insert(messages).values({
        tenantId: target.tenantId,
        connectionId: target.connectionId,
        conversationId: target.conversationId,
        direction: 'INBOUND',
        authorKind: 'CUSTOMER',
        technicalOrigin: 'customer_inbound',
        authorshipEvidence: 'customer_inbound_signal',
        contentKind: 'TEXT',
        body: 'synthetic',
        receivedAt: now(),
        timelinessInstant: now(),
        timelinessBasis: 'RECEIVED_AT',
        occurredAt: now(),
        eligibleForAi: true,
      });
      jobs.push(
        createScheduledAction({
          tenantId: target.tenantId,
          kind: 'conversation.group.v1',
          targetId: target.conversationId,
          generation: String(row!.generation),
          dueAt: new Date(clock + 5_000).toISOString(),
        }),
      );
    }

    async function runJob(job: ScheduledAction): Promise<void> {
      if (job.kind === 'conversation.group.v1') {
        await worker.handleConversationGroup(job);
      } else if (job.kind === 'conversation.pacing-wake.v1') {
        await coordinator.handleWake(job);
      } else if (job.kind === 'conversation.reply-dispatch.v1') {
        await worker.handleReplyDispatch(job);
      } else if (job.kind === 'conversation.batch-ready.v1') {
        const outcome = await orchestration.handleBatchReady(job);
        if (!outcome) return;
        const [batch] = await database.db
          .select()
          .from(conversationBatches)
          .where(eq(conversationBatches.id, job.targetId));
        starts.push({
          name: chats.get(batch!.conversationId)!.name,
          at: seconds(),
        });
      }
    }

    const dueIndex = (until: number, kind?: string) => {
      let best = -1;
      jobs.forEach((job, index) => {
        const due = Date.parse(job.dueAt);
        if (due > until || (kind && job.kind !== kind)) return;
        if (best < 0 || due < Date.parse(jobs[best]!.dueAt)) best = index;
      });
      return best;
    };

    /** Runs every due job in order up to `second`, advancing the clock. */
    async function pump(second: number): Promise<void> {
      const until = T0 + second * 1000;
      for (let guard = 0; guard < 2_000; guard += 1) {
        const index = dueIndex(until);
        if (index < 0) {
          clock = until;
          return;
        }
        const [job] = jobs.splice(index, 1);
        clock = Math.max(clock, Date.parse(job!.dueAt));
        await runJob(job!);
      }
      throw new Error('The queue never settled');
    }

    const waits = (target: Line) =>
      database.db
        .select()
        .from(conversationReplyWaits)
        .where(eq(conversationReplyWaits.connectionId, target.connectionId))
        .orderBy(asc(conversationReplyWaits.queuedAt));
    const activity = (target: Line) =>
      database.db
        .select()
        .from(connectionReplyActivity)
        .where(eq(connectionReplyActivity.connectionId, target.connectionId))
        .orderBy(asc(connectionReplyActivity.occurredAt));
    const batches = (target: Line) =>
      database.db
        .select()
        .from(conversationBatches)
        .where(eq(conversationBatches.connectionId, target.connectionId));
    const unbatched = async (target: Chat) =>
      (
        await database.db
          .select()
          .from(messages)
          .where(eq(messages.conversationId, target.conversationId))
      ).filter((m) => m.eligibleForAi && m.batchId === null).length;
    const pacingRow = async (target: Line) =>
      (
        await database.db
          .select()
          .from(connectionPacing)
          .where(eq(connectionPacing.connectionId, target.connectionId))
      )[0]!;
    const startedNames = () => starts.map((s) => s.name);

    /** Three turns that use up the immediate allowance. */
    async function exhaustBurst(target: Line): Promise<void> {
      for (const name of ['b1', 'b2', 'b3']) {
        await arrive(await chat(target, name));
      }
      await pump(6);
      expect(startedNames().sort()).toEqual(['b1', 'b2', 'b3']);
      starts = [];
    }

    beforeAll(async () => {
      await adminPool.query(`CREATE DATABASE "${databaseName}"`);
      created = true;
      database = createDatabase(isolatedUrl.toString());
      await migrate(database.db, { migrationsFolder: migrations });
      await database.db.insert(tenants).values(
        [tenantA, tenantB].map((id, index) => ({
          id,
          name: `Tenant ${index}`,
          slug: `tenant-${index}`,
          timezone: 'America/Argentina/Buenos_Aires',
          currency: 'ARS',
          aiEnabled: true,
        })),
      );
      const userId = randomUUID();
      const roleId = randomUUID();
      await database.db.insert(users).values({
        id: userId,
        email: 'synthetic@example.test',
        fullName: 'Synthetic Member',
      });
      await database.db.insert(roles).values({
        id: roleId,
        tenantId: tenantA,
        name: 'Admin',
        systemKey: 'ADMIN',
        isProtected: true,
      });
      await database.db
        .insert(tenantMemberships)
        .values({ id: membershipA, tenantId: tenantA, userId, roleId });
    }, 120_000);

    afterAll(async () => {
      await database?.close();
      if (created) {
        await adminPool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      }
      await adminPool.end();
    });

    beforeEach(async () => {
      await database.pool.query(
        'TRUNCATE channel_connections, bookings CASCADE',
      );
      clock = T0;
      jobs = [];
      starts = [];
      chats = new Map();
      holds = new Map();
      failKind = null;
      reply = null;
      lastReply = null;
      sends = [];
      outcomes = [];
      signals = [];
      typingGate = null;
      presence = null;
      verdict = null;
      boot();
    });

    it('replays the incident: three immediate starts, then spaced ones', async () => {
      const target = await line();
      for (let i = 0; i < 10; i += 1) {
        await pump(i * 3.5);
        await arrive(await chat(target, `c${i}`));
      }
      await pump(3_600);

      expect(startedNames()).toEqual(
        Array.from({ length: 10 }, (_, i) => `c${i}`),
      );
      expect(starts.slice(0, 3).map((s) => s.at)).toEqual([5, 8.5, 12]);
      expect(starts.slice(3).map((s, i) => s.at - starts[i + 2]!.at)).toEqual(
        Array(7).fill(30),
      );
      expect(await waits(target)).toEqual([]);
      expect(await activity(target)).toHaveLength(10);
      expect((await batches(target)).every((b) => b.admissionId)).toBe(true);
    });

    it('never starts more than twenty new contacts in any rolling hour', async () => {
      const target = await line();
      for (let i = 0; i < 24; i += 1) {
        await arrive(await chat(target, `c${String(i).padStart(2, '0')}`));
      }
      await pump(3 * 3_600);

      expect(starts).toHaveLength(24);
      for (const { at: start } of starts) {
        expect(
          starts.filter((s) => s.at >= start && s.at < start + 3_600).length,
        ).toBeLessThanOrEqual(20);
      }
      expect(starts[20]!.at).toBeGreaterThanOrEqual(3_605);
    });

    it('starts the runtime budget at the claim, not while waiting', async () => {
      const target = await line();
      await arrive(await chat(target, 'a'));
      await pump(4);
      await worker.handleConversationGroup(jobs.shift()!);
      clock = T0 + 5_000;
      await coordinator.handleWake(jobs.shift()!);
      const [admitted] = await batches(target);
      expect(admitted).toMatchObject({
        status: 'READY',
        deadlineAt: null,
        startedAt: null,
      });

      clock = T0 + 90_000;
      await runJob(jobs.find((j) => j.kind === 'conversation.batch-ready.v1')!);
      expect((await batches(target))[0]).toMatchObject({
        startedAt: new Date(T0 + 90_000),
        deadlineAt: new Date(T0 + 120_000),
      });
    });

    it('admits once when two wakes race', async () => {
      const target = await line();
      await arrive(await chat(target, 'a'));
      await arrive(await chat(target, 'b'));
      clock = T0 + 5_000;
      for (const job of jobs.splice(0, 2)) {
        await worker.handleConversationGroup(job);
      }
      const generation = (await pacingRow(target)).wakeGeneration;

      const outcomes = await Promise.all([
        pacing.runWake(target, generation),
        pacing.runWake(target, generation),
      ]);

      expect(outcomes.sort()).toEqual(['admitted', 'stale']);
      expect(await activity(target)).toHaveLength(1);
      expect(await batches(target)).toHaveLength(1);
      expect(await waits(target)).toHaveLength(1);
    });

    it('rolls the whole admission back when the job cannot be enqueued', async () => {
      const target = await line();
      const a = await chat(target, 'a');
      await arrive(a);
      clock = T0 + 5_000;
      await worker.handleConversationGroup(jobs.shift()!);
      const before = await pacingRow(target);
      failKind = 'conversation.batch-ready.v1';

      await expect(coordinator.handleWake(jobs[0]!)).rejects.toThrow('boom');

      expect(await batches(target)).toEqual([]);
      expect(await activity(target)).toEqual([]);
      expect(await waits(target)).toHaveLength(1);
      expect(await unbatched(a)).toBe(1);
      expect(await pacingRow(target)).toMatchObject({
        wakeGeneration: before.wakeGeneration,
      });

      failKind = null;
      await pump(10);
      expect(startedNames()).toEqual(['a']);
    });

    it('wakes the queue after superseding an expired batch from before it', async () => {
      const target = await line();
      const a = await chat(target, 'a');
      // A turn grouped before the queue existed, never claimed and out of budget.
      const batchId = randomUUID();
      await database.db.insert(conversationBatches).values({
        id: batchId,
        tenantId: target.tenantId,
        connectionId: target.connectionId,
        conversationId: a.conversationId,
        inboundGeneration: 0,
        controlRevision: 'rev-0',
        messageIds: [],
        deadlineAt: new Date(T0 - 60_000),
        updatedAt: new Date(T0 - 60_000),
      });
      await arrive(a);
      clock = T0 + 5_000;
      await worker.handleConversationGroup(jobs.shift()!);
      // The queue found the conversation busy and is not due for a long time.
      await database.db
        .update(connectionPacing)
        .set({ wakeDueAt: new Date(T0 + 600_000) })
        .where(eq(connectionPacing.connectionId, target.connectionId));
      jobs = [];

      clock = T0 + 40_000;
      await pacing.reconcileDue();
      await pump(41);

      expect(await batches(target)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: batchId, status: 'SUPERSEDED' }),
        ]),
      );
      expect(startedNames()).toEqual(['a']);
    });

    describe('lost jobs and restart', () => {
      const restart = async (second: number) => {
        jobs = [];
        clock = T0 + second * 1000;
        boot();
        await worker.reconcileDue();
      };

      it('restores the wait when the grouping job is lost', async () => {
        const target = await line();
        await arrive(await chat(target, 'a'));
        await restart(40);
        expect(await waits(target)).toMatchObject([
          { queuedAt: new Date(T0 + 5_000) },
        ]);
        await pump(45);
        expect(startedNames()).toEqual(['a']);
      });

      it('wakes the queue again when the wake is lost', async () => {
        const target = await line();
        await arrive(await chat(target, 'a'));
        clock = T0 + 5_000;
        await worker.handleConversationGroup(jobs.shift()!);
        await restart(40);
        await pump(45);
        expect(startedNames()).toEqual(['a']);
        expect(await activity(target)).toHaveLength(1);
      });

      it('recovers an admitted turn without charging it twice', async () => {
        const target = await line();
        await arrive(await chat(target, 'a'));
        clock = T0 + 5_000;
        await worker.handleConversationGroup(jobs.shift()!);
        await coordinator.handleWake(jobs.shift()!);
        expect(await batches(target)).toMatchObject([{ status: 'READY' }]);

        await restart(50);
        const recovered = jobs.filter(
          (j) => j.kind === 'conversation.batch-ready.v1',
        );
        expect(recovered).toHaveLength(1);
        await pump(55);
        await runJob(recovered[0]!);

        expect(startedNames()).toEqual(['a']);
        expect(await batches(target)).toHaveLength(1);
        expect(await activity(target)).toHaveLength(1);
      });

      it('supersedes a pre-queue batch that is already out of budget', async () => {
        const target = await line();
        const a = await chat(target, 'a');
        await database.db.insert(conversationBatches).values({
          tenantId: target.tenantId,
          connectionId: target.connectionId,
          conversationId: a.conversationId,
          inboundGeneration: 0,
          controlRevision: 'rev-1',
          messageIds: [],
          deadlineAt: new Date(T0),
          updatedAt: new Date(T0),
        });
        await restart(60);
        expect(await batches(target)).toMatchObject([{ status: 'SUPERSEDED' }]);
        expect(jobs).toEqual([]);
      });
    });

    it('keeps the position of a customer who writes while waiting', async () => {
      const target = await line();
      await exhaustBurst(target);
      const first = await chat(target, 'first');
      const second = await chat(target, 'second');
      await arrive(first);
      await pump(12);
      await arrive(second);
      await pump(19);
      await arrive(first);
      await pump(25);

      expect(await waits(target)).toMatchObject([
        { conversationId: first.conversationId, inboundGeneration: 2 },
        { conversationId: second.conversationId },
      ]);
      await pump(200);
      expect(startedNames()).toEqual(['first', 'second']);
      const own = (await batches(target)).find(
        (b) => b.conversationId === first.conversationId,
      );
      expect(own!.messageIds).toHaveLength(2);
    });

    it('discards the wait atomically on takeover', async () => {
      const target = await line();
      await exhaustBurst(target);
      const a = await chat(target, 'a');
      await arrive(a);
      await pump(12);
      expect(await waits(target)).toHaveLength(1);
      const context = {
        tenantId: tenantA,
        actor: { membershipId: membershipA },
      } as never;

      await controls.takeoverConversation(context, a.conversationId, {
        mode: 'INDEFINITE',
      });

      expect(await waits(target)).toEqual([]);
      expect(await unbatched(a)).toBe(0);
      await pump(600);
      expect(starts).toEqual([]);
    });

    it('keeps the wait when the takeover rolls back', async () => {
      const target = await line();
      const a = await chat(target, 'a');
      await arrive(a);
      clock = T0 + 5_000;
      await worker.handleConversationGroup(jobs.shift()!);

      await expect(
        controls.takeoverConversation(
          { tenantId: tenantA, actor: { membershipId: randomUUID() } } as never,
          a.conversationId,
          { mode: 'INDEFINITE' },
        ),
      ).rejects.toThrow();

      expect(await waits(target)).toHaveLength(1);
      expect(await unbatched(a)).toBe(1);
    });

    it('releases the start of an admitted turn that a person took over', async () => {
      const target = await line();
      const a = await chat(target, 'a');
      await arrive(a);
      clock = T0 + 5_000;
      await worker.handleConversationGroup(jobs.shift()!);
      await coordinator.handleWake(jobs.shift()!);
      await controls.takeoverConversation(
        { tenantId: tenantA, actor: { membershipId: membershipA } } as never,
        a.conversationId,
        { mode: 'INDEFINITE' },
      );
      await pump(20);

      expect(starts).toEqual([]);
      expect(await batches(target)).toMatchObject([{ status: 'SUPERSEDED' }]);
      expect(await activity(target)).toEqual([]);
    });

    describe('capacity freed by a superseded turn', () => {
      /** New contacts already started ten minutes ago, free of spacing. */
      async function useNewContacts(target: Line, count: number) {
        for (let i = 0; i < count; i += 1) {
          const { identityId } = await chat(target, `used-${i}`);
          await database.db.insert(connectionReplyActivity).values({
            tenantId: target.tenantId,
            connectionId: target.connectionId,
            externalIdentityId: identityId,
            kind: 'ADMISSION',
            occurredAt: new Date(T0 - 600_000),
            firstContact: true,
            immediate: true,
            gapMs: 0,
          });
        }
      }

      it('serves the next contact when a person takes over before the claim', async () => {
        const target = await line();
        await useNewContacts(target, 19);
        const a = await chat(target, 'a');
        await arrive(a);
        clock = T0 + 5_000;
        await worker.handleConversationGroup(jobs.shift()!);
        await coordinator.handleWake(jobs.shift()!);
        const [claim] = jobs.splice(
          jobs.findIndex((j) => j.kind === 'conversation.batch-ready.v1'),
          1,
        );
        await arrive(await chat(target, 'b'));
        await pump(12);
        // The ceiling is full: nothing would happen for another 50 minutes.
        expect((await pacingRow(target)).wakeDueAt).toEqual(
          new Date(T0 + 3_000_000),
        );

        await controls.takeoverConversation(
          { tenantId: tenantA, actor: { membershipId: membershipA } } as never,
          a.conversationId,
          { mode: 'INDEFINITE' },
        );
        await runJob(claim!);
        await pump(20);

        expect(startedNames()).toEqual(['b']);
      });

      it('serves the waiting customer when a crashed run is superseded', async () => {
        const target = await line();
        await useNewContacts(target, 20);
        await arrive(await chat(target, 'capped'));
        const a = await chat(target, 'a', { known: true });
        const [running] = await database.db
          .insert(conversationBatches)
          .values({
            tenantId: target.tenantId,
            connectionId: target.connectionId,
            conversationId: a.conversationId,
            inboundGeneration: 0,
            controlRevision: 'rev-0',
            messageIds: [],
            status: 'RUNNING',
            claimId: randomUUID(),
            startedAt: new Date(T0),
            updatedAt: new Date(T0),
          })
          .returning();
        await database.db
          .update(conversations)
          .set({ activeBatchId: running!.id })
          .where(eq(conversations.id, a.conversationId));
        await arrive(a);
        await pump(130);
        expect(starts).toEqual([]);
        expect((await pacingRow(target)).wakeDueAt).toEqual(
          new Date(T0 + 3_000_000),
        );

        await worker.reconcileDue();
        await pump(140);

        expect(startedNames()).toEqual(['a']);
      });
    });

    describe('ambiguity suspension', () => {
      const suspend = (target: Chat) =>
        database.db
          .update(conversations)
          .set({
            ambiguitySuspended: true,
            ambiguitySuspendedAt: now(),
            ambiguityReason: 'provider_ambiguous_outbound',
            controlRevision: sql`${conversations.controlRevision} + 1`,
          })
          .where(eq(conversations.id, target.conversationId));
      const lift = (target: Chat) =>
        controls.clearAmbiguitySuspension(
          { tenantId: tenantA, actor: { membershipId: membershipA } } as never,
          target.conversationId,
          {},
        );

      it('runs suspended turns without using the shared limits', async () => {
        const target = await line();
        for (const name of ['s1', 's2', 's3']) {
          const suspended = await chat(target, name);
          await suspend(suspended);
          await arrive(suspended);
        }
        for (const [index, name] of ['a', 'b', 'c', 'd'].entries()) {
          await pump(1 + index / 10);
          await arrive(await chat(target, name));
        }
        await pump(7);

        expect(startedNames().sort()).toEqual([
          'a',
          'b',
          'c',
          's1',
          's2',
          's3',
        ]);
        expect(
          (await activity(target)).map(
            (entry) =>
              [...chats.values()].find(
                (c) => c.identityId === entry.externalIdentityId,
              )!.name,
          ),
        ).toEqual(['a', 'b', 'c']);
        await pump(40);
        expect(starts.at(-1)).toEqual({ name: 'd', at: 36.2 });
      });

      it('holds a suspended first contact under a provider cap', async () => {
        const target = await line();
        await database.db
          .update(channelConnections)
          .set({ newContactsCapped: true })
          .where(eq(channelConnections.id, target.connectionId));
        const suspended = await chat(target, 'fresh');
        await suspend(suspended);
        await arrive(suspended);
        await pump(60);
        expect(starts).toEqual([]);
        expect(await waits(target)).toHaveLength(1);
      });

      it('starts nothing when it is lifted, and answers the next message', async () => {
        const target = await line();
        const a = await chat(target, 'a');
        await suspend(a);
        await database.db
          .update(channelConnections)
          .set({ connectionStatus: 'DISCONNECTED' })
          .where(eq(channelConnections.id, target.connectionId));
        await arrive(a);
        await pump(20);
        expect(await waits(target)).toHaveLength(1);

        await lift(a);
        await observations.apply(target, {
          source: 'webhook',
          status: 'CONNECTED',
          signals: {},
          observedAt: now(),
        });
        await pump(60);
        expect(starts).toEqual([]);
        expect(await waits(target)).toEqual([]);

        await arrive(a);
        await pump(70);
        expect(startedNames()).toEqual(['a']);
        const [batch] = await batches(target);
        expect(batch!.messageIds).toHaveLength(1);
      });
    });

    it('reschedules its own wake through the real pg-boss scheduler', async () => {
      await migrateJobsSchema(isolatedUrl.toString(), 'pgboss');
      const config = readPgBossRuntimeConfig({
        JOBS_ENABLED: 'true',
        PGBOSS_POLLING_INTERVAL_SECONDS: '0.5',
      });
      const boss = createRuntimePgBoss(isolatedUrl.toString(), config);
      const jobWorker = new PgBossWorkerService(boss, config, {
        queues: ['conversation.pacing-wake.v1', 'conversation.batch-ready.v1'],
      });
      const realScheduler = new PgBossSchedulerAdapter(boss);
      // One immediate start and a fixed second between known contacts.
      const realPacing = new ReplyPacingService(
        runner,
        intake,
        queue,
        realScheduler,
        new WahaReplyPacingPolicy(
          readWahaPacingConfig({
            WAHA_PACING_BURST: '1',
            WAHA_PACING_KNOWN_GAP_MIN_SECONDS: '1',
            WAHA_PACING_KNOWN_GAP_MAX_SECONDS: '1',
          }),
        ),
      );
      const admitted: string[] = [];
      jobWorker.registerHandler('conversation.batch-ready.v1', (action) => {
        admitted.push(action.targetId);
        return Promise.resolve();
      });
      new ReplyPacingCoordinator(jobWorker, realPacing, {
        listActiveHoldExpiries: () => Promise.resolve(new Map()),
      }).onModuleInit();
      const grouping = new MessagingWorkerService(
        null,
        runner,
        intake,
        realScheduler,
        {} as never,
        new DrizzleMessagingAuditWriter(),
        undefined,
        null,
        null,
        null,
        realPacing,
      );
      try {
        await jobWorker.start();
        const target = await line();
        clock = Date.now();
        for (const name of ['a', 'b', 'c']) {
          await arrive(await chat(target, name, { known: true }));
        }
        for (const job of jobs.splice(0)) {
          await grouping.handleConversationGroup(job);
        }

        // Only the wakes move the queue: no test code schedules anything else.
        await vi.waitFor(() => expect(admitted).toHaveLength(3), {
          timeout: 15_000,
          interval: 100,
        });

        const recorded = await activity(target);
        expect(recorded.map((entry) => entry.immediate)).toEqual([
          true,
          false,
          false,
        ]);
        for (const [index, entry] of recorded.slice(1).entries()) {
          expect(
            entry.occurredAt.getTime() - recorded[index]!.occurredAt.getTime(),
          ).toBeGreaterThanOrEqual(1_000);
        }
        expect(await waits(target)).toEqual([]);
        const wakes = await vi.waitFor(async () => {
          const found = (
            await boss.findJobs<ScheduledAction>('conversation.pacing-wake.v1')
          ).filter((job) => job.data.targetId === target.connectionId);
          expect(found.map((job) => job.state)).toEqual(
            found.map(() => 'completed'),
          );
          return found;
        });
        const generations = wakes
          .map((job) => Number(job.data.generation))
          .sort((left, right) => left - right);
        // Each wake enqueued the next one under a new generation.
        expect(generations).toEqual(generations.map((_, index) => index + 1));
        expect(generations.length).toBeGreaterThanOrEqual(3);
        expect(await pacingRow(target)).toMatchObject({
          wakeGeneration: generations.length,
          wakeDueAt: null,
        });
      } finally {
        await jobWorker.stop();
      }
    });

    it('isolates numbers and tenants', async () => {
      const lineA = await line(tenantA);
      const lineB = await line(tenantB);
      await exhaustBurst(lineA);
      await arrive(await chat(lineA, 'a-waits'));
      await arrive(await chat(lineB, 'b-starts'));
      await pump(12);

      expect(startedNames()).toEqual(['b-starts']);
      await expect(
        pacing.listUrgencyTargets({
          tenantId: tenantB,
          connectionId: lineA.connectionId,
        }),
      ).resolves.toEqual([]);
      await expect(
        pacing.runWake(
          { tenantId: tenantB, connectionId: lineA.connectionId },
          (await pacingRow(lineA)).wakeGeneration,
        ),
      ).resolves.toBe('stale');
      expect(await waits(lineA)).toHaveLength(1);
    });

    it('adds no queue or delay without a pacing policy', async () => {
      const target = await line();
      for (let i = 0; i < 10; i += 1) {
        await arrive(await chat(target, `c${i}`));
      }
      clock = T0 + 5_000;
      for (const job of jobs.splice(0)) {
        await unpacedWorker.handleConversationGroup(job);
      }

      expect(jobs.map((j) => [j.kind, j.dueAt])).toEqual(
        Array(10).fill(['conversation.batch-ready.v1', now().toISOString()]),
      );
      expect(await waits(target)).toEqual([]);
      expect(await activity(target)).toEqual([]);
    });

    describe('restriction', () => {
      const restrict = (target: Line) =>
        observations.apply(target, {
          source: 'webhook',
          status: 'CONNECTED',
          signals: { restriction: 'active' },
          observedAt: now(),
        });
      const end = (target: Line) =>
        observations.apply(target, {
          source: 'poll',
          status: 'CONNECTED',
          signals: { restriction: 'ended' },
          observedAt: now(),
        });

      it('holds the queue and drains it with slow start after release', async () => {
        const target = await line();
        for (let i = 0; i < 6; i += 1) {
          await pump(i / 10);
          await arrive(await chat(target, `c${i}`));
        }
        await pump(6);
        expect(starts).toHaveLength(3);
        await restrict(target);
        const late = await chat(target, 'late');
        await arrive(late);
        await pump(900);

        expect(starts).toHaveLength(3);
        expect(await waits(target)).toHaveLength(4);
        await end(target);
        await pump(1_200);

        expect(startedNames().slice(3)).toEqual(['c3', 'c4', 'c5', 'late']);
        expect(starts.slice(3).map((s) => s.at)).toEqual([900, 930, 960, 990]);
        expect(await unbatched(late)).toBe(0);
      });

      it('gives an admitted turn back to the queue in the same position', async () => {
        const target = await line();
        const a = await chat(target, 'a');
        await arrive(a);
        clock = T0 + 5_000;
        await worker.handleConversationGroup(jobs.shift()!);
        await coordinator.handleWake(jobs.shift()!);
        await restrict(target);
        await pump(20);

        expect(await batches(target)).toEqual([]);
        expect(await activity(target)).toEqual([]);
        expect(await unbatched(a)).toBe(1);
        expect(await waits(target)).toMatchObject([
          { queuedAt: new Date(T0 + 5_000) },
        ]);

        await end(target);
        await pump(60);
        expect(startedNames()).toEqual(['a']);
      });
    });

    it('releases a queued first contact under a cap and keeps known ones', async () => {
      const target = await line();
      await database.db
        .update(channelConnections)
        .set({ newContactsCapped: true })
        .where(eq(channelConnections.id, target.connectionId));
      await arrive(await chat(target, 'fresh'));
      await arrive(await chat(target, 'known', { known: true }));
      await pump(600);
      expect(startedNames()).toEqual(['known']);
      expect(await waits(target)).toHaveLength(1);

      await observations.apply(target, {
        source: 'poll',
        signals: { cap: 'clear' },
        observedAt: now(),
      });
      await pump(700);
      expect(startedNames()).toEqual(['known', 'fresh']);
    });

    it('serves a live hold first', async () => {
      const target = await line();
      await exhaustBurst(target);
      await arrive(await chat(target, 'plain'));
      await pump(12);
      const holder = await chat(target, 'holder');
      holds = new Map([[holder.customerId, new Date(T0 + 600_000)]]);
      await arrive(holder);
      await pump(200);
      expect(startedNames()).toEqual(['holder', 'plain']);
    });

    it('serves a pending confirmation first', async () => {
      const target = await line();
      await exhaustBurst(target);
      await arrive(await chat(target, 'plain'));
      await pump(12);
      const asked = await chat(target, 'asked');
      const [batch] = await database.db
        .insert(conversationBatches)
        .values({
          tenantId: target.tenantId,
          connectionId: target.connectionId,
          conversationId: asked.conversationId,
          inboundGeneration: 0,
          controlRevision: 'rev-1',
          messageIds: [],
          status: 'COMPLETED',
        })
        .returning();
      const [artifact] = await database.db
        .insert(conversationArtifacts)
        .values({
          tenantId: target.tenantId,
          conversationId: asked.conversationId,
          batchId: batch!.id,
          kind: 'REPLY_DRAFT',
          controlRevision: 'rev-1',
          batchFingerprint: 'synthetic',
          content: 'synthetic',
        })
        .returning();
      const [dispatch] = await database.db
        .insert(outboundDispatches)
        .values({
          tenantId: target.tenantId,
          connectionId: target.connectionId,
          conversationId: asked.conversationId,
          batchId: batch!.id,
          sourceKind: 'AI_REPLY',
          recipientExternalId: 'recipient@lid',
          body: 'synthetic',
          attemptId: randomUUID(),
          correlationRef: randomUUID(),
          authorizationRevision: 'rev-1',
          dispatchStatus: 'ACCEPTED',
        })
        .returning();
      await database.db.insert(conversationConfirmations).values({
        tenantId: target.tenantId,
        confirmationId: randomUUID(),
        connectionId: target.connectionId,
        conversationId: asked.conversationId,
        requesterId: asked.customerId,
        batchId: batch!.id,
        command: 'cancelOwnBooking',
        action: { command: 'cancelOwnBooking', bookingId: randomUUID() },
        termsFingerprint: 'a'.repeat(64),
        expiresAt: new Date(T0 + 600_000),
        artifactId: artifact!.id,
        presentedText: 'synthetic',
        dispatchId: dispatch!.id,
      });
      await arrive(asked);
      await pump(200);
      expect(startedNames()).toEqual(['asked', 'plain']);
    });

    it('reports only live holds of the tenant, earliest first', async () => {
      const target = await line();
      const holder = await chat(target, 'holder');
      const expired = await chat(target, 'expired');
      const serviceId = randomUUID();
      await database.db.insert(services).values({
        id: serviceId,
        tenantId: tenantA,
        name: `Service ${serviceId}`,
        price: '10.00',
        duration: 30,
      });
      const hold = (customerId: string, holdExpiresAt: Date) => ({
        tenantId: tenantA,
        customerId,
        serviceId,
        status: 'HOLD' as const,
        origin: 'WHATSAPP' as const,
        agreedPrice: '10.00',
        noticeSnapshot: 0,
        collectionModeSnapshot: 'ALL_PROFESSIONAL' as const,
        holdExpiresAt,
      });
      await database.db
        .insert(bookings)
        .values([
          hold(holder.customerId, new Date(T0 + 600_000)),
          hold(holder.customerId, new Date(T0 + 300_000)),
          hold(expired.customerId, new Date(T0 - 1)),
        ]);
      const reader = new DrizzleBookingReadRepository(database);
      const ids = [holder.customerId, expired.customerId];

      await expect(
        reader.listActiveHoldExpiries(tenantA, ids, new Date(T0)),
      ).resolves.toEqual(
        new Map([[holder.customerId, new Date(T0 + 300_000)]]),
      );
      await expect(
        reader.listActiveHoldExpiries(tenantB, ids, new Date(T0)),
      ).resolves.toEqual(new Map());
    });

    it('discards a wait whose control revision changed', async () => {
      const target = await line();
      const a = await chat(target, 'a');
      await arrive(a);
      clock = T0 + 5_000;
      await worker.handleConversationGroup(jobs.shift()!);
      await database.db
        .update(conversations)
        .set({ controlRevision: 2 })
        .where(
          and(
            eq(conversations.id, a.conversationId),
            eq(conversations.tenantId, tenantA),
          ),
        );

      await pump(20);

      expect(starts).toEqual([]);
      expect(await waits(target)).toEqual([]);
      expect(await unbatched(a)).toBe(0);
      // Never admitted: no batch, and no turn was spent on it.
      expect(await batches(target)).toEqual([]);
    });

    describe('paced sends', () => {
      const dispatches = (target: Line) =>
        database.db
          .select()
          .from(outboundDispatches)
          .where(eq(outboundDispatches.connectionId, target.connectionId))
          .orderBy(asc(outboundDispatches.createdAt));
      const unknownOutcome: SendOutcome = {
        kind: 'unknown',
        correlationRef: 'synthetic',
        failure: { code: 'timeout' },
      };
      const rejectedOutcome: SendOutcome = {
        kind: 'rejected',
        correlationRef: 'synthetic',
        rejection: { code: 'invalid_recipient' },
      };
      const sentTo = () => sends.map((s) => s.name);
      const sentAt = () => sends.map((s) => s.at);

      /** One customer whose reply is prepared at 5 s and due at 8 s. */
      async function prepared(
        name = 'a',
        answer: Reply = { text: 'Hola' },
      ): Promise<{ target: Line; customer: Chat }> {
        reply = answer;
        const target = await line();
        const customer = await chat(target, name);
        await arrive(customer);
        await pump(5);
        expect(await dispatches(target)).toMatchObject([
          { dispatchStatus: 'PENDING_SEND' },
        ]);
        return { target, customer };
      }

      async function manual(target: Line, customer: Chat) {
        const dispatch = await runner.runInTenant(target.tenantId, (scope) =>
          intake.createOutboundDispatch(scope, {
            id: randomUUID(),
            tenantId: target.tenantId,
            connectionId: target.connectionId,
            conversationId: customer.conversationId,
            sourceKind: 'CRM_MANUAL',
            authorMembershipId: membershipA,
            recipientExternalId: `${customer.name}@lid`,
            body: 'manual',
            attemptId: randomUUID(),
            correlationRef: randomUUID(),
            authorizationRevision: 'rev-0',
            now: now(),
          }),
        );
        return outbound.executeDispatch(target.tenantId, dispatch.id);
      }

      it('replays the incident: no two sends closer than the reserved gap', async () => {
        reply = { text: 'Hola' };
        const target = await line();
        for (let i = 0; i < 10; i += 1) {
          await pump(i * 3.5);
          await arrive(await chat(target, `c${i}`));
        }
        await pump(900);

        expect(sends).toHaveLength(10);
        expect(new Set(sentTo()).size).toBe(10);
        const gaps = sentAt()
          .slice(1)
          .map((at, index) => at - sentAt()[index]!);
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(30);
        for (const send of sends) {
          const start = starts.find((s) => s.name === send.name)!;
          expect(send.at - start.at).toBeGreaterThanOrEqual(3);
        }
        const submitted = (await activity(target)).filter(
          (a) => a.kind === 'SUBMISSION',
        );
        expect(submitted).toHaveLength(10);
        expect(submitted.every((a) => a.firstContact)).toBe(true);
      });

      it('keeps typing for the length of the reply, less the generation', async () => {
        const { target } = await prepared('a', {
          text: 'x'.repeat(100),
          during: async () => {
            clock += 2_000;
          },
        });
        expect((await dispatches(target))[0]).toMatchObject({
          generationMs: 2_000,
          // 100 characters are 6 s, 2 of them spent generating.
          notBefore: new Date(T0 + 11_000),
        });
        await worker.handleReplyDispatch({
          ...jobs.find((j) => j.kind === 'conversation.reply-dispatch.v1')!,
        });
        expect(sends).toEqual([]);

        jobs = [];
        clock = T0 + 45_000;
        await worker.reconcileDue();
        await pump(60);
        expect(sends).toHaveLength(1);
      });

      it('sends a manual reply at once and pushes the automatic one back', async () => {
        const { target } = await prepared();
        const other = await chat(target, 'manual');
        clock = T0 + 7_000;
        await manual(target, other);
        await pump(120);

        expect(sentTo()).toEqual(['manual', 'a']);
        expect(sentAt()).toEqual([7, 37]);
      });

      it('lets only one of two concurrent claims send', async () => {
        reply = { text: 'Hola' };
        const target = await line();
        await arrive(await chat(target, 'a'));
        await arrive(await chat(target, 'b'));
        await pump(5);
        const [first, second] = await dispatches(target);
        jobs = [];
        clock = T0 + 60_000;

        const results = await Promise.all(
          [first!, second!].map((d) =>
            outbound.executeDispatch(target.tenantId, d.id),
          ),
        );

        expect(results.map((r) => r.kind).sort()).toEqual([
          'completed',
          'deferred',
        ]);
        await pump(200);
        expect(sends).toHaveLength(2);
        expect(sends[1]!.at - sends[0]!.at).toBeGreaterThanOrEqual(30);
      });

      it('rolls a deferral back when its job cannot be enqueued', async () => {
        const { target } = await prepared();
        const [dispatch] = await dispatches(target);
        failKind = 'conversation.reply-dispatch.v1';

        await expect(
          outbound.executeDispatch(target.tenantId, dispatch!.id),
        ).rejects.toThrow('boom');
        expect(await dispatches(target)).toMatchObject([
          { dispatchStatus: 'PENDING_SEND', sendGeneration: 0 },
        ]);
      });

      it('recovers a lost job after a restart and sends once', async () => {
        const { target } = await prepared();
        const lost = jobs.splice(0);
        boot();
        clock = T0 + 60_000;
        await worker.reconcileDue();
        await worker.reconcileDue();
        await pump(90);
        for (const job of lost) await runJob(job);

        expect(sends).toHaveLength(1);
        expect(await dispatches(target)).toMatchObject([
          { dispatchStatus: 'ACCEPTED' },
        ]);
      });

      it('never submits twice after a restart during the submission', async () => {
        const { target } = await prepared();
        outcomes = [unknownOutcome];
        await pump(20);
        boot();
        await database.db
          .update(outboundDispatches)
          .set({ needsAttention: false });
        clock = T0 + 600_000;
        await worker.reconcileDue();
        await pump(700);

        expect(sends).toHaveLength(1);
        expect((await dispatches(target))[0]!.dispatchStatus).toBe('UNKNOWN');
        // The reservation and the first-contact use stay.
        expect((await pacingRow(target)).nextSendAt).toEqual(
          new Date(T0 + 38_000),
        );
        expect(
          (await activity(target)).filter((a) => a.kind === 'SUBMISSION'),
        ).toMatchObject([{ firstContact: true, outcome: null }]);
      });

      it('releases the first contact of a refused send', async () => {
        const { target } = await prepared();
        outcomes = [rejectedOutcome];
        await pump(20);

        expect(
          (await activity(target)).find((a) => a.kind === 'SUBMISSION'),
        ).toMatchObject({ outcome: 'REJECTED' });
      });

      const restrict = (target: Line) =>
        observations.apply(target, {
          source: 'webhook',
          status: 'CONNECTED',
          signals: { restriction: 'active' },
          observedAt: now(),
        });
      const release = async (target: Line) => {
        await observations.apply(target, {
          source: 'poll',
          status: 'CONNECTED',
          signals: { restriction: 'ended' },
          observedAt: now(),
        });
        await worker.reconcileDue();
      };

      describe('restriction', () => {
        it('keeps a reply generated under a restriction and sends it after', async () => {
          presence = fakePresence();
          boot();
          let target!: Line;
          reply = { text: 'Hola', during: () => restrict(target).then() };
          target = await line();
          await arrive(await chat(target, 'a'));
          await pump(900);

          expect(sends).toEqual([]);
          expect(await dispatches(target)).toMatchObject([
            { dispatchStatus: 'PENDING_SEND' },
          ]);
          await release(target);
          await pump(1_000);
          expect(sends).toHaveLength(1);
        });

        it('never revives a held reply after the AI was turned off', async () => {
          const { target } = await prepared();
          await restrict(target);
          await pump(30);
          await runner.runInTenant(target.tenantId, (scope) =>
            intake.suppressUnbatchedEligibleMessages(scope, {
              tenantId: target.tenantId,
              connectionId: target.connectionId,
            }),
          );
          await release(target);
          await pump(100);

          expect(sends).toEqual([]);
          expect(await dispatches(target)).toMatchObject([
            { suppressionReason: 'automatic_replies_disabled' },
          ]);
        });

        it('keeps a reply waiting to be sent and drops it if a person took over', async () => {
          const { target } = await prepared();
          await restrict(target);
          await pump(900);
          expect(sends).toEqual([]);

          await database.db
            .update(conversations)
            .set({ controlMode: 'HUMAN', handoffKind: 'INDEFINITE' });
          await release(target);
          await pump(1_000);

          expect(sends).toEqual([]);
          expect(await dispatches(target)).toMatchObject([
            {
              dispatchStatus: 'SUPPRESSED',
              suppressionReason: 'human_handoff',
            },
          ]);
        });
      });

      it('regenerates a conversational reply when the customer writes first', async () => {
        const { target, customer } = await prepared('a', { text: 'vieja' });
        reply = { text: 'nueva' };
        clock = T0 + 6_000;
        await arrive(customer);
        await pump(120);

        expect(sends.map((s) => s.text)).toEqual(['nueva']);
        expect(await dispatches(target)).toMatchObject([
          {
            dispatchStatus: 'SUPPRESSED',
            suppressionReason: 'superseded_by_customer',
          },
          { dispatchStatus: 'ACCEPTED' },
        ]);
        expect(await batches(target)).toHaveLength(2);
      });

      it('regenerates when the customer writes while the reply is generated', async () => {
        reply = null;
        const target = await line();
        const customer = await chat(target, 'a');
        reply = {
          text: 'vieja',
          during: async () => {
            reply = { text: 'nueva' };
            await arrive(customer);
          },
        };
        await arrive(customer);
        await pump(200);

        expect(sends.map((s) => s.text)).toEqual(['nueva']);
      });

      it('sends a reply that reports an outcome despite a newer message', async () => {
        const { customer } = await prepared('a', {
          text: 'confirmado',
          purpose: 'RESULT',
        });
        reply = null;
        clock = T0 + 6_000;
        await arrive(customer);
        await pump(120);

        expect(sends.map((s) => s.text)).toEqual(['confirmado']);
      });

      it('starts no new turn while a reply is still to be sent', async () => {
        const { target, customer } = await prepared('a', {
          text: 'oferta',
          purpose: 'RESULT',
        });
        reply = null;
        await arrive(customer);
        clock = T0 + 10_000;
        for (const job of jobs.splice(0)) {
          if (job.kind === 'conversation.group.v1') await runJob(job);
          if (job.kind === 'conversation.pacing-wake.v1') await runJob(job);
        }
        expect(await batches(target)).toHaveLength(1);
        expect(await waits(target)).toHaveLength(1);
      });

      const slot = (startAt: number): ReplyValidity => ({
        kind: 'offer',
        slots: [
          {
            serviceId: randomUUID(),
            resource: { mode: 'ANY' },
            startAt: new Date(startAt).toISOString(),
          },
        ],
      });

      it.each([
        ['still free', true, 3_600_000, 1],
        ['no longer free', false, 3_600_000, 0],
        ['already in the past', true, 6_000, 0],
        ['without anyone to affirm it', null, 3_600_000, 0],
      ] as const)(
        'sends an offer only while it holds: %s',
        async (_case, answer, startsIn, expected) => {
          verdict = answer;
          boot();
          const { target, customer } = await prepared('a', {
            text: 'oferta',
            validity: slot(T0 + startsIn),
          });
          reply = null;
          clock = T0 + 6_000;
          await arrive(customer);
          await pump(120);

          expect(sends).toHaveLength(expected);
          expect((await dispatches(target))[0]!.replyPurpose).toBe('OFFER');
          if (!expected) {
            expect((await dispatches(target))[0]!.suppressionReason).toBe(
              'offer_expired',
            );
          }
        },
      );

      it.each([
        ['live', 600_000, 1],
        ['expired while waiting for its turn', 20_000, 0],
      ])(
        'rechecks a confirmation after the delay: %s',
        async (_case, expiresIn, expected) => {
          verdict = true;
          boot();
          const confirmationId = randomUUID();
          let target!: Line;
          let customer!: Chat;
          reply = {
            text: 'confirmas?',
            validity: { kind: 'confirmation', confirmationId },
            during: async (batch) => {
              await database.db.insert(conversationConfirmations).values({
                tenantId: target.tenantId,
                confirmationId,
                connectionId: target.connectionId,
                conversationId: customer.conversationId,
                requesterId: customer.customerId,
                batchId: batch.batchId,
                command: 'cancelOwnBooking',
                action: {
                  command: 'cancelOwnBooking',
                  bookingId: randomUUID(),
                },
                termsFingerprint: 'a'.repeat(64),
                expiresAt: new Date(T0 + expiresIn),
              });
            },
          };
          target = await line();
          // A manual send keeps the number busy until 37 s.
          clock = T0;
          await manual(target, await chat(target, 'manual'));
          sends = [];
          customer = await chat(target, 'a');
          await arrive(customer);
          await pump(120);

          expect(sends).toHaveLength(expected);
          expect((await dispatches(target))[1]!.replyPurpose).toBe(
            'CONFIRMATION',
          );
        },
      );

      const setCap = (target: Line, newContactsCapped: boolean) =>
        database.db
          .update(channelConnections)
          .set({ newContactsCapped })
          .where(eq(channelConnections.id, target.connectionId));
      const inbox = (target: Line) =>
        runner.runInTenant(target.tenantId, async (scope) => {
          const page = await new DrizzleConversationsQueryRepository({
            attentionAfterMs: 15 * 60_000,
            now,
          }).listConversations(scope, target.tenantId, { limit: 25 });
          return page.items.map((item) => item.pacing);
        });
      /** The turn that prepared the latest reply admitted a command. */
      const admitCommand = async (customer: Chat, batchId: string) => {
        await database.db.insert(conversationAdmissions).values({
          tenantId: customer.tenantId,
          requesterId: customer.customerId,
          command: 'createHold',
          operationId: randomUUID(),
          inputFingerprint: 'a'.repeat(64),
          connectionId: customer.connectionId,
          conversationId: customer.conversationId,
          batchId,
          sourceMessageIds: [randomUUID()],
          controlRevision: 'rev-0',
        });
      };

      it('holds a prepared first contact while a cap lasts and keeps it waiting', async () => {
        const { target } = await prepared();
        await setCap(target, true);
        await pump(30);
        for (const second of [100, 200, 300]) {
          await worker.reconcileDue();
          await pump(second);
        }
        expect(sends).toEqual([]);
        // Held without being rescheduled over and over.
        expect(await dispatches(target)).toMatchObject([
          { dispatchStatus: 'PENDING_SEND', sendGeneration: 0 },
        ]);
        expect(await inbox(target)).toMatchObject([
          { waitingSince: new Date(T0 + 5_000).toISOString() },
        ]);

        await setCap(target, false);
        await worker.reconcileDue();
        await pump(400);
        expect(sentTo()).toEqual(['a']);
      });

      it('drops a reply held by a cap when its number disconnects', async () => {
        const { target } = await prepared();
        await setCap(target, true);
        await database.db
          .update(channelConnections)
          .set({ connectionStatus: 'DISCONNECTED' })
          .where(eq(channelConnections.id, target.connectionId));
        await pump(30);
        expect(await dispatches(target)).toMatchObject([
          { suppressionReason: 'connection_not_ready' },
        ]);
      });

      it('drops a reply held by a cap when a person takes over', async () => {
        const { target, customer } = await prepared();
        await setCap(target, true);
        await pump(60);
        await database.db
          .update(conversations)
          .set({ controlMode: 'HUMAN', handoffKind: 'INDEFINITE' })
          .where(eq(conversations.id, customer.conversationId));
        await setCap(target, false);
        await worker.reconcileDue();
        await pump(100);

        expect(sends).toEqual([]);
        expect(await dispatches(target)).toMatchObject([
          { suppressionReason: 'human_handoff' },
        ]);
      });

      it('keeps the first waiting instant through every regeneration', async () => {
        const { target, customer } = await prepared('a', { text: 'uno' });
        for (let i = 0; i < 4; i += 1) {
          clock += 1_000;
          await arrive(customer);
          // Until the next reply is prepared, just before its send.
          for (let guard = 0; guard < 60; guard += 1) {
            const pending = (await dispatches(target)).filter(
              (d) => d.dispatchStatus === 'PENDING_SEND',
            );
            if ((await batches(target)).length === i + 2 && pending.length) {
              break;
            }
            await pump(seconds() + 1);
          }
          expect(await inbox(target)).toMatchObject([
            { waitingSince: new Date(T0 + 5_000).toISOString() },
          ]);
        }
        expect(sends).toEqual([]);
        expect(await batches(target)).toHaveLength(5);
        await pump(300);
        expect(sends).toHaveLength(1);
      });

      it('keeps the waiting instant when a message arrives while generating', async () => {
        const target = await line();
        const customer = await chat(target, 'a');
        reply = {
          text: 'vieja',
          during: async () => {
            clock += 60_000;
            reply = { text: 'nueva' };
            await arrive(customer);
          },
        };
        await arrive(customer);
        await pump(5);

        expect(await waits(target)).toMatchObject([
          { queuedAt: new Date(T0 + 5_000), regenerationPriority: true },
        ]);
      });

      it('still resumes replies and waits held by a long restriction', async () => {
        const { target } = await prepared('a', { text: 'preparada' });
        await restrict(target);
        const waiting = await chat(target, 'b');
        await arrive(waiting);
        await pump(3 * 86_400);
        expect(sends).toEqual([]);
        expect(await inbox(target)).toMatchObject([
          { requiresAttention: true, replyPending: true },
          { requiresAttention: true, replyPending: true },
        ]);

        await release(target);
        await worker.reconcileDue();
        await pump(3 * 86_400 + 600);
        expect(sentTo().toSorted()).toEqual(['a', 'b']);
      });

      describe('a turn that fails after its reply was dropped', () => {
        /** Dropped by a newer message; the turn that replaces it fails. */
        async function failedReplacement() {
          const seeded = await prepared('a', { text: 'vieja' });
          clock = T0 + 6_000;
          await arrive(seeded.customer);
          reply = null;
          await pump(200);
          return seeded;
        }

        it('asks for attention until a later reply goes out', async () => {
          const { target, customer } = await failedReplacement();
          expect(sends).toEqual([]);
          expect(
            (await batches(target)).map((batch) => batch.status).toSorted(),
          ).toEqual(['COMPLETED', 'FAILED']);
          expect(await dispatches(target)).toMatchObject([
            {
              suppressionReason: 'superseded_by_customer',
              needsAttention: true,
            },
          ]);
          expect(await inbox(target)).toMatchObject([
            {
              waitingSince: new Date(T0 + 5_000).toISOString(),
              requiresAttention: true,
              replyPending: false,
            },
          ]);

          // A new message is waiting: attention stays, and a reply is coming.
          reply = { text: 'nueva' };
          await arrive(customer);
          await worker.reconcileDue();
          await pump(seconds() + 6);
          expect(await inbox(target)).toMatchObject([
            { requiresAttention: true, replyPending: true },
          ]);
          await pump(600);
          expect(sends.map((s) => s.text)).toEqual(['nueva']);
          expect(await inbox(target)).toEqual([undefined]);
        });

        it('asks for attention after an offer that stopped holding', async () => {
          verdict = false;
          boot();
          const { target } = await prepared('a', {
            text: 'oferta',
            validity: slot(T0 + 7_200_000),
          });
          reply = null;
          await pump(200);
          expect(sends).toEqual([]);
          expect(await dispatches(target)).toMatchObject([
            { suppressionReason: 'offer_expired', needsAttention: true },
          ]);
          expect(await inbox(target)).toMatchObject([
            { requiresAttention: true, replyPending: false },
          ]);
        });

        it('never marks a reply that did go out', async () => {
          const { target, customer } = await prepared('a');
          await pump(100);
          expect(sends).toHaveLength(1);
          reply = null;
          await arrive(customer);
          await pump(300);
          expect((await batches(target)).map((b) => b.status)).toContain(
            'FAILED',
          );
          expect(await dispatches(target)).toMatchObject([
            { dispatchStatus: 'ACCEPTED', needsAttention: false },
          ]);
        });
      });

      describe('replies from before pacing', () => {
        const NEW = 'nueva';

        /** An unsent reply as the previous API left it. */
        async function legacy(): Promise<{ target: Line; customer: Chat }> {
          const seeded = await prepared('a', { text: 'vieja' });
          await database.db.update(outboundDispatches).set({
            replyPurpose: null,
            validityRef: null,
            notBefore: null,
            generationMs: null,
          });
          reply = { text: NEW };
          return seeded;
        }
        const texts = () => sends.map((s) => s.text);

        it('answers again when its job was lost', async () => {
          const { target } = await legacy();
          jobs = [];
          clock = T0 + 60_000;
          await worker.reconcileDue();
          await pump(200);

          expect(texts()).toEqual([NEW]);
          expect(await dispatches(target)).toMatchObject([
            {
              dispatchStatus: 'SUPPRESSED',
              suppressionReason: 'unverified_legacy',
              needsAttention: false,
            },
            { dispatchStatus: 'ACCEPTED' },
          ]);
        });

        it('answers again when its job is alive', async () => {
          await legacy();
          await pump(200);
          expect(texts()).toEqual([NEW]);
        });

        const DAY = 86_400;

        it.each([
          ['lost', 30 * DAY],
          ['alive', 30 * DAY],
          ['lost', 16 * 60],
        ])(
          'never answers an old one, its job %s, after %i s',
          async (job, age) => {
            const { target } = await legacy();
            if (job === 'lost') jobs = [];
            clock = T0 + age * 1_000;
            await worker.reconcileDue();
            await pump(age + 300);

            expect(sends).toEqual([]);
            expect(await batches(target)).toHaveLength(1);
            expect(await waits(target)).toEqual([]);
            expect(await dispatches(target)).toMatchObject([
              { suppressionReason: 'unverified_legacy', needsAttention: true },
            ]);
            expect(await inbox(target)).toMatchObject([
              { requiresAttention: true, replyPending: false },
            ]);
          },
        );

        it('never answers an old turn whose draft was recovered now', async () => {
          const { target } = await legacy();
          await database.db
            .update(conversationBatches)
            .set({ deadlineAt: new Date(T0 - DAY * 1_000) });
          await pump(200);
          expect(sends).toEqual([]);
          expect(await dispatches(target)).toMatchObject([
            { needsAttention: true },
          ]);
        });

        it('answers only the new message after an old one', async () => {
          const { target, customer } = await legacy();
          jobs = [];
          clock = T0 + 30 * DAY * 1_000;
          await arrive(customer);
          await worker.reconcileDue();
          await pump(30 * DAY + 300);

          expect(texts()).toEqual([NEW]);
          const all = await batches(target);
          expect(all.map((batch) => batch.messageIds.length)).toEqual([1, 1]);
          expect(await inbox(target)).toEqual([undefined]);
        });

        it('answers the newer message instead', async () => {
          const { target, customer } = await legacy();
          clock = T0 + 6_000;
          await arrive(customer);
          await pump(200);
          expect(texts()).toEqual([NEW]);
          expect(await batches(target)).toHaveLength(2);
        });

        it('is resumed after a restriction', async () => {
          const { target } = await legacy();
          await restrict(target);
          await pump(600);
          expect(await dispatches(target)).toMatchObject([
            { dispatchStatus: 'PENDING_SEND' },
          ]);
          await release(target);
          await pump(900);
          expect(texts()).toEqual([NEW]);
        });

        it('is dropped for good with the AI turned off', async () => {
          const { target } = await legacy();
          await runner.runInTenant(target.tenantId, (scope) =>
            intake.suppressUnbatchedEligibleMessages(scope, {
              tenantId: target.tenantId,
            }),
          );
          await worker.reconcileDue();
          await pump(200);
          expect(sends).toEqual([]);
          expect(await dispatches(target)).toMatchObject([
            { suppressionReason: 'automatic_replies_disabled' },
          ]);
        });

        it('asks for attention, without repeating the turn, after a command', async () => {
          const { target, customer } = await legacy();
          await admitCommand(customer, (await batches(target))[0]!.id);
          await pump(200);

          expect(sends).toEqual([]);
          expect(await batches(target)).toHaveLength(1);
          expect(await dispatches(target)).toMatchObject([
            { dispatchStatus: 'SUPPRESSED', needsAttention: true },
          ]);
          expect(await inbox(target)).toMatchObject([
            {
              waitingSince: new Date(T0 + 5_000).toISOString(),
              requiresAttention: true,
            },
          ]);

          // The conversation is not blocked: the next message is answered.
          await arrive(customer);
          await pump(400);
          expect(texts()).toEqual([NEW]);
        });

        it('never sends the closing of a handoff that a person already has', async () => {
          const { target, customer } = await legacy();
          await database.db
            .update(conversationBatches)
            .set({ status: 'HANDED_OFF' });
          await database.db
            .update(conversations)
            .set({
              controlMode: 'HUMAN',
              handoffKind: 'INDEFINITE',
              escalationReason: 'REQUESTED',
            })
            .where(eq(conversations.id, customer.conversationId));
          await pump(200);

          expect(sends).toEqual([]);
          expect(await waits(target)).toEqual([]);
          expect(await dispatches(target)).toMatchObject([
            { dispatchStatus: 'SUPPRESSED', needsAttention: false },
          ]);
        });
      });

      describe('an offer that stopped holding without a newer message', () => {
        const offer = (): Reply => ({
          text: 'oferta',
          validity: slot(T0 + 7_200_000),
        });

        it('is replaced from the same input, with priority and the same wait', async () => {
          verdict = false;
          boot();
          const { target } = await prepared('a', offer());
          const [before] = await batches(target);
          reply = { text: 'nueva' };
          await pump(8);
          expect(await dispatches(target)).toMatchObject([
            { suppressionReason: 'offer_expired', needsAttention: false },
            { dispatchStatus: 'PENDING_SEND' },
          ]);
          // Answered at once, and still waiting since the first message.
          expect(await inbox(target)).toMatchObject([
            { waitingSince: new Date(T0 + 5_000).toISOString() },
          ]);

          await pump(200);
          expect(sends.map((s) => s.text)).toEqual(['nueva']);
          const after = await batches(target);
          expect(after).toHaveLength(2);
          expect(after.find((b) => b.id !== before!.id)!.messageIds).toEqual(
            before!.messageIds,
          );
        });

        it('stops after a few failures in a row and asks for attention', async () => {
          verdict = false;
          boot();
          const { target, customer } = await prepared('a', offer());
          await pump(800);

          expect(sends).toEqual([]);
          expect(await batches(target)).toHaveLength(3);
          expect(await waits(target)).toEqual([]);
          expect(
            (await dispatches(target)).map((d) => d.needsAttention),
          ).toEqual([false, false, true]);
          expect(await inbox(target)).toMatchObject([
            {
              waitingSince: new Date(T0 + 5_000).toISOString(),
              requiresAttention: true,
            },
          ]);

          // A new message starts the count again and clears the mark.
          verdict = true;
          await arrive(customer);
          await pump(1_100);
          expect(sends).toHaveLength(1);
          await database.db.insert(messages).values({
            tenantId: target.tenantId,
            connectionId: target.connectionId,
            conversationId: customer.conversationId,
            direction: 'OUTBOUND',
            authorKind: 'AI',
            technicalOrigin: 'test',
            authorshipEvidence: 'test',
            contentKind: 'TEXT',
            receivedAt: now(),
            timelinessInstant: now(),
            timelinessBasis: 'RECEIVED_AT',
            occurredAt: now(),
          });
          expect(await inbox(target)).toEqual([undefined]);
        });

        it('is never run again after its turn admitted a command', async () => {
          verdict = false;
          boot();
          const { target, customer } = await prepared('a', offer());
          await admitCommand(customer, (await batches(target))[0]!.id);
          await pump(200);

          expect(sends).toEqual([]);
          expect(await batches(target)).toHaveLength(1);
          expect(await dispatches(target)).toMatchObject([
            { suppressionReason: 'offer_expired', needsAttention: true },
          ]);
        });

        it('leaves the mark when a person takes the conversation', async () => {
          verdict = false;
          boot();
          const { target, customer } = await prepared('a', offer());
          await admitCommand(customer, (await batches(target))[0]!.id);
          await pump(200);
          await database.db
            .update(conversations)
            .set({ controlRevision: 2 })
            .where(eq(conversations.id, customer.conversationId));
          expect(await inbox(target)).toEqual([undefined]);
        });
      });

      describe('typing', () => {
        const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

        it.each([
          ['refused', rejectedOutcome],
          ['uncertain', unknownOutcome],
        ])('stops after a %s send', async (_case, outcome) => {
          presence = fakePresence();
          boot();
          await prepared();
          await settle();
          outcomes = [outcome];
          await pump(20);
          await settle();
          expect(signals.slice(-2)).toEqual(['send', 'stop']);
        });

        it('stops when the provider call fails', async () => {
          presence = fakePresence();
          boot();
          await prepared();
          await settle();
          outcomes = [
            // The double throws while reading it.
            new Proxy({} as SendOutcome, {
              get: (_target, key) => {
                if (key === 'then') throw new Error('socket closed');
                return undefined;
              },
            }),
          ];
          await pump(20);
          await settle();
          expect(signals.slice(-2)).toEqual(['send', 'stop']);
        });

        it('never lands a late renewal after the message', async () => {
          presence = fakePresence();
          boot();
          const { target } = await prepared();
          await settle();
          const [dispatch] = await dispatches(target);
          // Early: held back and renewed, but the provider is slow.
          let release!: () => void;
          typingGate = new Promise((resolve) => (release = resolve));
          clock = T0 + 6_000;
          signals = [];
          await outbound.executeDispatch(target.tenantId, dispatch!.id);
          await settle();
          clock = T0 + 30_000;
          const sending = outbound.executeDispatch(
            target.tenantId,
            dispatch!.id,
          );
          await settle();
          expect(signals).toEqual([]);
          release();
          await sending;
          await settle();
          expect(signals).toEqual(['start', 'send']);
        });
      });

      it('lists the conversations that need attention first, across pages', async () => {
        const target = await line();
        const ids: string[] = [];
        // c0 is the oldest; c0 and c3 have waited longer than the limit.
        for (let i = 0; i < 6; i += 1) {
          const entry = await chat(target, `c${i}`);
          ids.push(entry.conversationId);
          await database.db
            .update(conversations)
            .set({ lastMessageAt: new Date(T0 + i * 1_000) })
            .where(eq(conversations.id, entry.conversationId));
          const waited = { 0: 20, 3: 16, 4: 14 }[i];
          if (waited) {
            await database.db.insert(conversationReplyWaits).values({
              tenantId: target.tenantId,
              connectionId: target.connectionId,
              conversationId: entry.conversationId,
              queuedAt: new Date(T0 - waited * 60_000),
              inboundGeneration: 0,
              controlRevision: 'rev-0',
              quietUntil: new Date(T0),
            });
          }
        }
        const page = (paced: boolean, cursor?: string) =>
          runner.runInTenant(target.tenantId, (scope) =>
            new DrizzleConversationsQueryRepository(
              paced ? { attentionAfterMs: 15 * 60_000, now } : null,
            ).listConversations(scope, target.tenantId, {
              limit: 2,
              ...(cursor && { cursor }),
            }),
          );
        const walk = async (paced: boolean, onPage?: () => void) => {
          const seen: string[] = [];
          let cursor: string | undefined;
          do {
            const result = await page(paced, cursor);
            seen.push(...result.items.map((i) => `c${ids.indexOf(i.id)}`));
            cursor = result.nextCursor ?? undefined;
            onPage?.();
          } while (cursor);
          return seen;
        };

        expect(await walk(true)).toEqual(['c3', 'c0', 'c5', 'c4', 'c2', 'c1']);
        // c4 crosses the limit between pages: nothing is repeated or skipped.
        expect(
          await walk(true, () => {
            clock += 120_000;
          }),
        ).toEqual(['c3', 'c0', 'c5', 'c4', 'c2', 'c1']);
        expect(await walk(true)).toEqual(['c4', 'c3', 'c0', 'c5', 'c2', 'c1']);
        expect(await walk(false)).toEqual(['c5', 'c4', 'c3', 'c2', 'c1', 'c0']);

        // A cursor from before this order still works, after the first group.
        const old = Buffer.from(
          JSON.stringify({
            ts: new Date(T0 + 2_000).toISOString(),
            id: ids[2],
          }),
        ).toString('base64url');
        expect((await page(true, old)).items.map((i) => i.id)).toEqual([
          ids[1],
        ]);
      });

      it('counts a phone reply once, at its own time, never moving back', async () => {
        const target = await line();
        const customer = await chat(target, 'a');
        const native = (id: string, at: number) =>
          runner.runInTenant(target.tenantId, (scope) =>
            sendPacing.recordNativeInScope(scope, {
              tenantId: target.tenantId,
              connectionId: target.connectionId,
              externalIdentityId: customer.identityId,
              providerMessageId: id,
              occurredAt: new Date(T0 + at),
              known: false,
            }),
          );
        clock = T0 + 10_000;
        await native('m1', 8_000);
        await native('m1', 9_000);
        await native('m0', -600_000);

        expect(await activity(target)).toHaveLength(2);
        expect((await pacingRow(target)).nextSendAt).toEqual(
          new Date(T0 + 38_000),
        );
      });

      it('enforces the twenty new contacts again at the send', async () => {
        const { target } = await prepared();
        for (let i = 0; i < 20; i += 1) {
          const other = await chat(target, `n${i}`);
          await database.db.insert(connectionReplyActivity).values({
            tenantId: target.tenantId,
            connectionId: target.connectionId,
            externalIdentityId: other.identityId,
            kind: 'NATIVE',
            occurredAt: new Date(T0 - 600_000),
            firstContact: true,
            gapMs: 0,
            providerMessageId: `m${i}`,
          });
        }
        await pump(2_999);
        expect(sends).toEqual([]);
        await pump(3_100);
        expect(sentAt()).toEqual([3_000]);
      });

      it('does not count a contact twice against the ceiling', async () => {
        const { target, customer } = await prepared();
        for (let i = 0; i < 20; i += 1) {
          const other = i === 0 ? customer : await chat(target, `n${i}`);
          await database.db.insert(connectionReplyActivity).values({
            tenantId: target.tenantId,
            connectionId: target.connectionId,
            externalIdentityId: other.identityId,
            kind: 'NATIVE',
            occurredAt: new Date(T0 - 600_000),
            firstContact: true,
            gapMs: 0,
            providerMessageId: `m${i}`,
          });
        }
        await pump(60);
        expect(sentAt()).toEqual([8]);
      });

      it('spaces each number and tenant on its own', async () => {
        reply = { text: 'Hola' };
        const lineA = await line(tenantA);
        const lineB = await line(tenantB);
        await arrive(await chat(lineA, 'a'));
        await arrive(await chat(lineB, 'b'));
        await pump(20);

        expect(sentAt()).toEqual([8, 8]);
      });

      it('shows the wait in the inbox and asks for attention at 15 minutes', async () => {
        const { target } = await prepared();
        const query = (paced: boolean, tenantId = target.tenantId) =>
          runner.runInTenant(tenantId, async (scope) => {
            const repository = new DrizzleConversationsQueryRepository(
              paced ? { attentionAfterMs: 15 * 60_000, now } : null,
            );
            const page = await repository.listConversations(scope, tenantId, {
              limit: 25,
            });
            return page.items.map((item) => item.pacing);
          });
        await observations.apply(target, {
          source: 'webhook',
          status: 'CONNECTED',
          signals: { restriction: 'active' },
          observedAt: now(),
        });
        const since = new Date(T0 + 5_000).toISOString();

        clock = T0 + 5_000 + 14 * 60_000;
        expect(await query(true)).toEqual([
          {
            waitingSince: since,
            elapsedMinutes: 14,
            requiresAttention: false,
            replyPending: true,
          },
        ]);
        clock = T0 + 5_000 + 16 * 60_000;
        expect(await query(true)).toMatchObject([
          { elapsedMinutes: 16, requiresAttention: true, replyPending: true },
        ]);
        expect(await query(false)).toEqual([undefined]);
        expect(await query(true, tenantB)).toEqual([]);

        await database.db
          .update(conversations)
          .set({ controlMode: 'HUMAN', handoffKind: 'INDEFINITE' });
        expect(await query(true)).toEqual([undefined]);
      });

      describe('similar replies', () => {
        const TEXT = 'Hola, ¿en qué podemos ayudarte?';
        const HOUR = 3_600_000;

        /** An automatic (or manual) reply submitted `ago` ms ago. */
        async function sent(
          target: Line,
          body: string,
          ago: number,
          sourceKind: 'AI_REPLY' | 'CRM_MANUAL' = 'AI_REPLY',
          dispatchStatus:
            'ACCEPTED' | 'READ' | 'UNKNOWN' | 'SUBMITTING' = 'ACCEPTED',
        ) {
          const customer = await chat(target, randomUUID(), { known: true });
          await database.db.insert(outboundDispatches).values({
            tenantId: target.tenantId,
            connectionId: target.connectionId,
            conversationId: customer.conversationId,
            sourceKind,
            ...(sourceKind === 'CRM_MANUAL' && {
              authorMembershipId: membershipA,
            }),
            recipientExternalId: `${customer.name}@lid`,
            body,
            attemptId: randomUUID(),
            correlationRef: randomUUID(),
            authorizationRevision: 'rev-0',
            dispatchStatus,
            submittedAt: new Date(clock - ago),
          });
        }

        const dispatchOf = async (target: Line, id: string) =>
          (await dispatches(target)).find((d) => d.id === id);

        /** The reply prepared for `name`, claimed once it is otherwise due. */
        async function claimed(target: Line, name = 'a', text = TEXT) {
          reply ??= { text };
          const customer = await chat(target, name, { known: true });
          await arrive(customer);
          await pump(seconds() + 9);
          const [dispatch] = (await dispatches(target)).filter(
            (d) => d.conversationId === customer.conversationId,
          );
          return { customer, dispatch: dispatch! };
        }

        it('waits once, and keeps the same delay across a restart', async () => {
          const target = await line();
          await sent(target, TEXT, 60_000);
          const { dispatch } = await claimed(target);

          // Due at 8 s; the middle of 30 to 60 s is added from there.
          expect(dispatch).toMatchObject({
            dispatchStatus: 'PENDING_SEND',
            similarityCheckedAt: new Date(T0 + 8_000),
            extraDelayMs: 45_000,
          });
          boot();
          // A job that runs early only waits again, with the same record.
          await outbound.executeDispatch(target.tenantId, dispatch.id);
          await pump(52);
          expect(sends).toEqual([]);
          await pump(200);

          expect(sends).toMatchObject([{ name: 'a', at: 53, text: TEXT }]);
          expect(await dispatchOf(target, dispatch.id)).toMatchObject({
            dispatchStatus: 'ACCEPTED',
            similarityCheckedAt: new Date(T0 + 8_000),
            extraDelayMs: 45_000,
          });
        });

        it('records a negative check as zero and sends on time', async () => {
          const target = await line();
          await sent(target, 'Te esperamos el viernes a las 10', 60_000);
          const { dispatch } = await claimed(target);

          expect(sends).toMatchObject([{ at: 8 }]);
          expect(dispatch).toMatchObject({
            similarityCheckedAt: new Date(T0 + 8_000),
            extraDelayMs: 0,
          });
        });

        it('delays the second of two similar drafts prepared together', async () => {
          reply = { text: TEXT };
          const target = await line();
          await arrive(await chat(target, 'a', { known: true }));
          await arrive(await chat(target, 'b', { known: true }));
          await pump(5);
          await pump(300);

          expect(sends).toHaveLength(2);
          expect(sends[1]!.at - sends[0]!.at).toBeGreaterThanOrEqual(45);
          expect(
            (await dispatches(target))
              .map((d) => d.extraDelayMs)
              .toSorted((a, b) => a! - b!),
          ).toEqual([0, 45_000]);
        });

        it('compares with the last twenty replies only', async () => {
          const target = await line();
          await sent(target, TEXT, 30 * 60_000);
          for (let i = 0; i < 20; i += 1) {
            await sent(target, `otra respuesta ${i}`, 10_000 + i);
          }
          await claimed(target);
          expect(sends).toHaveLength(1);

          const within = await line();
          await sent(within, TEXT, 30 * 60_000);
          for (let i = 0; i < 19; i += 1) {
            await sent(within, `otra respuesta ${i}`, 10_000 + i);
          }
          const { dispatch } = await claimed(within, 'within');
          expect(dispatch.extraDelayMs).toBe(45_000);
        });

        it('compares with the previous hour only', async () => {
          const target = await line();
          // Both ages counted from the check at 8 s.
          await sent(target, TEXT, HOUR - 8_000);
          expect((await claimed(target)).dispatch.extraDelayMs).toBe(0);

          const within = await line();
          await sent(within, TEXT, HOUR - 60_000, 'AI_REPLY', 'READ');
          expect((await claimed(within, 'within')).dispatch.extraDelayMs).toBe(
            45_000,
          );
        });

        it('compares with a reply the provider has not answered yet', async () => {
          const target = await line();
          await sent(target, TEXT, 3_000, 'AI_REPLY', 'SUBMITTING');
          expect((await claimed(target)).dispatch).toMatchObject({
            dispatchStatus: 'PENDING_SEND',
            extraDelayMs: 45_000,
          });
        });

        it('keeps one window and one limit with replies in flight', async () => {
          const old = await line();
          await sent(old, TEXT, HOUR - 8_000, 'AI_REPLY', 'SUBMITTING');
          expect((await claimed(old)).dispatch.extraDelayMs).toBe(0);

          for (const [others, extraDelayMs] of [
            [20, 0],
            [19, 45_000],
          ] as const) {
            const target = await line();
            await sent(target, TEXT, 60_000, 'AI_REPLY', 'SUBMITTING');
            for (let i = 0; i < others; i += 1) {
              await sent(target, `otra respuesta ${i}`, 10_000 + i);
            }
            expect(
              (await claimed(target, `n${others}`)).dispatch.extraDelayMs,
            ).toBe(extraDelayMs);
          }
        });

        it('lets a different reply of the number go out meanwhile', async () => {
          const target = await line();
          await sent(target, TEXT, 60_000);
          const { dispatch } = await claimed(target);
          expect(dispatch.extraDelayMs).toBe(45_000);

          reply = { text: 'Te esperamos el viernes a las 10' };
          await arrive(await chat(target, 'b', { known: true }));
          await pump(40);
          expect(sends).toMatchObject([{ name: 'b' }]);

          // The held one still goes out when its own wait ends.
          await pump(200);
          expect(sends).toMatchObject([
            { name: 'b' },
            { name: 'a', at: 53, text: TEXT },
          ]);
        });

        it('ignores other numbers, tenants, manual and unproven replies', async () => {
          await sent(
            await line(tenantA),
            TEXT,
            60_000,
            'AI_REPLY',
            'SUBMITTING',
          );
          await sent(await line(tenantA), TEXT, 60_000);
          await sent(await line(tenantB), TEXT, 60_000);
          const target = await line(tenantA);
          await sent(target, TEXT, 60_000, 'CRM_MANUAL');
          await sent(target, TEXT, 60_000, 'AI_REPLY', 'UNKNOWN');

          expect((await claimed(target)).dispatch.extraDelayMs).toBe(0);
        });

        it('neither delays nor checks a manual reply', async () => {
          const target = await line();
          await sent(target, 'manual', 60_000);
          const customer = await chat(target, 'm', { known: true });
          await manual(target, customer);

          expect(sends).toMatchObject([{ at: 0, text: 'manual' }]);
          expect(
            (await dispatches(target)).find(
              (d) => d.conversationId === customer.conversationId,
            ),
          ).toMatchObject({
            similarityCheckedAt: null,
            extraDelayMs: null,
          });
        });

        it('drops an offer that stopped holding during the extra wait', async () => {
          verdict = true;
          boot();
          const target = await line();
          await sent(target, TEXT, 60_000);
          reply = {
            text: TEXT,
            validity: {
              kind: 'offer',
              slots: [
                {
                  serviceId: randomUUID(),
                  resource: { mode: 'ANY' },
                  startAt: new Date(T0 + 30_000).toISOString(),
                },
              ],
            },
          };
          const { dispatch } = await claimed(target);
          expect(dispatch.extraDelayMs).toBe(45_000);
          reply = { text: 'Ese horario ya pasó' };
          await pump(300);

          expect(sends.map((s) => s.text)).toEqual(['Ese horario ya pasó']);
          expect(await dispatchOf(target, dispatch.id)).toMatchObject({
            dispatchStatus: 'SUPPRESSED',
            suppressionReason: 'offer_expired',
          });
        });

        it('regenerates when the customer writes during the extra wait', async () => {
          const target = await line();
          await sent(target, TEXT, 60_000);
          const { customer } = await claimed(target);
          reply = { text: 'Claro, decime qué día' };
          await arrive(customer);
          await pump(300);

          expect(sends.map((s) => s.text)).toEqual(['Claro, decime qué día']);
        });

        it('never writes a reply body to the logs or the jobs', async () => {
          const lines: unknown[] = [];
          const spies = [
            ...(['log', 'warn', 'error', 'debug', 'verbose'] as const).map(
              (level) =>
                vi
                  .spyOn(Logger.prototype, level)
                  .mockImplementation((...args: unknown[]) => {
                    lines.push(args);
                  }),
            ),
            ...(['log', 'info', 'warn', 'error', 'debug'] as const).map(
              (level) =>
                vi.spyOn(console, level).mockImplementation((...args) => {
                  lines.push(args);
                }),
            ),
            ...[process.stdout, process.stderr].map((stream) =>
              vi.spyOn(stream, 'write').mockImplementation((chunk) => {
                lines.push(String(chunk));
                return true;
              }),
            ),
          ];
          try {
            const target = await line();
            await sent(target, TEXT, 60_000);
            await claimed(target);
            await pump(200);
          } finally {
            for (const spy of spies) spy.mockRestore();
          }

          expect(sends).toHaveLength(1);
          expect(JSON.stringify([lines, jobs])).not.toContain('ayudarte');
        });
      });

      it('reschedules an early send through the real pg-boss scheduler', async () => {
        await migrateJobsSchema(isolatedUrl.toString(), 'pgboss');
        const config = readPgBossRuntimeConfig({
          JOBS_ENABLED: 'true',
          PGBOSS_POLLING_INTERVAL_SECONDS: '0.5',
        });
        const boss = createRuntimePgBoss(isolatedUrl.toString(), config);
        const jobWorker = new PgBossWorkerService(boss, config, {
          queues: ['conversation.reply-dispatch.v1'],
        });
        const real = new PgBossSchedulerAdapter(boss);
        const policy = new WahaReplyPacingPolicy(
          readWahaPacingConfig({
            WAHA_PACING_NEW_GAP_MIN_SECONDS: '1',
            WAHA_PACING_NEW_GAP_MAX_SECONDS: '1',
            // Both replies say the same: the second also waits for it.
            WAHA_PACING_EXTRA_MIN_SECONDS: '1',
            WAHA_PACING_EXTRA_MAX_SECONDS: '1',
          }),
        );
        const sentTimes: number[] = [];
        const realOutbound = new OutboundDispatchService(
          runner,
          intake,
          real,
          new ScriptedTransport((command) => {
            sentTimes.push(Date.now());
            return Promise.resolve({
              kind: 'accepted',
              providerMessageId: randomUUID(),
              correlationRef: command.correlationRef,
              acceptedAt: new Date().toISOString(),
            });
          }),
          undefined,
          null,
          new SendPacingService(
            runner,
            intake,
            queue,
            real,
            policy,
            new ReplyPacingService(runner, intake, queue, real, policy),
          ),
        );
        jobWorker.registerHandler(
          'conversation.reply-dispatch.v1',
          async (action) => {
            await realOutbound.executeDispatch(
              action.tenantId,
              action.targetId,
              action.generation,
            );
          },
        );
        try {
          reply = { text: 'Hola' };
          const target = await line();
          await arrive(await chat(target, 'a'));
          await arrive(await chat(target, 'b'));
          await pump(5);
          await database.db
            .update(outboundDispatches)
            .set({ notBefore: new Date() });
          await jobWorker.start();
          for (const dispatch of await dispatches(target)) {
            await runner.runInTenant(target.tenantId, (scope) =>
              real.enqueue(
                scope,
                createScheduledAction({
                  tenantId: target.tenantId,
                  kind: 'conversation.reply-dispatch.v1',
                  targetId: dispatch.id,
                  generation: dispatch.attemptId,
                  dueAt: new Date().toISOString(),
                }),
              ),
            );
          }

          await vi.waitFor(() => expect(sentTimes).toHaveLength(2), {
            timeout: 15_000,
            interval: 100,
          });
          expect(sentTimes[1]! - sentTimes[0]!).toBeGreaterThanOrEqual(900);
        } finally {
          await jobWorker.stop();
        }
      });
    });
  },
);
