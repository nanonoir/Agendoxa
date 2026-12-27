// Real PostgreSQL 18 evidence for persisted confirmations (AGT-02 Q3, INT-Q-03):
// issue, presentation, dispatch, attribution, consent and one atomic consumption.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  availabilityCalendars,
  availabilityRules,
  bookingEvents,
  bookingOperationResults,
  bookingPolicies,
  customerRestrictions,
  roles,
  tenantMemberships,
  users,
  bookings,
  resources,
  services,
  serviceResources,
  slotClaims,
  conversationAdmissions,
  conversationBatches,
  conversationConfirmations,
  conversations,
  createDatabase,
  customers,
  type DatabaseConnection,
  messages,
  tenants,
} from '@agendoxa/database';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import type { CustomerToolExecutor } from '../src/modules/agent/tools/contracts.js';
import { CUSTOMER_TOOL_EXECUTOR } from '../src/workflows/messaging/messaging-agent-workflow.module.js';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DrizzleChannelConnectionRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-channel-connection.repository.js';
import { DrizzleConfirmationEvidence } from '../src/modules/messaging/adapters/out/persistence/drizzle-confirmation-evidence.js';
import { DrizzleConversationAdmissionRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-admission.repository.js';
import { DrizzleConversationArtifactRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-artifact.repository.js';
import { DrizzleConversationConfirmationRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-confirmation.repository.js';
import { DrizzleMessagingIntakeRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-messaging-intake.repository.js';
import { ConversationAdmissionService } from '../src/modules/messaging/application/use-cases/conversation-admission.service.js';
import { ConversationConfirmationService } from '../src/modules/messaging/application/use-cases/conversation-confirmation.service.js';
import { HandoffControlsService } from '../src/modules/messaging/application/use-cases/handoff-controls.service.js';
import type {
  ConfirmationAction,
  ConfirmationCommand,
  IssueConfirmationInput,
} from '../src/modules/messaging/contracts/confirmation-reply.js';
import type { ConversationAdmissionRequest } from '../src/modules/messaging/contracts/conversation-admission.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import { DrizzleTransactionRunner } from '../src/platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../src/platform/transactions/transaction-runner.js';

import { DrizzleBookingCancellationRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-cancellation-repository.js';
import { DrizzleBookingOperationStore } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-operation-store.js';
import { DrizzleBookingReadRepository } from '../src/modules/bookings/adapters/out/persistence/drizzle-booking-read-repository.js';
import { DrizzleBookingPolicyRepository } from '../src/modules/catalog/adapters/out/persistence/drizzle-booking-policy-repository.js';
import { ReadEffectiveBookingPolicy } from '../src/modules/catalog/application/use-cases/read-effective-booking-policy.js';
import { DrizzleCustomerRestrictions } from '../src/modules/customers/adapters/out/persistence/drizzle-customer-restrictions.js';
import {
  HoldLifecycle,
  holdTermsFingerprint,
} from '../src/workflows/application/use-cases/hold-lifecycle.js';
import { createScheduledAction } from '../src/platform/jobs/index.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import {
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
} from '../src/platform/jobs/pg-boss-config.js';
import { PgBossSchedulerAdapter } from '../src/platform/jobs/pg-boss-scheduler.adapter.js';
import { PgBossWorkerService } from '../src/platform/jobs/pg-boss-worker.service.js';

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
const suffix = randomUUID().replaceAll('-', '');
const databaseName = `agendoxa_confirmation_it_${suffix}`;
const upgradeName = `agendoxa_confirmation_up_${suffix}`;
const urlFor = (name: string) => {
  const url = new URL(testUrl);
  url.pathname = `/${name}`;
  return url.toString();
};

const TERMS = 'c'.repeat(64);
const QUESTION = '¿Confirmás la operación?';

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe('conversation confirmations (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  const intake = () => new DrizzleMessagingIntakeRepository(database.db);
  const artifacts = new DrizzleConversationArtifactRepository();
  const records = new DrizzleConversationConfirmationRepository();
  let database: DatabaseConnection;
  let transactions: DrizzleTransactionRunner;
  let controls: HandoffControlsService;
  let confirmations: ConversationConfirmationService;
  let admissions: ConversationAdmissionService;
  let created = false;

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migration = spawnSync('pnpm', ['exec', 'tsx', 'scripts/migrate.ts'], {
      cwd: databasePackage,
      env: { ...process.env, DATABASE_URL: urlFor(databaseName) },
      shell: process.platform === 'win32',
      encoding: 'utf8',
    });
    if (migration.status !== 0)
      throw new Error(migration.stderr || migration.stdout);
    database = createDatabase(urlFor(databaseName));
    transactions = new DrizzleTransactionRunner(
      database.pool,
      new DrizzleTenantGuard(),
    );
    const connections = new DrizzleChannelConnectionRepository(database.db);
    controls = new HandoffControlsService(
      transactions,
      {
        require: () => Promise.resolve(),
        requireInScope: () => Promise.resolve(),
      },
      connections,
      intake(),
      {
        enqueue: () => Promise.reject(new Error('unexpected enqueue')),
        cancel: () => Promise.reject(new Error('unexpected cancel')),
      },
      { record: () => Promise.resolve() },
    );
    confirmations = new ConversationConfirmationService(
      intake(),
      artifacts,
      records,
      new DrizzleConfirmationEvidence(),
    );
    admissions = new ConversationAdmissionService(
      controls,
      connections,
      intake(),
      new DrizzleConversationAdmissionRepository(),
      confirmations,
      records,
    );
  }, 30_000);

  afterAll(async () => {
    await database?.close();
    if (created) {
      for (const name of [databaseName, upgradeName]) {
        await adminPool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      }
    }
    await adminPool.end();
  });

  const run = <T>(
    tenantId: string,
    work: (scope: TransactionScope) => Promise<T>,
  ) => transactions.runInTenant(tenantId, work);

  /** A tenant whose first batch is running on one customer message. */
  async function seed(db = database.db) {
    const ids = {
      tenantId: randomUUID(),
      connectionId: randomUUID(),
      conversationId: randomUUID(),
      requesterId: randomUUID(),
      batchId: randomUUID(),
    };
    const identityId = randomUUID();
    await db.insert(tenants).values({
      id: ids.tenantId,
      name: 'Negocio ficticio',
      slug: `confirmation-${ids.tenantId}`,
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      aiEnabled: true,
    });
    await db.insert(customers).values({
      id: ids.requesterId,
      tenantId: ids.tenantId,
      phone: null,
      fullName: null,
    });
    // Raw SQL: this seed also runs on the 0023 schema, and a Drizzle insert
    // names every current column, including ones added later.
    await db.execute(
      sql`INSERT INTO channel_connections
            (id, tenant_id, label, provider_instance_key, phone_number,
             scope_kind, connection_status, webhook_credential_ref)
          VALUES (${ids.connectionId}, ${ids.tenantId}, 'Linea de prueba',
            ${ids.connectionId},
            ${`+${Date.now()}${Math.floor(Math.random() * 90 + 10)}`},
            'GENERAL', 'CONNECTED', 'ref-test')`,
    );
    await db.execute(
      sql`INSERT INTO channel_external_identities
            (id, tenant_id, connection_id, external_sender_id, customer_id)
          VALUES (${identityId}, ${ids.tenantId}, ${ids.connectionId},
            'sender@lid', ${ids.requesterId})`,
    );
    await db.insert(conversations).values({
      id: ids.conversationId,
      tenantId: ids.tenantId,
      connectionId: ids.connectionId,
      externalIdentityId: identityId,
      externalSenderId: 'sender@lid',
      customerId: ids.requesterId,
    });
    const messageId = await addBatch(ids, ids.batchId, 1, {
      body: 'Quiero cambiar mi turno',
      at: new Date(Date.now() - 60_000),
      db,
    });
    return { ...ids, messageId };
  }

  type Seed = Awaited<ReturnType<typeof seed>>;
  type Ids = Omit<Seed, 'messageId'>;

  async function addBatch(
    ids: Ids,
    batchId: string,
    generation: number,
    options: {
      body: string;
      at?: Date;
      quoted?: string;
      db?: DatabaseConnection['db'];
    },
  ): Promise<string> {
    const db = options.db ?? database.db;
    const messageId = randomUUID();
    const at = options.at ?? new Date(Date.now() + 1_000);
    // Raw SQL for the same reason as in `seed`.
    await db.execute(
      sql`INSERT INTO conversation_batches
            (id, tenant_id, connection_id, conversation_id, inbound_generation,
             control_revision, message_ids, status, deadline_at)
          VALUES (${batchId}, ${ids.tenantId}, ${ids.connectionId},
            ${ids.conversationId}, ${generation}, 'rev-1',
            ${JSON.stringify([messageId])}::jsonb, 'RUNNING',
            ${new Date(at.getTime() + 30_000).toISOString()})`,
    );
    // The newest batch is the conversation's current inbound generation.
    await db
      .update(conversations)
      .set({ inboundGeneration: generation })
      .where(eq(conversations.id, ids.conversationId));
    await db.insert(messages).values({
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
      quotedProviderMessageId: options.quoted ?? null,
      contentKind: 'TEXT',
      body: options.body,
      receivedAt: at,
      timelinessInstant: at,
      timelinessBasis: 'RECEIVED_AT',
      occurredAt: at,
    });
    return messageId;
  }

  function actionFor(command: ConfirmationCommand): ConfirmationAction {
    const bookingId = randomUUID();
    return command === 'rescheduleOwnBooking'
      ? {
          command,
          bookingId,
          slot: {
            serviceId: randomUUID(),
            resource: { mode: 'SPECIFIC', resourceId: randomUUID() },
            startAt: '2026-12-20T13:00:00.000Z',
          },
        }
      : { command, bookingId };
  }

  function issueInput(
    ids: Ids,
    command: ConfirmationCommand,
    overrides: Partial<IssueConfirmationInput> = {},
  ): IssueConfirmationInput {
    return {
      tenantId: ids.tenantId,
      connectionId: ids.connectionId,
      conversationId: ids.conversationId,
      requesterId: ids.requesterId,
      batchId: ids.batchId,
      confirmationId: randomUUID(),
      action: actionFor(command),
      termsFingerprint: TERMS,
      expiresAt: new Date(Date.now() + 600_000),
      ...overrides,
    };
  }

  const issue = (input: IssueConfirmationInput) =>
    run(input.tenantId, (scope) => confirmations.issueInScope(scope, input));

  const draft = (ids: Ids, content: string) =>
    run(ids.tenantId, (scope) =>
      artifacts.insertIfAbsent(scope, {
        tenantId: ids.tenantId,
        conversationId: ids.conversationId,
        batchId: ids.batchId,
        kind: 'REPLY_DRAFT',
        controlRevision: 'rev-1',
        batchFingerprint: 'fingerprint',
        content,
      }),
    );

  /** Issued, presented, dispatched and accepted by the provider. */
  async function present(
    ids: Ids,
    command: ConfirmationCommand,
    overrides: Partial<IssueConfirmationInput> = {},
    alreadyIssued = false,
  ) {
    const input = issueInput(ids, command, overrides);
    const text = input.lateAcceptance
      ? `${QUESTION} ${input.lateAcceptance.notice}`
      : QUESTION;
    expect(await issue(input)).toBe(alreadyIssued ? 'replayed' : 'issued');
    const artifact = await draft(ids, text);
    const dispatchId = randomUUID();
    const providerMessageId = `out-${dispatchId}`;
    await run(ids.tenantId, async (scope) => {
      expect(
        await confirmations.bindPresentationInScope(scope, {
          ...input,
          artifactId: artifact.id,
          presentedText: text,
        }),
      ).toBe(true);
      await intake().createOutboundDispatch(scope, {
        id: dispatchId,
        tenantId: ids.tenantId,
        connectionId: ids.connectionId,
        conversationId: ids.conversationId,
        batchId: ids.batchId,
        sourceKind: 'AI_REPLY',
        recipientExternalId: 'sender@lid',
        body: text,
        attemptId: randomUUID(),
        correlationRef: randomUUID(),
        authorizationRevision: 'rev-1',
        now: new Date(),
      });
      await confirmations.bindDispatchInScope(scope, { ...ids, dispatchId });
    });
    await run(ids.tenantId, (scope) =>
      intake().claimDispatchForSubmission(
        scope,
        ids.tenantId,
        dispatchId,
        new Date(),
      ),
    );
    await run(ids.tenantId, (scope) =>
      intake().recordSubmissionOutcome(scope, {
        tenantId: ids.tenantId,
        dispatchId,
        outcome: {
          kind: 'accepted',
          providerMessageId,
          acceptedAt: new Date(),
        },
        now: new Date(),
      }),
    );
    await database.db
      .update(conversationBatches)
      .set({ status: 'COMPLETED' })
      .where(eq(conversationBatches.id, ids.batchId));
    return { input, artifact, dispatchId, providerMessageId };
  }

  /** The customer answers in a new batch. */
  async function answer(
    ids: Ids,
    input: IssueConfirmationInput,
    body = 'sí, confirmo',
    quoted?: string,
  ): Promise<ConversationAdmissionRequest & { replyId: string }> {
    const batchId = randomUUID();
    const replyId = await addBatch(ids, batchId, 2, {
      body,
      ...(quoted ? { quoted } : {}),
    });
    return {
      tenantId: ids.tenantId,
      connectionId: ids.connectionId,
      conversationId: ids.conversationId,
      requesterId: ids.requesterId,
      controlRevision: 'rev-1',
      batchId,
      sourceMessageIds: [replyId],
      command: input.action.command,
      operationId: randomUUID(),
      inputFingerprint: 'a'.repeat(64),
      confirmation: { confirmationId: input.confirmationId },
      target: input.action,
      replyId,
    };
  }

  const admit = (request: ConversationAdmissionRequest) =>
    run(request.tenantId, (scope) => admissions.admitInScope(scope, request));
  const verify = (
    request: ConversationAdmissionRequest,
    lateAcceptanceId?: string,
  ) =>
    run(request.tenantId, (scope) =>
      confirmations.verifyReplyInScope(scope, {
        ...request,
        challengeId: request.confirmation!.confirmationId,
        command: request.command as ConfirmationCommand,
        ...(lateAcceptanceId ? { lateAcceptanceId } : {}),
      }),
    );
  const confirmation = async (input: IssueConfirmationInput) => {
    const [row] = await database.db
      .select()
      .from(conversationConfirmations)
      .where(
        eq(conversationConfirmations.confirmationId, input.confirmationId),
      );
    return row!;
  };
  const admitted = (ids: Ids) =>
    database.db
      .select()
      .from(conversationAdmissions)
      .where(eq(conversationAdmissions.tenantId, ids.tenantId));
  const takeover = (ids: Ids) =>
    controls.escalateToHuman({
      ...ids,
      reason: 'REQUESTED',
      summary: 'Prueba',
    });
  const refused = (reason: string) => ({ kind: 'refused', reason });

  async function expectContendingTransaction() {
    const deadline = Date.now() + 2_000;
    do {
      const waiting = await adminPool.query<{ blocked: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_stat_activity
           WHERE datname = $1 AND wait_event_type = 'Lock'
             AND cardinality(pg_blocking_pids(pid)) > 0
         ) AS blocked`,
        [databaseName],
      );
      if (waiting.rows[0]?.blocked) return;
      await delay(10);
    } while (Date.now() < deadline);
    throw new Error('Expected a transaction to wait for the tenant lock');
  }

  it.each([
    'confirmHoldWithoutDeposit',
    'cancelOwnBooking',
    'rescheduleOwnBooking',
  ] as const)('consumes one confirmed %s and replays it', async (command) => {
    const ids = await seed();
    const shown = await present(ids, command);
    const request = await answer(ids, shown.input);

    expect(
      await run(ids.tenantId, (scope) =>
        confirmations.verifyOfferShownInScope(scope, {
          ...ids,
          currentBatchId: request.batchId,
          offerBatchId: ids.batchId,
          artifactId: shown.artifact.id,
        }),
      ),
    ).toBe(true);
    expect(await verify(request)).toEqual({
      kind: 'verified',
      replyMessageId: request.replyId,
      replyMessageIds: [request.replyId],
      termsFingerprint: TERMS,
      lateAccepted: false,
      action: shown.input.action,
    });
    expect((await confirmation(shown.input)).consumedAt).toBeNull();

    const first = await admit(request);
    expect(first).toEqual({
      kind: 'admitted',
      replayed: false,
      admissionId: expect.any(String) as string,
      confirmedTermsFingerprint: TERMS,
      lateAccepted: false,
      scope: { kind: 'GENERAL' },
    });
    expect(await confirmation(shown.input)).toMatchObject({
      dispatchId: shown.dispatchId,
      consumedOperationId: request.operationId,
      consumedMessageId: request.replyId,
    });
    await takeover(ids);
    expect(await admit(request)).toEqual({ ...first, replayed: true });
    expect(await verify(request)).toEqual(refused('challenge_consumed'));
    expect(await admitted(ids)).toHaveLength(1);
  });

  it('issues idempotently and supersedes earlier confirmations', async () => {
    const ids = await seed();
    const other = await seed();
    const input = issueInput(ids, 'cancelOwnBooking');
    expect(await issue(input)).toBe('issued');
    expect(await issue(input)).toBe('replayed');
    for (const change of [
      { termsFingerprint: 'd'.repeat(64) },
      { action: actionFor('cancelOwnBooking') },
      { expiresAt: new Date(input.expiresAt.getTime() + 1) },
      { conversationId: other.conversationId },
      { batchId: other.batchId },
    ]) {
      expect(await issue({ ...input, ...change })).toBe('refused');
    }
    expect(
      await issue(
        issueInput(ids, 'cancelOwnBooking', {
          requesterId: other.requesterId,
        }),
      ),
    ).toBe('refused');

    const next = issueInput(ids, 'cancelOwnBooking');
    expect(await issue(next)).toBe('issued');
    expect((await confirmation(input)).supersededAt).not.toBeNull();
    expect((await confirmation(next)).supersededAt).toBeNull();
    await run(ids.tenantId, (scope) =>
      confirmations.supersedePendingInScope(scope, ids),
    );
    expect((await confirmation(next)).supersededAt).not.toBeNull();
  });

  it('presents only the stored draft, with its late notice', async () => {
    const ids = await seed();
    const input = issueInput(ids, 'cancelOwnBooking', {
      lateAcceptance: {
        acceptanceId: randomUUID(),
        notice: 'Se pierde la seña.',
      },
    });
    await issue(input);
    const artifact = await draft(ids, `${QUESTION} Se pierde la seña.`);
    const bind = (presentedText: string, artifactId = artifact.id) =>
      run(ids.tenantId, (scope) =>
        confirmations.bindPresentationInScope(scope, {
          ...input,
          artifactId,
          presentedText,
        }),
      );
    expect(await bind(QUESTION)).toBe(false);
    expect(await bind('Se pierde la seña.')).toBe(false);
    expect(await bind(artifact.content, randomUUID())).toBe(false);
    expect(await bind(artifact.content)).toBe(true);
    expect(await bind(artifact.content)).toBe(true);
    expect(await bind(`${artifact.content} Otra`)).toBe(false);

    const reusedAcceptance = issueInput(ids, 'cancelOwnBooking', {
      lateAcceptance: input.lateAcceptance!,
    });
    expect(await issue(reusedAcceptance)).toBe('refused');
  });

  it('requires the matching late acceptance', async () => {
    const ids = await seed();
    const acceptanceId = randomUUID();
    const shown = await present(ids, 'cancelOwnBooking', {
      lateAcceptance: { acceptanceId, notice: 'Se pierde la seña.' },
    });
    const request = await answer(ids, shown.input);

    expect(await admit(request)).toEqual(refused('late_acceptance_required'));
    expect(
      await admit({
        ...request,
        lateAcceptance: { lateAcceptanceId: randomUUID() },
      }),
    ).toEqual(refused('late_acceptance_required'));
    expect(await verify(request, acceptanceId)).toMatchObject({
      kind: 'verified',
      lateAccepted: true,
    });
    const complete = {
      ...request,
      lateAcceptance: { lateAcceptanceId: acceptanceId },
    };
    expect(await admit(complete)).toMatchObject({
      kind: 'admitted',
      lateAccepted: true,
    });
    expect(
      await admit({
        ...complete,
        lateAcceptance: { lateAcceptanceId: randomUUID() },
      }),
    ).toEqual(refused('operation_id_conflict'));
  });

  it('refuses foreign context, changed terms and unproven consent', async () => {
    const ids = await seed();
    const other = await seed();
    const shown = await present(ids, 'cancelOwnBooking');
    const foreign = await present(other, 'cancelOwnBooking');
    const request = await answer(ids, shown.input);
    const cases: [Partial<ConversationAdmissionRequest>, string][] = [
      [{ requesterId: other.requesterId }, 'requester_not_found'],
      [{ conversationId: other.conversationId }, 'requester_not_found'],
      [{ tenantId: other.tenantId }, 'requester_not_found'],
      [
        { confirmation: { confirmationId: foreign.input.confirmationId } },
        'confirmation_invalid',
      ],
      [{ command: 'confirmHoldWithoutDeposit' }, 'invalid_request'],
      [
        {
          command: 'confirmHoldWithoutDeposit',
          target: actionFor('confirmHoldWithoutDeposit'),
        },
        'confirmation_invalid',
      ],
      [
        {
          confirmation: {
            confirmationId: shown.input.confirmationId,
            sourceMessageIds: [ids.messageId],
          },
        },
        'confirmation_invalid',
      ],
      [{ currentTermsFingerprint: 'd'.repeat(64) }, 'confirmation_stale'],
      [{ command: 'createHold' }, 'invalid_request'],
    ];
    for (const [change, reason] of cases) {
      expect(await admit({ ...request, ...change })).toEqual(refused(reason));
    }
    expect(await admitted(ids)).toHaveLength(0);
    expect((await confirmation(shown.input)).consumedAt).toBeNull();
  });

  it('admits only the booking the customer accepted', async () => {
    const ids = await seed();
    const shown = await present(ids, 'cancelOwnBooking');
    const request = await answer(ids, shown.input);
    const { target, ...withoutTarget } = request;
    const otherBooking = actionFor('cancelOwnBooking');

    expect(await admit(withoutTarget)).toEqual(refused('proof_required'));
    expect(
      await admit({
        ...request,
        target: { command: 'cancelOwnBooking', bookingId: 'otro' },
      }),
    ).toEqual(refused('invalid_request'));
    expect(await admit({ ...request, target: otherBooking })).toEqual(
      refused('confirmation_invalid'),
    );
    expect(await verify({ ...request, target: otherBooking })).toEqual(
      refused('action_mismatch'),
    );
    expect(await admitted(ids)).toHaveLength(0);
    expect((await confirmation(shown.input)).consumedAt).toBeNull();

    const accepted: ConversationAdmissionRequest = {
      ...request,
      target: {
        command: 'cancelOwnBooking',
        bookingId: target!.bookingId.toUpperCase(),
      },
    };
    const first = await admit(accepted);
    expect(first).toMatchObject({ kind: 'admitted', replayed: false });
    expect(await admit({ ...request, target: otherBooking })).toEqual(
      refused('operation_id_conflict'),
    );
    expect(await admit(request)).toEqual({ ...first, replayed: true });
  });

  it('admits only the slot the customer accepted', async () => {
    const ids = await seed();
    const shown = await present(ids, 'rescheduleOwnBooking');
    const request = await answer(ids, shown.input);
    const action = shown.input.action;
    if (action.command !== 'rescheduleOwnBooking') throw new Error('fixture');
    const withSlot = (
      change: Partial<typeof action.slot>,
    ): ConversationAdmissionRequest => ({
      ...request,
      target: { ...action, slot: { ...action.slot, ...change } },
    });
    const others = [
      withSlot({ startAt: '2026-12-20T14:00:00.000Z' }),
      withSlot({ serviceId: randomUUID() }),
      withSlot({ resource: { mode: 'ANY' } }),
      withSlot({
        resource: { mode: 'SPECIFIC', resourceId: randomUUID() },
      }),
    ];

    for (const other of others) {
      expect(await admit(other)).toEqual(refused('confirmation_invalid'));
    }
    expect(await admitted(ids)).toHaveLength(0);
    expect((await confirmation(shown.input)).consumedAt).toBeNull();

    // The same instant written with the business offset.
    const sameInstant = withSlot({ startAt: '2026-12-20T10:00:00-03:00' });
    expect(await admit(sameInstant)).toMatchObject({
      kind: 'admitted',
      replayed: false,
    });
    for (const other of others) {
      expect(await admit(other)).toEqual(refused('operation_id_conflict'));
    }
    expect(await admit(request)).toMatchObject({ replayed: true });
  });

  it('leaves the meaning of the reply to the agent, not to Messaging', async () => {
    const ids = await seed();
    const shown = await present(ids, 'cancelOwnBooking');
    const request = await answer(ids, shown.input, 'no, dejalo');
    expect(await verify(request)).toMatchObject({ kind: 'verified' });
  });

  it('refuses a stale generation but not a recovery', async () => {
    const ids = await seed();
    const shown = await present(ids, 'cancelOwnBooking');
    const request = await answer(ids, shown.input);
    const first = await admit(request);
    expect(first).toMatchObject({ kind: 'admitted', replayed: false });

    const second = await seed();
    const asked = await present(second, 'cancelOwnBooking');
    const stale = await answer(second, asked.input);
    await database.db
      .update(conversations)
      .set({ inboundGeneration: 99 })
      .where(eq(conversations.id, second.conversationId));
    expect(await admit(stale)).toEqual(refused('control_superseded'));
    expect((await confirmation(asked.input)).consumedAt).toBeNull();

    await database.db
      .update(conversations)
      .set({ inboundGeneration: 99 })
      .where(eq(conversations.id, ids.conversationId));
    expect(await admit(request)).toEqual({ ...first, replayed: true });
  });

  it('binds acceptance to the complete ordered batch', async () => {
    const ids = await seed();
    const shown = await present(ids, 'cancelOwnBooking');
    const request = await answer(ids, shown.input, 'sí');
    const extraId = randomUUID();
    const at = new Date(Date.now() + 2_000);
    await database.db.insert(messages).values({
      id: extraId,
      tenantId: ids.tenantId,
      connectionId: ids.connectionId,
      conversationId: ids.conversationId,
      batchId: request.batchId,
      direction: 'INBOUND',
      authorKind: 'CUSTOMER',
      technicalOrigin: 'test',
      authorshipEvidence: 'test',
      providerMessageId: `in-${extraId}`,
      contentKind: 'TEXT',
      body: 'pero a las 5',
      receivedAt: at,
      timelinessInstant: at,
      timelinessBasis: 'RECEIVED_AT',
      occurredAt: at,
    });
    await database.db
      .update(conversationBatches)
      .set({ messageIds: [request.replyId, extraId] })
      .where(eq(conversationBatches.id, request.batchId));

    expect(await admit(request)).toEqual(refused('confirmation_invalid'));
    const whole = { ...request, sourceMessageIds: [request.replyId, extraId] };
    expect(await verify(whole)).toMatchObject({
      kind: 'verified',
      replyMessageId: extraId,
      replyMessageIds: [request.replyId, extraId],
    });
  });

  it('refuses expired and superseded confirmations as stale', async () => {
    const expired = await seed();
    const late = await present(expired, 'cancelOwnBooking', {
      expiresAt: new Date(Date.now() - 1_000),
    });
    expect(await admit(await answer(expired, late.input))).toEqual(
      refused('confirmation_stale'),
    );

    const ids = await seed();
    const shown = await present(ids, 'cancelOwnBooking');
    const request = await answer(ids, shown.input);
    await run(ids.tenantId, (scope) =>
      confirmations.supersedePendingInScope(scope, ids),
    );
    expect(await admit(request)).toEqual(refused('confirmation_stale'));
  });

  it('needs a quote once anything else was said', async () => {
    const ids = await seed();
    const shown = await present(ids, 'cancelOwnBooking');
    const now = new Date();
    await database.db.insert(messages).values({
      tenantId: ids.tenantId,
      connectionId: ids.connectionId,
      conversationId: ids.conversationId,
      direction: 'OUTBOUND',
      authorKind: 'HUMAN',
      technicalOrigin: 'test',
      authorshipEvidence: 'test',
      contentKind: 'TEXT',
      body: '¿Preferís otro horario?',
      receivedAt: now,
      timelinessInstant: now,
      timelinessBasis: 'RECEIVED_AT',
      occurredAt: now,
    });
    const request = await answer(ids, shown.input);
    expect(await verify(request)).toEqual(refused('reply_not_quoted'));

    await database.db
      .update(messages)
      .set({ quotedProviderMessageId: shown.providerMessageId })
      .where(eq(messages.id, request.replyId));
    expect(await verify(request)).toMatchObject({ kind: 'verified' });
  });

  it('consumes once under two concurrent admissions', async () => {
    for (const fingerprint of ['a', 'b']) {
      const ids = await seed();
      const shown = await present(ids, 'cancelOwnBooking');
      const request = await answer(ids, shown.input);
      const results = await Promise.all([
        admit(request),
        admit({
          ...request,
          operationId: randomUUID(),
          inputFingerprint: fingerprint.repeat(64),
        }),
      ]);
      expect(results.map((result) => result.kind).sort()).toEqual([
        'admitted',
        'refused',
      ]);
      expect(await admitted(ids)).toHaveLength(1);
    }
  });

  it('leaves the confirmation unconsumed when the caller rolls back', async () => {
    const ids = await seed();
    const shown = await present(ids, 'cancelOwnBooking');
    const request = await answer(ids, shown.input);
    await expect(
      run(ids.tenantId, async (scope) => {
        expect(await admissions.admitInScope(scope, request)).toMatchObject({
          kind: 'admitted',
        });
        throw new Error('effect failed');
      }),
    ).rejects.toThrow('effect failed');
    expect(await admitted(ids)).toHaveLength(0);
    expect((await confirmation(shown.input)).consumedAt).toBeNull();
    expect(await admit(request)).toMatchObject({ kind: 'admitted' });
  });

  it('serializes admission and takeover in both orders', async () => {
    const first = await seed();
    const shown = await present(first, 'cancelOwnBooking');
    const request = await answer(first, shown.input);
    const done = gate();
    const release = gate();
    const admission = run(first.tenantId, async (scope) => {
      const result = await admissions.admitInScope(scope, request);
      done.open();
      await release.opened;
      return result;
    });
    await done.opened;
    const human = takeover(first);
    try {
      await expectContendingTransaction();
    } finally {
      release.open();
    }
    expect(await admission).toMatchObject({ kind: 'admitted' });
    await human;
    expect(await admit(request)).toMatchObject({ replayed: true });

    const second = await seed();
    const asked = await present(second, 'cancelOwnBooking');
    const blocked = await answer(second, asked.input);
    const taken = gate();
    const free = gate();
    const escalation = run(second.tenantId, async (scope) => {
      await controls.escalateToHumanInScope(scope, {
        ...second,
        reason: 'REQUESTED',
        summary: 'Prueba',
      });
      taken.open();
      await free.opened;
    });
    await taken.opened;
    const waiting = admit(blocked);
    try {
      await expectContendingTransaction();
    } finally {
      free.open();
    }
    await escalation;
    expect(await waiting).toEqual(refused('takeover_active'));
    expect((await confirmation(asked.input)).consumedAt).toBeNull();
  });

  it('backfills admission IDs of a populated 0023 database', async () => {
    await adminPool.query(`CREATE DATABASE "${upgradeName}"`);
    const folder = mkdtempSync(join(tmpdir(), 'agendoxa-0023-'));
    const full = join(databasePackage, 'drizzle');
    cpSync(full, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { idx: number }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 23);
    writeFileSync(journalPath, JSON.stringify(journal));
    const upgrade = createDatabase(urlFor(upgradeName));
    try {
      await migrate(upgrade.db, { migrationsFolder: folder });
      for (let index = 0; index < 2; index += 1) {
        const ids = await seed(upgrade.db);
        await upgrade.pool.query(
          `INSERT INTO conversation_admissions (tenant_id, requester_id, command,
             operation_id, input_fingerprint, connection_id, conversation_id,
             batch_id, source_message_ids, control_revision)
           VALUES ($1, $2, 'createHold', $3, $4, $5, $6, $7, $8, 'rev-1')`,
          [
            ids.tenantId,
            ids.requesterId,
            randomUUID(),
            'a'.repeat(64),
            ids.connectionId,
            ids.conversationId,
            ids.batchId,
            JSON.stringify([ids.messageId]),
          ],
        );
      }
      await migrate(upgrade.db, { migrationsFolder: full });
      const rows = await upgrade.db.select().from(conversationAdmissions);
      expect(new Set(rows.map((row) => row.admissionId)).size).toBe(2);
      expect(rows.map((row) => row.confirmationId)).toEqual([null, null]);
      await expect(
        upgrade.pool.query(
          `UPDATE conversation_admissions SET command = 'cancelOwnBooking'`,
        ),
      ).rejects.toThrow('conversation_admissions_command_without_proof');
    } finally {
      await upgrade.close();
      rmSync(folder, { recursive: true, force: true });
    }
  }, 30_000);
  async function holdFixture(startAt = new Date(Date.now() + 3_600_000)) {
    const ids = await seed();
    const { tenantId, requesterId } = ids;
    const [serviceId, resourceId, bookingId] = Array.from({ length: 3 }, () =>
      randomUUID(),
    );
    const endAt = new Date(startAt.getTime() + 1_800_000);
    const holdExpiresAt = new Date(Date.now() + 600_000);
    const dueAt = new Date(holdExpiresAt.getTime() + 15_000);
    await database.db.insert(services).values({
      id: serviceId,
      tenantId,
      name: 'Service',
      price: '10.00',
      duration: 30,
    });
    await database.db
      .insert(resources)
      .values({ id: resourceId, tenantId, name: 'Room', kind: 'PROFESSIONAL' });
    await database.db.insert(bookings).values({
      id: bookingId,
      tenantId,
      customerId: requesterId,
      serviceId,
      status: 'HOLD',
      origin: 'WHATSAPP',
      agreedPrice: '10.00',
      requiredDeposit: '0.00',
      noticeSnapshot: 0,
      collectionModeSnapshot: 'ALL_PROFESSIONAL',
      holdExpiresAt,
      holdReleaseDueAt: dueAt,
    });
    await database.db
      .insert(slotClaims)
      .values({ tenantId, bookingId, resourceId, startAt, endAt });
    const asked = await present(ids, 'confirmHoldWithoutDeposit', {
      action: { command: 'confirmHoldWithoutDeposit', bookingId },
      expiresAt: holdExpiresAt,
      termsFingerprint: holdTermsFingerprint(
        bookingId,
        startAt,
        endAt,
        '10.00',
        holdExpiresAt,
      ),
    });
    const reply = await answer(
      ids,
      asked.input,
      'sí, confirmo',
      asked.providerMessageId,
    );
    const context = {
      customer: reply,
      batchId: reply.batchId,
      requestId: randomUUID(),
      scope: { kind: 'GENERAL' },
    } as const;
    const input = { bookingId, confirmationId: asked.input.confirmationId };
    const identity = {
      operationId: reply.operationId,
      inputFingerprint: reply.inputFingerprint,
    };
    const job = createScheduledAction({
      tenantId,
      kind: 'booking.hold-expiry.v1',
      targetId: bookingId,
      generation: holdExpiresAt.toISOString(),
      dueAt: dueAt.toISOString(),
    });
    const repo = new DrizzleBookingCancellationRepository(database);
    const store = new DrizzleBookingOperationStore();
    const restrictions = new DrizzleCustomerRestrictions();
    const policy = new ReadEffectiveBookingPolicy(
      new DrizzleBookingPolicyRepository(),
      { check: async () => 'compatible' },
    );
    const make = (now: Date) =>
      new HoldLifecycle(
        transactions,
        admissions,
        store,
        repo,
        restrictions,
        policy,
        () => now,
      );
    const confirm = make(new Date());
    const expiry = make(dueAt);
    const rows = async () => ({
      booking: (
        await database.db
          .select()
          .from(bookings)
          .where(eq(bookings.id, bookingId))
      )[0],
      claim: (
        await database.db
          .select()
          .from(slotClaims)
          .where(eq(slotClaims.bookingId, bookingId))
      )[0],
      events: await database.db
        .select()
        .from(bookingEvents)
        .where(eq(bookingEvents.bookingId, bookingId)),
    });
    return {
      ids,
      asked,
      context,
      input,
      identity,
      job,
      dueAt,
      holdExpiresAt,
      repo,
      store,
      make,
      confirm,
      expiry,
      rows,
    };
  }

  it.each(['confirmation', 'expiry'] as const)(
    'serializes a HOLD race with %s first',
    async (first) => {
      const f = await holdFixture();
      const entered = gate();
      const release = gate();
      const lock = f.repo.lock.bind(f.repo);
      const block = vi
        .spyOn(f.repo, 'lock')
        .mockImplementationOnce(async (...args) => {
          const target = await lock(...args);
          entered.open();
          await release.opened;
          return target;
        });
      const confirm = () =>
        f.confirm.confirmHoldWithoutDeposit(f.context, f.input, f.identity);
      const expire = () => f.expiry.expire(f.job);
      const firstWork = first === 'confirmation' ? confirm() : expire();
      await entered.opened;
      const secondWork = first === 'confirmation' ? expire() : confirm();
      release.open();
      try {
        const outcomes = await Promise.all([firstWork, secondWork]);
        expect(outcomes[first === 'confirmation' ? 0 : 1]).toMatchObject(
          first === 'confirmation'
            ? { kind: 'ok' }
            : { kind: 'refused', error: { reason: 'state_changed' } },
        );
      } finally {
        block.mockRestore();
      }
      const expected = first === 'confirmation' ? 'CONFIRMED' : 'EXPIRED';
      await expect(f.rows()).resolves.toMatchObject({
        booking: { status: expected },
        claim: { status: expected === 'EXPIRED' ? 'CLOSED' : 'ACTIVE' },
        events: [{ toStatus: expected }],
      });
      expect(
        await new DrizzleBookingReadRepository(database).countNoShows(
          f.ids.tenantId,
          f.ids.requesterId,
        ),
      ).toBe(0);
      const notices = await run(f.ids.tenantId, (scope) =>
        f.store.listPending(scope, { tenantId: f.ids.tenantId }),
      );
      expect(
        notices.map(({ operation, operationId }) => ({
          operation,
          operationId,
        })),
      ).toEqual(
        expected === 'CONFIRMED'
          ? [{ operation: 'CREATE', operationId: f.identity.operationId }]
          : [],
      );
    },
  );

  it('rejects fresh confirmation during takeover and recovers a committed result during takeover', async () => {
    const refused = await holdFixture();
    await takeover(refused.ids);
    await expect(
      refused.confirm.confirmHoldWithoutDeposit(
        refused.context,
        refused.input,
        refused.identity,
      ),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: { reason: 'takeover_active' },
    });
    await expect(refused.rows()).resolves.toMatchObject({
      booking: { status: 'HOLD' },
      events: [],
    });

    const f = await holdFixture();
    const result = await f.confirm.confirmHoldWithoutDeposit(
      f.context,
      f.input,
      f.identity,
    );
    expect(result).toEqual({
      kind: 'ok',
      value: { bookingId: f.input.bookingId, status: 'CONFIRMED' },
    });
    await takeover(f.ids);
    await expect(
      f.confirm.lookup(
        f.context,
        'confirmHoldWithoutDeposit',
        f.identity.operationId,
      ),
    ).resolves.toMatchObject({ kind: 'recorded', result });
    await expect(
      f.confirm.reconcile(
        f.context,
        'confirmHoldWithoutDeposit',
        f.identity.operationId,
        f.identity.inputFingerprint,
      ),
    ).resolves.toEqual({ kind: 'resolved', result });
    await expect(
      f.confirm.reconcile(
        f.context,
        'confirmHoldWithoutDeposit',
        f.identity.operationId,
        'b'.repeat(64),
      ),
    ).resolves.toEqual({ kind: 'unresolved' });
    await expect(
      f.confirm.lookup(f.context, 'createHold', f.identity.operationId),
    ).resolves.toEqual({ kind: 'operation_id_conflict' });
  });

  it.each(['hold deadline', 'slot start'])(
    'rejects a confirmation at the %s',
    async (boundary) => {
      const startAt = new Date(Date.now() + 60_000);
      const f = await holdFixture(startAt);
      const clock = boundary === 'slot start' ? startAt : f.holdExpiresAt;
      await expect(
        f.make(clock).confirmHoldWithoutDeposit(f.context, f.input, f.identity),
      ).resolves.toMatchObject({
        kind: 'refused',
        error: { reason: 'state_changed' },
      });
      await expect(f.rows()).resolves.toMatchObject({
        booking: { status: 'HOLD' },
        claim: { status: 'ACTIVE' },
        events: [],
      });
    },
  );

  it('applies a changed deposit policy while keeping the original release', async () => {
    const f = await holdFixture();
    await database.db.insert(bookingPolicies).values({
      tenantId: f.ids.tenantId,
      scope: 'TENANT',
      depositMode: 'FIXED',
      depositValue: '5.00',
    });
    await expect(
      f.confirm.confirmHoldWithoutDeposit(f.context, f.input, f.identity),
    ).resolves.toMatchObject({
      kind: 'refused',
      error: { reason: 'deposit_required' },
    });
    await expect(f.rows()).resolves.toMatchObject({
      booking: { status: 'HOLD', holdReleaseDueAt: f.dueAt },
      claim: { status: 'ACTIVE' },
      events: [],
    });
    await f.expiry.expire(f.job);
    await expect(f.rows()).resolves.toMatchObject({
      booking: { status: 'EXPIRED' },
      claim: { status: 'CLOSED' },
    });
  });

  it.each([
    ['BLOCKED', 'requester_not_eligible'],
    ['FULL_PREPAYMENT', 'deposit_required'],
  ] as const)(
    'reads the current customer restriction %s and returns a safe refusal',
    async (kind, reason) => {
      const f = await holdFixture();
      const { tenantId, requesterId } = f.ids;
      const [user] = await database.db
        .insert(users)
        .values({
          email: 'member-' + tenantId + '@example.test',
          fullName: 'CRM Staff',
        })
        .returning();
      const [role] = await database.db
        .insert(roles)
        .values({ tenantId, name: 'Staff' })
        .returning();
      const [membership] = await database.db
        .insert(tenantMemberships)
        .values({ tenantId, userId: user.id, roleId: role.id })
        .returning();
      await database.db.insert(customerRestrictions).values({
        tenantId,
        customerId: requesterId,
        kind,
        reason: 'Private note',
        appliedByMembershipId: membership.id,
      });
      const result = await f.confirm.confirmHoldWithoutDeposit(
        f.context,
        f.input,
        f.identity,
      );
      expect(result).toEqual({
        kind: 'refused',
        error: {
          code: 'rule_violation',
          reason,
          requestId: f.context.requestId,
        },
      });
      await expect(f.rows()).resolves.toMatchObject({
        booking: { status: 'HOLD' },
        events: [],
      });
    },
  );

  it('retries the durable expiry on a new worker without another release', async () => {
    const f = await holdFixture();
    const deadline = new Date(Date.now() - 15_000);
    const dueAt = new Date(deadline.getTime() + 15_000);
    const job = createScheduledAction({
      tenantId: f.ids.tenantId,
      kind: 'booking.hold-expiry.v1',
      targetId: f.input.bookingId,
      generation: deadline.toISOString(),
      dueAt: dueAt.toISOString(),
    });
    await database.db
      .update(bookings)
      .set({ holdExpiresAt: deadline, holdReleaseDueAt: dueAt })
      .where(eq(bookings.id, f.input.bookingId));
    await f.expiry.expire(f.job); // Stale generation.
    await expect(f.rows()).resolves.toMatchObject({
      booking: { status: 'HOLD' },
      claim: { status: 'ACTIVE' },
    });
    const url = urlFor(databaseName);
    const config = readPgBossRuntimeConfig({
      JOBS_ENABLED: 'true',
      PGBOSS_POLLING_INTERVAL_SECONDS: '0.5',
    });
    await migrateJobsSchema(url, config.schema);
    const firstBoss = createRuntimePgBoss(url, config);
    const secondBoss = createRuntimePgBoss(url, config);
    const first = new PgBossWorkerService(firstBoss, config, {
      queues: [job.kind],
    });
    const second = new PgBossWorkerService(secondBoss, config, {
      queues: [job.kind],
    });
    const retry = {
      retryLimit: 3,
      retryDelaySeconds: 2,
      retryBackoff: false,
      retryDelayMaxSeconds: 0,
    };
    const handledAgain = gate();
    first.registerHandler(
      job.kind,
      async (action) => {
        await f.expiry.expire(action);
        throw new Error(
          'simulate loss of acknowledgement after release committed',
        );
      },
      retry,
    );
    second.registerHandler(
      job.kind,
      async (action) => {
        await f.expiry.expire(action);
        handledAgain.open();
      },
      retry,
    );
    try {
      await first.start();
      const scheduler = new PgBossSchedulerAdapter(firstBoss, config.schema);
      const enqueue = await run(f.ids.tenantId, (scope) =>
        scheduler.enqueue(scope, job),
      );
      expect(enqueue.kind).toBe('scheduled');
      if (enqueue.kind !== 'scheduled')
        throw new Error('Expected scheduled expiry');
      await vi.waitFor(
        async () => {
          const { rows } = await database.pool.query(
            'select state from pgboss.job where id = $1',
            [enqueue.jobId],
          );
          expect(rows).toEqual([{ state: 'retry' }]);
        },
        { timeout: 8_000 },
      );
      await first.stop();
      await second.start();
      await Promise.race([
        handledAgain.opened,
        delay(8_000, undefined, { ref: false }).then(() => {
          throw new Error('Restart did not deliver expiry');
        }),
      ]);
      await expect(f.rows()).resolves.toMatchObject({
        booking: { status: 'EXPIRED' },
        claim: { status: 'CLOSED' },
        events: [{ toStatus: 'EXPIRED' }],
      });
    } finally {
      await first.stop();
      await second.stop();
    }
  }, 25_000);

  it('rolls back the expiry and claim release together, then releases on retry', async () => {
    const f = await holdFixture();
    const transition = f.repo.transitionHold.bind(f.repo);
    const failure = new Error('after updating the HOLD and claim');
    const fail = vi
      .spyOn(f.repo, 'transitionHold')
      .mockImplementationOnce(async (...args) => {
        await transition(...args);
        throw failure;
      });
    try {
      await expect(f.expiry.expire(f.job)).rejects.toBe(failure);
    } finally {
      fail.mockRestore();
    }
    await expect(f.rows()).resolves.toMatchObject({
      booking: { status: 'HOLD' },
      claim: { status: 'ACTIVE' },
      events: [],
    });
    await f.expiry.expire(f.job);
    await expect(f.rows()).resolves.toMatchObject({
      booking: { status: 'EXPIRED' },
      claim: { status: 'CLOSED' },
      events: [{ toStatus: 'EXPIRED' }],
    });
  });

  it('rolls back proof, transition, result and notice when the confirmation fails after recording', async () => {
    const f = await holdFixture();
    const record = f.store.recordAdmitted.bind(f.store);
    const failure = new Error('after recording');
    const fail = vi
      .spyOn(f.store, 'recordAdmitted')
      .mockImplementationOnce(async (...args) => {
        await record(...args);
        throw failure;
      });
    try {
      await expect(
        f.confirm.confirmHoldWithoutDeposit(f.context, f.input, f.identity),
      ).rejects.toBe(failure);
    } finally {
      fail.mockRestore();
    }
    await expect(f.rows()).resolves.toMatchObject({
      booking: { status: 'HOLD' },
      claim: { status: 'ACTIVE' },
      events: [],
    });
    expect(
      await database.db
        .select()
        .from(bookingOperationResults)
        .where(eq(bookingOperationResults.tenantId, f.ids.tenantId)),
    ).toEqual([]);
    expect(await admitted(f.ids)).toEqual([]);
    expect((await confirmation(f.asked.input)).consumedOperationId).toBeNull();
  });
  it('acquires, confirms and recovers through the composed agent tool ports', async () => {
    const ids = await seed();
    const { tenantId, requesterId, connectionId, conversationId, batchId } =
      ids;
    const serviceId = randomUUID(),
      resourceId = randomUUID(),
      calendarId = randomUUID();
    const startAt = new Date(Date.now() + 86_400_000);
    startAt.setUTCHours(13, 0, 0, 0);
    await database.db.insert(services).values({
      id: serviceId,
      tenantId,
      name: 'Corte',
      price: '10.00',
      duration: 30,
    });
    await database.db
      .insert(resources)
      .values({ id: resourceId, tenantId, name: 'Ana', kind: 'PROFESSIONAL' });
    await database.db
      .insert(serviceResources)
      .values({ tenantId, serviceId, resourceId });
    await database.db
      .insert(availabilityCalendars)
      .values({ id: calendarId, tenantId, scope: 'TENANT' });
    await database.db.insert(availabilityRules).values({
      tenantId,
      calendarId,
      weekday: startAt.getUTCDay(),
      startTime: '09:00',
      endTime: '18:00',
    });
    const url = urlFor(databaseName);
    await migrateJobsSchema(url, 'pgboss');
    vi.stubEnv('JOBS_ENABLED', 'true');
    vi.stubEnv('DATABASE_URL', url);
    vi.stubEnv('BOOKING_HOLD_EXPIRY_MARGIN_SECONDS', '20');
    const app = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(database)
      .compile();
    try {
      await app.init();
      const tools = app.get<CustomerToolExecutor>(CUSTOMER_TOOL_EXECUTOR);
      const take = {
        batchId,
        customer: {
          tenantId,
          requesterId,
          connectionId,
          conversationId,
          controlRevision: 'rev-1',
          sourceMessageIds: [ids.messageId],
        },
        requestId: randomUUID(),
        operationId: randomUUID(),
      };
      const create = {
        slot: {
          serviceId,
          resource: { mode: 'SPECIFIC', resourceId },
          startAt: startAt.toISOString(),
        },
      };
      await expect(
        tools.recoverMutation?.('createHold', create, take),
      ).resolves.toMatchObject({
        kind: 'refused',
        error: { reason: 'customer_evidence_required' },
      });
      expect(await admitted(ids)).toEqual([]);
      const acquired = await tools.execute('createHold', create, take);
      expect(acquired).toMatchObject({
        kind: 'ok',
        value: {
          booking: { serviceName: 'Corte', resourceName: 'Ana' },
          terms: { currency: 'ARS' },
        },
      });
      if (acquired.kind !== 'ok')
        throw new Error('Expected live HOLD acquisition');
      const { booking, confirmationId, holdExpiresAt, terms } = acquired.value;
      const holdDeadline = new Date(holdExpiresAt);
      const [row] = await database.db
        .select()
        .from(bookings)
        .where(eq(bookings.id, booking.id));
      expect(row.holdReleaseDueAt?.getTime()).toBe(
        holdDeadline.getTime() + 20_000,
      );
      const { rows: jobs } = await database.pool.query(
        "select data from pgboss.job where name = 'booking.hold-expiry.v1' and data->>'targetId' = $1",
        [booking.id],
      );
      expect(jobs).toEqual([
        {
          data: expect.objectContaining({
            generation: holdDeadline.toISOString(),
            dueAt: row.holdReleaseDueAt?.toISOString(),
          }),
        },
      ]);
      await expect(tools.execute('createHold', create, take)).resolves.toEqual(
        acquired,
      );
      const asked = await present(
        ids,
        'confirmHoldWithoutDeposit',
        {
          action: {
            command: 'confirmHoldWithoutDeposit',
            bookingId: booking.id,
          },
          confirmationId,
          expiresAt: holdDeadline,
          termsFingerprint: holdTermsFingerprint(
            booking.id,
            startAt,
            new Date(booking.endAt),
            terms.totalPrice,
            holdDeadline,
          ),
        },
        true,
      );
      const reply = await answer(
        ids,
        asked.input,
        'sí, confirmo',
        asked.providerMessageId,
      );
      const confirm = {
        batchId: reply.batchId,
        customer: {
          ...take.customer,
          sourceMessageIds: [...reply.sourceMessageIds],
        },
        requestId: randomUUID(),
        operationId: reply.operationId,
      };
      const input = { bookingId: booking.id, confirmationId };
      const confirmed = await tools.execute(
        'confirmHoldWithoutDeposit',
        input,
        confirm,
      );
      expect(confirmed).toEqual({
        kind: 'ok',
        value: { bookingId: booking.id, status: 'CONFIRMED' },
      });
      await takeover(ids);
      await expect(
        tools.recoverMutation?.('confirmHoldWithoutDeposit', input, confirm),
      ).resolves.toEqual(confirmed);
      const operations = await database.db
        .select()
        .from(bookingOperationResults)
        .where(eq(bookingOperationResults.tenantId, tenantId));
      expect(operations).toHaveLength(2);
      expect(operations.every(({ admissionId }) => Boolean(admissionId))).toBe(
        true,
      );
      expect(
        operations
          .filter(({ pendingNoticeConfirmedAt }) => pendingNoticeConfirmedAt)
          .map(({ command }) => command),
      ).toEqual(['confirmHoldWithoutDeposit']);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  }, 30_000);
});
