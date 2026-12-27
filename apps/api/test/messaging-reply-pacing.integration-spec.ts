// Real PostgreSQL suite for the reply queue (delivery B1, #355): admission
// before generation, concurrency, rollback, lost jobs and restart at each
// boundary, takeover, restriction, urgency and tenant isolation. The clock and
// randomness are injected and the scheduler is driven by the test; no provider
// or model is called.

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  bookings,
  channelConnections,
  channelExternalIdentities,
  connectionPacing,
  connectionReplyActivity,
  connectionReplyContacts,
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { MessagingWorkerService } from '../src/modules/messaging/application/use-cases/messaging-worker.service.js';
import { ReplyPacingService } from '../src/modules/messaging/application/use-cases/reply-pacing.service.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  createScheduledAction,
  type ScheduledAction,
} from '../src/platform/jobs/index.js';
import { DrizzleTransactionRunner } from '../src/platform/transactions/drizzle-transaction-runner.js';
import { ConversationOrchestrationService } from '../src/workflows/messaging/conversation-orchestration.service.js';
import { ReplyPacingCoordinator } from '../src/workflows/messaging/reply-pacing.coordinator.js';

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
      const outbound = {} as never;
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
          runBatch: () =>
            Promise.resolve({
              kind: 'failed',
              failure: { code: 'unavailable' },
            }),
        } as never,
        outbound,
        {} as never,
        { recoverOutcome: () => Promise.resolve(null) } as never,
        {} as never,
        { projectPending: () => Promise.resolve() } as never,
        undefined,
        now,
        null,
        pacing,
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
  },
);
