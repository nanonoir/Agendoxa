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
  channelConnections,
  channelExternalIdentities,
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
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    await db.insert(channelConnections).values({
      id: ids.connectionId,
      tenantId: ids.tenantId,
      label: 'Linea de prueba',
      providerInstanceKey: ids.connectionId,
      phoneNumber: `+${Date.now()}${Math.floor(Math.random() * 90 + 10)}`,
      scopeKind: 'GENERAL',
      connectionStatus: 'CONNECTED',
      webhookCredentialRef: 'ref-test',
    });
    await db.insert(channelExternalIdentities).values({
      id: identityId,
      tenantId: ids.tenantId,
      connectionId: ids.connectionId,
      externalSenderId: 'sender@lid',
      customerId: ids.requesterId,
    });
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
    await db.insert(conversationBatches).values({
      id: batchId,
      tenantId: ids.tenantId,
      connectionId: ids.connectionId,
      conversationId: ids.conversationId,
      inboundGeneration: generation,
      controlRevision: 'rev-1',
      messageIds: [messageId],
      status: 'RUNNING',
      deadlineAt: new Date(at.getTime() + 30_000),
    });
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
  ) {
    const input = issueInput(ids, command, overrides);
    const text = input.lateAcceptance
      ? `${QUESTION} ${input.lateAcceptance.notice}`
      : QUESTION;
    expect(await issue(input)).toBe('issued');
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

  it('does not accept a refusal as consent', async () => {
    const ids = await seed();
    const shown = await present(ids, 'cancelOwnBooking');
    const request = await answer(ids, shown.input, 'no, dejalo');
    expect(await verify(request)).toEqual(refused('reply_not_affirmative'));
    expect(await admit(request)).toEqual(refused('confirmation_invalid'));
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

  it('backfills admission IDs of a populated 0022 database', async () => {
    await adminPool.query(`CREATE DATABASE "${upgradeName}"`);
    const folder = mkdtempSync(join(tmpdir(), 'agendoxa-0022-'));
    const full = join(databasePackage, 'drizzle');
    cpSync(full, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { idx: number }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 22);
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
});
