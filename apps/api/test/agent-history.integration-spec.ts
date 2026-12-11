import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  channelConnections,
  channelExternalIdentities,
  conversationBatches,
  conversations,
  createDatabase,
  customers,
  messages,
  outboundDispatches,
  roles,
  tenantMemberships,
  tenants,
  users,
  type DatabaseConnection,
} from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DrizzleAgentHistory } from '../src/modules/messaging/adapters/out/persistence/drizzle-agent-history.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import { DrizzleTransactionRunner } from '../src/platform/transactions/drizzle-transaction-runner.js';

const databaseUrl = process.env.DATABASE_URL_TEST;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith('_test')) {
  throw new Error('DATABASE_URL_TEST must point to a dedicated test database');
}

const id = () => randomUUID();
const databaseName = `agt_history_${id().replaceAll('-', '')}`;
const childUrl = new URL(databaseUrl);
childUrl.pathname = `/${databaseName}`;
const admin = new pg.Pool({ connectionString: databaseUrl, max: 1 });
const tenantId = id();
const otherTenantId = id();
const connectionId = id();
const requesterId = id();
const conversationId = id();
const batchId = id();
const externalIdentityId = id();
const membershipId = id();
const query = { tenantId, connectionId, requesterId, conversationId, batchId };
const initial = Date.UTC(2026, 11, 10);
const time = (offset: number) => new Date(initial + offset * 1_000);

function message(
  offset: number,
  text: string,
  authorKind: 'CUSTOMER' | 'AI' | 'HUMAN' | 'UNRESOLVED' = 'CUSTOMER',
): typeof messages.$inferInsert {
  return {
    id: id(),
    tenantId,
    connectionId,
    conversationId,
    direction: authorKind === 'CUSTOMER' ? 'INBOUND' : 'OUTBOUND',
    authorKind,
    technicalOrigin: 'fixture',
    authorshipEvidence:
      authorKind === 'HUMAN' ? 'provider_confirmed_native_human' : 'fixture',
    providerMessageId: id(),
    contentKind: 'TEXT',
    body: text,
    receivedAt: time(offset),
    timelinessInstant: time(offset),
    timelinessBasis: 'RECEIVED_AT',
    occurredAt: time(offset),
  };
}

describe('agent history (PostgreSQL)', () => {
  let db: DatabaseConnection;
  let runner: DrizzleTransactionRunner;
  let created = false;
  const history = new DrizzleAgentHistory();
  const load = (input = query) =>
    runner.runInTenant(input.tenantId, (scope) =>
      history.readInScope(scope, input),
    );

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migrate = spawnSync('pnpm', ['exec', 'tsx', 'scripts/migrate.ts'], {
      cwd: fileURLToPath(
        new URL('../../../packages/database', import.meta.url),
      ),
      env: { ...process.env, DATABASE_URL: childUrl.toString() },
      shell: process.platform === 'win32',
      encoding: 'utf8',
    });
    if (migrate.status !== 0) {
      throw new Error(`Migration failed: ${migrate.stderr || migrate.stdout}`);
    }
    db = createDatabase(childUrl.toString());
    runner = new DrizzleTransactionRunner(db.pool, new DrizzleTenantGuard());
    await db.db.insert(tenants).values(
      [
        [tenantId, 'history-main'],
        [otherTenantId, 'history-other'],
      ].map(([tenant, slug]) => ({
        id: tenant!,
        slug: slug!,
        name: slug!,
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      })),
    );
    await db.db.insert(customers).values({ id: requesterId, tenantId });
    const roleId = id();
    const userId = id();
    await db.db
      .insert(roles)
      .values({ id: roleId, tenantId, name: 'Historia' });
    await db.db.insert(users).values({
      id: userId,
      email: 'history@example.test',
      fullName: 'History Fixture',
    });
    await db.db.insert(tenantMemberships).values({
      id: membershipId,
      tenantId,
      roleId,
      userId,
    });
    await db.db.insert(channelConnections).values({
      id: connectionId,
      tenantId,
      label: 'History',
      provider: 'WAHA',
      providerInstanceKey: 'history-test',
      phoneNumber: '+5491160001010',
      scopeKind: 'GENERAL',
      lifecycle: 'ACTIVE',
      webhookCredentialRef: 'fixture',
    });
    await db.db.insert(channelExternalIdentities).values({
      id: externalIdentityId,
      tenantId,
      connectionId,
      provider: 'WAHA',
      externalSenderId: 'fixture@lid',
    });
    await db.db.insert(conversations).values({
      id: conversationId,
      tenantId,
      connectionId,
      externalIdentityId,
      externalSenderId: 'fixture@lid',
      customerId: requesterId,
    });
  }, 30_000);

  afterAll(async () => {
    await db?.pool.end();
    if (created) await admin.query(`DROP DATABASE "${databaseName}"`);
    await admin.end();
  });

  it('pins ten incoming turns, evidenced replies and the whole batch across late ingest and reconciliation', async () => {
    const incoming = Array.from({ length: 13 }, (_, i) =>
      message(i * 10, `customer-${i}`),
    );
    incoming[3]!.eligibleForAi = false; // e.g. under takeover
    const batchMembers = [incoming[1]!, incoming[11]!, incoming[12]!];
    await db.db.insert(conversationBatches).values({
      ...query,
      id: batchId,
      inboundGeneration: 1,
      controlRevision: 'rev-1',
      messageIds: batchMembers.map((entry) => entry.id!),
      deadlineAt: time(150),
      createdAt: time(122),
    });
    for (const entry of batchMembers) entry.batchId = batchId;

    const ai = message(41, 'ai-sent', 'AI');
    const crm = message(43, 'crm-sent', 'HUMAN');
    crm.authorshipEvidence = 'provider_confirmed_self_echo';
    const uncertain = message(44, 'crm-unknown', 'HUMAN');
    uncertain.authorshipEvidence = 'provider_confirmed_self_echo';
    const suppressed = message(45, 'suppressed', 'AI');
    const contradictory = message(46, 'contradictory', 'AI');
    await db.db.insert(messages).values([
      ...incoming,
      message(25, 'out-of-window', 'HUMAN'),
      ai,
      message(42, 'native-sent', 'HUMAN'),
      crm,
      uncertain,
      suppressed,
      contradictory,
      message(47, 'unclassified-echo', 'UNRESOLVED'),
      message(121, 'after-batch'),
      {
        ...message(19, 'backdated-late-ingress'),
        receivedAt: time(124),
      },
    ]);
    await db.db.insert(outboundDispatches).values(
      (
        [
          [ai, 'AI_REPLY', 'DELIVERED'],
          [crm, 'CRM_MANUAL', 'ACCEPTED'],
          [uncertain, 'CRM_MANUAL', 'UNKNOWN'],
          [suppressed, 'AI_REPLY', 'SUPPRESSED'],
          [contradictory, 'AI_REPLY', 'DELIVERED'],
        ] as const
      ).map(([entry, sourceKind, dispatchStatus]) => ({
        tenantId,
        connectionId,
        conversationId,
        messageId: entry.id,
        sourceKind,
        authorMembershipId: sourceKind === 'CRM_MANUAL' ? membershipId : null,
        recipientExternalId: 'fixture@lid',
        providerMessageId: entry.providerMessageId,
        body: entry.body!,
        attemptId: id(),
        correlationRef: id(),
        authorizationRevision: 'rev-1',
        dispatchStatus,
        suppressionReason: dispatchStatus === 'SUPPRESSED' ? 'takeover' : null,
        deliveryContradiction: entry === contradictory,
      })),
    );

    const window = await load();
    expect(window?.map((entry) => entry.text)).toEqual([
      'customer-1',
      'customer-3',
      'customer-4',
      'ai-sent',
      'native-sent',
      'crm-sent',
      ...Array.from({ length: 8 }, (_, i) => `customer-${i + 5}`),
    ]);
    expect(
      window?.filter((entry) => entry.currentBatch).map((entry) => entry.text),
    ).toEqual(['customer-1', 'customer-11', 'customer-12']);
    expect(Object.keys(window![0]!).sort()).toEqual([
      'author',
      'currentBatch',
      'messageId',
      'text',
    ]);

    // Both timestamps fall before the cut, but this row was not visible during
    // the first read. It would displace one of the previous ten incoming turns.
    await db.db.insert(messages).values(message(119, 'late-backdated'));
    await db.db
      .update(outboundDispatches)
      .set({ dispatchStatus: 'ACCEPTED' })
      .where(
        eq(outboundDispatches.providerMessageId, uncertain.providerMessageId!),
      );
    await expect(load()).resolves.toEqual(window);

    await db.db
      .update(outboundDispatches)
      .set({ deliveryContradiction: true })
      .where(eq(outboundDispatches.providerMessageId, ai.providerMessageId!));
    await expect(load()).resolves.toBeNull();
    await db.db
      .update(outboundDispatches)
      .set({ deliveryContradiction: false })
      .where(eq(outboundDispatches.providerMessageId, ai.providerMessageId!));
    await db.db
      .update(messages)
      .set({ body: 'reconciled-body' })
      .where(eq(messages.id, crm.id!));
    await expect(load()).resolves.toBeNull();
  });

  it('fails closed for the wrong tenant, requester, conversation or connection', async () => {
    await expect(
      load({ ...query, tenantId: otherTenantId }),
    ).resolves.toBeNull();
    await expect(load({ ...query, requesterId: id() })).resolves.toBeNull();
    await expect(load({ ...query, conversationId: id() })).resolves.toBeNull();
    await expect(load({ ...query, connectionId: id() })).resolves.toBeNull();
  });

  it('does not turn an inconsistent batch into a partial context', async () => {
    const broken = id();
    await db.db.insert(conversationBatches).values({
      ...query,
      id: broken,
      inboundGeneration: 2,
      controlRevision: 'rev-1',
      messageIds: [id()],
      deadlineAt: time(200),
    });
    await expect(load({ ...query, batchId: broken })).resolves.toBeNull();
    await db.db
      .delete(conversationBatches)
      .where(eq(conversationBatches.id, broken));
  });
});
