// Real PostgreSQL 18 evidence for the Messaging admission facade (AGT-02 Q3/Q4):
// durable createHold admission, recovery during takeover and both lock orders.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  channelConnections,
  channelExternalIdentities,
  conversationAdmissions,
  conversationBatches,
  conversations,
  createDatabase,
  customers,
  type DatabaseConnection,
  messages,
  tenants,
} from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DrizzleChannelConnectionRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-channel-connection.repository.js';
import { DrizzleConfirmationEvidence } from '../src/modules/messaging/adapters/out/persistence/drizzle-confirmation-evidence.js';
import { DrizzleConversationArtifactRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-artifact.repository.js';
import { DrizzleConversationConfirmationRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-confirmation.repository.js';
import { ConversationConfirmationService } from '../src/modules/messaging/application/use-cases/conversation-confirmation.service.js';
import { DrizzleConversationAdmissionRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-admission.repository.js';
import { DrizzleMessagingIntakeRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-messaging-intake.repository.js';
import { ConversationAdmissionService } from '../src/modules/messaging/application/use-cases/conversation-admission.service.js';
import { HandoffControlsService } from '../src/modules/messaging/application/use-cases/handoff-controls.service.js';
import type { ConversationAdmissionRequest } from '../src/modules/messaging/contracts/conversation-admission.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import { DrizzleTransactionRunner } from '../src/platform/transactions/drizzle-transaction-runner.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_admission_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe('conversational admission (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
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
  let database: DatabaseConnection;
  let transactions: DrizzleTransactionRunner;
  let controls: HandoffControlsService;
  let admissions: ConversationAdmissionService;
  let created = false;

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migration = spawnSync('pnpm', ['exec', 'tsx', 'scripts/migrate.ts'], {
      cwd: fileURLToPath(
        new URL('../../../packages/database', import.meta.url),
      ),
      env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
      shell: process.platform === 'win32',
      encoding: 'utf8',
    });
    if (migration.status !== 0)
      throw new Error(migration.stderr || migration.stdout);
    database = createDatabase(isolatedUrl.toString());
    transactions = new DrizzleTransactionRunner(
      database.pool,
      new DrizzleTenantGuard(),
    );
    const connections = new DrizzleChannelConnectionRepository(database.db);
    const intake = new DrizzleMessagingIntakeRepository(database.db);
    controls = new HandoffControlsService(
      transactions,
      {
        require: () => Promise.resolve(),
        requireInScope: () => Promise.resolve(),
      },
      connections,
      intake,
      {
        enqueue: () => Promise.reject(new Error('unexpected enqueue')),
        cancel: () => Promise.reject(new Error('unexpected cancel')),
      },
      { record: () => Promise.resolve() },
    );
    admissions = new ConversationAdmissionService(
      controls,
      connections,
      intake,
      new DrizzleConversationAdmissionRepository(),
      new ConversationConfirmationService(
        intake,
        new DrizzleConversationArtifactRepository(),
        new DrizzleConversationConfirmationRepository(),
        new DrizzleConfirmationEvidence(),
      ),
      new DrizzleConversationConfirmationRepository(),
    );
  }, 30_000);

  afterAll(async () => {
    await database?.close();
    if (created)
      await adminPool.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    await adminPool.end();
  });

  /** One tenant with a conversation, a RUNNING batch and its customer message. */
  async function seed(): Promise<ConversationAdmissionRequest> {
    const tenantId = randomUUID();
    const connectionId = randomUUID();
    const identityId = randomUUID();
    const conversationId = randomUUID();
    const requesterId = randomUUID();
    const batchId = randomUUID();
    const messageId = randomUUID();
    const now = new Date();
    await database.db.insert(tenants).values({
      id: tenantId,
      name: 'Negocio ficticio',
      slug: `admission-${tenantId}`,
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      aiEnabled: true,
    });
    await database.db
      .insert(customers)
      .values({ id: requesterId, tenantId, phone: null, fullName: null });
    await database.db.insert(channelConnections).values({
      id: connectionId,
      tenantId,
      label: 'Linea de prueba',
      providerInstanceKey: connectionId,
      phoneNumber: `+${Date.now()}${Math.floor(Math.random() * 90 + 10)}`,
      scopeKind: 'GENERAL',
      webhookCredentialRef: 'ref-test',
    });
    await database.db.insert(channelExternalIdentities).values({
      id: identityId,
      tenantId,
      connectionId,
      externalSenderId: 'sender@lid',
      customerId: requesterId,
    });
    await database.db.insert(conversations).values({
      id: conversationId,
      tenantId,
      connectionId,
      externalIdentityId: identityId,
      externalSenderId: 'sender@lid',
      customerId: requesterId,
      inboundGeneration: 1,
    });
    await database.db.insert(conversationBatches).values({
      id: batchId,
      tenantId,
      connectionId,
      conversationId,
      inboundGeneration: 1,
      controlRevision: 'rev-1',
      messageIds: [messageId],
      status: 'RUNNING',
      deadlineAt: new Date(now.getTime() + 30_000),
    });
    await database.db.insert(messages).values({
      id: messageId,
      tenantId,
      connectionId,
      conversationId,
      batchId,
      direction: 'INBOUND',
      authorKind: 'CUSTOMER',
      technicalOrigin: 'test',
      authorshipEvidence: 'test',
      contentKind: 'TEXT',
      body: 'Quiero un turno',
      receivedAt: now,
      timelinessInstant: now,
      timelinessBasis: 'RECEIVED_AT',
      occurredAt: now,
    });
    return {
      tenantId,
      connectionId,
      conversationId,
      requesterId,
      controlRevision: 'rev-1',
      batchId,
      sourceMessageIds: [messageId],
      command: 'createHold',
      operationId: randomUUID(),
      inputFingerprint: 'a'.repeat(64),
    };
  }

  const admit = (request: ConversationAdmissionRequest) =>
    transactions.runInTenant(request.tenantId, (scope) =>
      admissions.admitInScope(scope, request),
    );
  const takeover = (request: ConversationAdmissionRequest) =>
    controls.escalateToHuman({
      ...request,
      reason: 'REQUESTED',
      summary: 'Prueba',
    });
  const stored = (request: ConversationAdmissionRequest) =>
    database.db
      .select()
      .from(conversationAdmissions)
      .where(eq(conversationAdmissions.tenantId, request.tenantId));

  const fresh = {
    kind: 'admitted',
    replayed: false,
    admissionId: expect.any(String) as string,
    scope: { kind: 'GENERAL' },
  };
  const replay = { ...fresh, replayed: true };
  const refused = (reason: string) => ({ kind: 'refused', reason });

  it('admits once and replays the same identity', async () => {
    const request = await seed();
    const first = await admit(request);
    expect(first).toEqual(fresh);
    expect(await admit(request)).toEqual({ ...first, replayed: true });
    expect(await stored(request)).toHaveLength(1);
  });

  it('keeps commands that need persisted proof closed', async () => {
    const request = await seed();
    for (const command of [
      'confirmHoldWithoutDeposit',
      'cancelOwnBooking',
      'rescheduleOwnBooking',
    ] as const) {
      expect(await admit({ ...request, command })).toEqual(
        refused('proof_required'),
      );
    }
    expect(await stored(request)).toHaveLength(0);
  });

  it('refuses unproven sources, foreign context and stale revisions', async () => {
    const request = await seed();
    const other = await seed();
    const cases: [Partial<ConversationAdmissionRequest>, string][] = [
      [{ sourceMessageIds: [] }, 'invalid_request'],
      [{ sourceMessageIds: [randomUUID()] }, 'invalid_source_messages'],
      [{ sourceMessageIds: other.sourceMessageIds }, 'invalid_source_messages'],
      [{ batchId: other.batchId }, 'invalid_source_messages'],
      [{ requesterId: other.requesterId }, 'requester_not_found'],
      [{ connectionId: other.connectionId }, 'requester_not_found'],
      [{ controlRevision: 'rev-0' }, 'control_superseded'],
    ];
    for (const [change, reason] of cases) {
      expect(await admit({ ...request, ...change })).toEqual(refused(reason));
    }
    expect(await stored(request)).toHaveLength(0);
  });

  it('does not admit one intention twice under another operation ID', async () => {
    const request = await seed();
    await admit(request);
    expect(await admit({ ...request, operationId: randomUUID() })).toEqual(
      refused('intent_already_admitted'),
    );
    expect(await stored(request)).toHaveLength(1);
  });

  it('recovers during takeover but admits nothing new', async () => {
    const request = await seed();
    await admit(request);
    await takeover(request);

    expect(await admit(request)).toEqual(replay);
    expect(
      await admit({ ...request, inputFingerprint: 'b'.repeat(64) }),
    ).toEqual(refused('operation_id_conflict'));
    expect(
      await admit({
        ...request,
        operationId: randomUUID(),
        inputFingerprint: 'b'.repeat(64),
      }),
    ).toEqual(refused('takeover_active'));
    expect(await stored(request)).toHaveLength(1);
  });

  it('does not treat ambiguity suspension alone as takeover', async () => {
    const request = await seed();
    await database.db
      .update(conversations)
      .set({ ambiguitySuspended: true, ambiguitySuspendedAt: new Date() })
      .where(eq(conversations.id, request.conversationId));
    expect(await admit(request)).toEqual(fresh);
  });

  it('leaves no admission when the caller transaction rolls back', async () => {
    const request = await seed();
    await expect(
      transactions.runInTenant(request.tenantId, async (scope) => {
        await admissions.admitInScope(scope, request);
        throw new Error('effect failed');
      }),
    ).rejects.toThrow('effect failed');
    expect(await stored(request)).toHaveLength(0);
  });

  it('serializes an admission before a concurrent takeover', async () => {
    const request = await seed();
    const admitted = gate();
    const release = gate();
    const admission = transactions.runInTenant(
      request.tenantId,
      async (scope) => {
        const result = await admissions.admitInScope(scope, request);
        admitted.open();
        await release.opened;
        return result;
      },
    );
    await admitted.opened;
    const human = takeover(request);
    try {
      await expectContendingTransaction();
    } finally {
      release.open();
    }

    expect(await admission).toEqual(fresh);
    await human;
    expect(await admit(request)).toEqual(replay);
  });

  it('serializes a takeover before a concurrent admission', async () => {
    const request = await seed();
    const taken = gate();
    const release = gate();
    const human = transactions.runInTenant(request.tenantId, async (scope) => {
      await controls.escalateToHumanInScope(scope, {
        ...request,
        reason: 'REQUESTED',
        summary: 'Prueba',
      });
      taken.open();
      await release.opened;
    });
    await taken.opened;
    const admission = admit(request);
    try {
      await expectContendingTransaction();
    } finally {
      release.open();
    }

    await human;
    expect(await admission).toEqual(refused('takeover_active'));
    expect(await stored(request)).toHaveLength(0);
  });
});
