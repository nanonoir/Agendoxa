// Real PostgreSQL suite for WAHA restriction detection (delivery A, #354):
// migration 0030 backfill and constraints, stale poll vs webhook, audit dedupe,
// blocked sends, backlog retention and tenant isolation. No provider is called.

import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditEvents,
  channelConnections,
  channelExternalIdentities,
  connectionReplyContacts,
  conversations,
  createDatabase,
  type DatabaseConnection,
  messages,
  roles,
  tenantMemberships,
  tenants,
  users,
} from '@agendoxa/database';
import { asc, eq } from 'drizzle-orm';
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
import { createAuthenticatedWebhookIngress } from '../src/modules/messaging/adapters/in/webhook/authenticated-webhook-ingress.factory.js';
import { normalizeWahaEvent } from '../src/modules/messaging/adapters/in/webhook/waha-event-normalizer.js';
import { DrizzleChannelConnectionRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-channel-connection.repository.js';
import { DrizzleMessagingAuditWriter } from '../src/modules/messaging/adapters/out/persistence/drizzle-messaging-audit.writer.js';
import { DrizzleMessagingIntakeRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-messaging-intake.repository.js';
import {
  InMemoryWebhookSecretResolver,
  validateWahaAdapterConfig,
} from '../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WahaHttpClient } from '../src/modules/messaging/adapters/out/waha/waha-http.client.js';
import { WAHA_PROVIDER_ID } from '../src/modules/messaging/adapters/out/waha/waha-pinning.js';
import { WahaSessionLifecycleAdapter } from '../src/modules/messaging/adapters/out/waha/waha-session-lifecycle.adapter.js';
import { ChannelConnectionsService } from '../src/modules/messaging/application/use-cases/channel-connections.service.js';
import {
  ConnectionObservationService,
  observationInput,
  type ConnectionKey,
} from '../src/modules/messaging/application/use-cases/connection-observation.service.js';
import { MessagingWorkerService } from '../src/modules/messaging/application/use-cases/messaging-worker.service.js';
import { OutboundDispatchService } from '../src/modules/messaging/application/use-cases/outbound-dispatch.service.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import { DrizzleTransactionRunner } from '../src/platform/transactions/drizzle-transaction-runner.js';
import {
  wahaSessionStatus,
  wahaTimelock,
} from './messaging/waha-restriction.fixtures.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_msg_a_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const migrations = fileURLToPath(
  new URL('../../../packages/database/drizzle', import.meta.url),
);

/** A copy of the migrations folder whose journal stops before 0030. */
async function migrationsBefore0030(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'agendoxa-pre-0030-'));
  await cp(migrations, folder, { recursive: true });
  const path = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(path, 'utf8')) as {
    entries: Array<{ tag: string }>;
  };
  journal.entries = journal.entries.slice(
    0,
    journal.entries.findIndex(({ tag }) => tag.startsWith('0030')),
  );
  await writeFile(path, JSON.stringify(journal));
  return folder;
}

const tenantA = randomUUID();
const tenantB = randomUUID();
const connA = randomUUID();
const connB = randomUUID();
const membershipA = randomUUID();
const keyA: ConnectionKey = { tenantId: tenantA, connectionId: connA };
const T0 = Date.parse('2026-01-10T12:00:00.000Z');

describe('messaging restriction (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  let database: DatabaseConnection;
  let runner: DrizzleTransactionRunner;
  let connections: DrizzleChannelConnectionRepository;
  let intake: DrizzleMessagingIntakeRepository;
  let observations: ConnectionObservationService;
  let created = false;
  let preFolder: string | undefined;

  const scheduler = { enqueue: vi.fn(() => Promise.resolve()) };

  /** Seeds a conversation with one eligible unbatched inbound message. */
  async function conversation(label: string, connectionId = connA) {
    const tenantId = connectionId === connA ? tenantA : tenantB;
    const identityId = randomUUID();
    const conversationId = randomUUID();
    await database.db.insert(channelExternalIdentities).values({
      id: identityId,
      tenantId,
      connectionId,
      provider: 'WAHA',
      externalSenderId: `${label}@lid`,
    });
    await database.db.insert(conversations).values({
      id: conversationId,
      tenantId,
      connectionId,
      externalIdentityId: identityId,
      externalSenderId: `${label}@lid`,
      lastMessageAt: new Date(T0),
      inboundGeneration: 1,
    });
    await database.db.insert(messages).values({
      tenantId,
      connectionId,
      conversationId,
      direction: 'INBOUND',
      authorKind: 'CUSTOMER',
      technicalOrigin: 'customer_inbound',
      authorshipEvidence: 'customer_inbound_signal',
      providerMessageId: `in-${label}`,
      contentKind: 'TEXT',
      body: 'synthetic',
      receivedAt: new Date(T0),
      timelinessInstant: new Date(T0),
      timelinessBasis: 'RECEIVED_AT',
      occurredAt: new Date(T0),
      eligibleForAi: true,
    });
    return { identityId, conversationId, tenantId, connectionId };
  }

  async function dispatch(
    target: Awaited<ReturnType<typeof conversation>>,
    sourceKind: 'AI_REPLY' | 'CRM_MANUAL',
  ) {
    const record = await runner.runInTenant(target.tenantId, (scope) =>
      intake.createOutboundDispatch(scope, {
        id: randomUUID(),
        tenantId: target.tenantId,
        connectionId: target.connectionId,
        conversationId: target.conversationId,
        sourceKind,
        authorMembershipId: sourceKind === 'CRM_MANUAL' ? membershipA : null,
        recipientExternalId: 'recipient@lid',
        body: 'synthetic',
        attemptId: randomUUID(),
        correlationRef: randomUUID(),
        authorizationRevision: 'rev-0',
        now: new Date(),
      }),
    );
    return record.id;
  }

  function outbound(outcome: 'accepted' | 'restricted' = 'accepted') {
    const sendText = vi.fn((command: { correlationRef: string }) =>
      Promise.resolve(
        outcome === 'accepted'
          ? {
              kind: 'accepted',
              providerMessageId: `out-${command.correlationRef}`,
              correlationRef: command.correlationRef,
              acceptedAt: new Date().toISOString(),
            }
          : {
              kind: 'unknown',
              correlationRef: command.correlationRef,
              failure: { code: 'invalid_response' },
              signals: { restriction: 'active' },
            },
      ),
    );
    const service = new OutboundDispatchService(
      runner,
      intake,
      scheduler as never,
      { sendText } as never,
      undefined,
      observations,
    );
    return { service, sendText };
  }

  const restrict = (observedAt = new Date()) =>
    observations.apply(keyA, {
      source: 'webhook',
      status: 'CONNECTED',
      signals: { restriction: 'active' },
      observedAt,
    });
  /** Only a fresh provider read may end an episode. */
  const end = () =>
    observations.apply(keyA, {
      source: 'poll',
      status: 'CONNECTED',
      signals: { restriction: 'ended' },
      observedAt: new Date(),
    });
  const row = async (id = connA) =>
    (
      await database.db
        .select()
        .from(channelConnections)
        .where(eq(channelConnections.id, id))
    )[0]!;
  const auditActions = async () =>
    (
      await database.db
        .select({ action: auditEvents.action })
        .from(auditEvents)
        .where(eq(auditEvents.tenantId, tenantA))
        .orderBy(asc(auditEvents.action))
    ).map(({ action }) => action);

  let backfillKnown: string;
  let backfillInboundOnly: string;

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    database = createDatabase(isolatedUrl.toString());
    preFolder = await migrationsBefore0030();
    await migrate(database.db, { migrationsFolder: preFolder });

    // Pre-0030 data, inserted with SQL: the schema objects already expect 0030.
    const userId = randomUUID();
    const roleId = randomUUID();
    await database.db.insert(tenants).values(
      [tenantA, tenantB].map((id, index) => ({
        id,
        name: `Tenant ${index}`,
        slug: `tenant-${index}`,
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      })),
    );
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

    for (const [id, tenantId, digit] of [
      [connA, tenantA, '1'],
      [connB, tenantB, '2'],
    ] as const) {
      await database.pool.query(
        `INSERT INTO channel_connections
           (id, tenant_id, label, provider, provider_instance_key, phone_number,
            scope_kind, lifecycle, connection_status, webhook_credential_ref)
         VALUES ($1, $2, 'Line', 'WAHA', $3, $4, 'GENERAL', 'ACTIVE',
                 'CONNECTED', $3)`,
        [id, tenantId, `inst-${digit}`, `+1202555010${digit}`],
      );
    }
    const known = await conversation('backfill-native');
    const inboundOnly = await conversation('backfill-inbound');
    backfillKnown = known.identityId;
    backfillInboundOnly = inboundOnly.identityId;
    await database.db.insert(messages).values({
      tenantId: tenantA,
      connectionId: connA,
      conversationId: known.conversationId,
      direction: 'OUTBOUND',
      authorKind: 'HUMAN',
      technicalOrigin: 'native_device',
      authorshipEvidence: 'provider_confirmed_native_human',
      providerMessageId: 'native-1',
      contentKind: 'TEXT',
      body: 'synthetic',
      receivedAt: new Date(T0),
      timelinessInstant: new Date(T0),
      timelinessBasis: 'RECEIVED_AT',
      occurredAt: new Date(T0),
      eligibleForAi: false,
    });

    await migrate(database.db, { migrationsFolder: migrations });

    runner = new DrizzleTransactionRunner(
      database.pool,
      new DrizzleTenantGuard(),
    );
    connections = new DrizzleChannelConnectionRepository(database.db);
    intake = new DrizzleMessagingIntakeRepository(database.db);
    observations = new ConnectionObservationService(
      runner,
      connections,
      intake,
      new DrizzleMessagingAuditWriter(),
    );
  }, 120_000);

  afterAll(async () => {
    await database?.close();
    if (created) {
      await adminPool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    }
    await adminPool.end();
    if (preFolder) await rm(preFolder, { recursive: true, force: true });
  });

  it('backfills known contacts only from outbound evidence', async () => {
    const contacts = await database.db.select().from(connectionReplyContacts);
    expect(contacts.map((c) => [c.externalIdentityId, c.source])).toEqual([
      [backfillKnown, 'BACKFILL_NATIVE'],
    ]);
    expect(backfillInboundOnly).not.toBe(backfillKnown);
  });

  it('enforces the restriction and contact constraints', async () => {
    for (const assignment of [
      'restricted_at = now()',
      "last_error_code = 'PROVIDER_RESTRICTED'",
      'requires_relink = true',
      "warning_code = 'THIRD'",
    ]) {
      await expect(
        database.pool.query(
          `UPDATE channel_connections SET ${assignment} WHERE id = $1`,
          [connA],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }
    // An identity of one connection cannot be a contact of another.
    await expect(
      database.pool.query(
        `INSERT INTO connection_reply_contacts
           (tenant_id, connection_id, external_identity_id, first_outbound_at, source)
         VALUES ($1, $2, $3, now(), 'ACCEPTED_SEND')`,
        [tenantB, connB, backfillKnown],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('cannot apply or read across tenants', async () => {
    await expect(
      observations.apply(
        { tenantId: tenantB, connectionId: connA },
        {
          source: 'webhook',
          signals: { restriction: 'active' },
          observedAt: new Date(),
        },
      ),
    ).resolves.toBeNull();
    expect((await row()).restrictedAt).toBeNull();
    await expect(
      runner.runInTenant(tenantB, (scope) =>
        intake.isReplyContactKnown(scope, tenantB, connA, backfillKnown),
      ),
    ).resolves.toBe(false);
  });

  it('keeps a restriction that arrived while a poll was in flight', async () => {
    const pollStartedAt = new Date();
    const planned = (await row()).restrictionRevision;
    await restrict();
    await observations.apply(keyA, {
      source: 'poll',
      status: 'CONNECTED',
      signals: { restriction: 'ended' },
      observedAt: pollStartedAt,
      expectedRevision: planned,
    });
    expect(await row()).toMatchObject({
      lastErrorCode: 'PROVIDER_RESTRICTED',
      restrictionEndedAt: null,
    });
    await end();
  });

  it('audits one start and one end for concurrent and repeated signals', async () => {
    const before = await auditActions();
    await Promise.all([restrict(), restrict(), restrict()]);
    await restrict();
    await Promise.all([end(), end()]);
    const added = (await auditActions()).length - before.length;
    expect(added).toBe(2);
    expect(await auditActions()).toEqual(
      expect.arrayContaining([
        'messaging.connection_restricted',
        'messaging.connection_restriction_ended',
      ]),
    );
  });

  it('retains the backlog unbatched and holds it on release', async () => {
    const target = await conversation('backlog');
    await restrict();
    const due = await intake.listDueUngroupedConversations(new Date());
    expect(due.map((d) => d.conversationId)).not.toContain(
      target.conversationId,
    );
    const eligible = async () =>
      (
        await database.db
          .select({ eligible: messages.eligibleForAi })
          .from(messages)
          .where(eq(messages.conversationId, target.conversationId))
      )[0]!.eligible;
    expect(await eligible()).toBe(true);
    await end();
    expect(await eligible()).toBe(false);
  });

  it('blocks manual and automatic sends while restricted', async () => {
    const target = await conversation('blocked');
    await restrict();
    const { service, sendText } = outbound();

    await expect(
      service.executeDispatch(tenantA, await dispatch(target, 'CRM_MANUAL')),
    ).rejects.toMatchObject({ reason: 'connection_restricted' });
    await expect(
      service.executeDispatch(tenantA, await dispatch(target, 'AI_REPLY')),
    ).resolves.toMatchObject({
      kind: 'suppressed',
      reason: 'connection_restricted',
    });
    expect(sendText).not.toHaveBeenCalled();

    // An unconditional status write cannot erase the restriction.
    await runner.runInTenant(tenantA, (scope) =>
      connections.updateConnectionStatus(scope, tenantA, connA, {
        status: 'CONNECTED',
        error: null,
        now: new Date(),
      }),
    );
    expect((await row()).lastErrorCode).toBe('PROVIDER_RESTRICTED');
    await end();
  });

  it('keeps a restricted send unknown and restricts the connection', async () => {
    const target = await conversation('signal');
    const { service } = outbound('restricted');
    await expect(
      service.executeDispatch(tenantA, await dispatch(target, 'CRM_MANUAL')),
    ).resolves.toMatchObject({ dispatch: { dispatchStatus: 'UNKNOWN' } });
    expect((await row()).lastErrorCode).toBe('PROVIDER_RESTRICTED');
    await end();
  });

  it('caps first contacts only', async () => {
    const fresh = await conversation('capped-new');
    const known = await conversation('capped-known');
    const { service, sendText } = outbound();
    await service.executeDispatch(tenantA, await dispatch(known, 'CRM_MANUAL'));
    await observations.apply(keyA, {
      source: 'webhook',
      signals: { cap: 'capped', warning: 'none' },
      observedAt: new Date(),
    });

    await expect(
      service.executeDispatch(tenantA, await dispatch(fresh, 'CRM_MANUAL')),
    ).rejects.toMatchObject({ reason: 'new_contacts_capped' });
    await expect(
      service.executeDispatch(tenantA, await dispatch(known, 'CRM_MANUAL')),
    ).resolves.toMatchObject({ kind: 'completed' });
    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it('counts acceptance proven later as a known contact', async () => {
    const target = await conversation('late-ack');
    const dispatchId = await dispatch(target, 'CRM_MANUAL');
    await runner.runInTenant(tenantA, (scope) =>
      intake.applyDeliveryUpdate(scope, {
        tenantId: tenantA,
        connectionId: connA,
        dispatchId,
        providerMessageId: 'late-ack-1',
        state: 'DELIVERED',
        occurredAt: new Date(),
        now: new Date(),
      }),
    );
    await expect(
      runner.runInTenant(tenantA, (scope) =>
        intake.isReplyContactKnown(scope, tenantA, connA, target.identityId),
      ),
    ).resolves.toBe(true);
  });

  describe('against a simulated WAHA session', () => {
    let server: Server;
    let service: ChannelConnectionsService;
    let worker: MessagingWorkerService;
    let waha: {
      status: string;
      timelock: unknown;
      capping: unknown;
      me: Record<string, unknown> | null;
      /** A banned device keeps them: a restart reconnects without a QR. */
      credentials?: boolean;
    };
    /** `start` and `restart` calls received. */
    let restarts = 0;
    /** WAHA pushes a changed timelock state before it answers the read. */
    let onTimelockRead: (() => Promise<void>) | null = null;

    beforeAll(async () => {
      server = createServer((req, res) => {
        const url = req.url ?? '';
        const own = url.includes('inst-1');
        // As the pinned version: /start ignores a session that is still
        // registered, and FAILED ones are; /restart rebuilds it.
        if (req.method === 'POST' && url.endsWith('/restart') && own) {
          restarts += 1;
          waha = waha.credentials
            ? { ...waha, status: 'WORKING' }
            : { ...waha, status: 'SCAN_QR_CODE', me: null };
        }
        const body = !own
          ? { status: 'WORKING' }
          : url.endsWith('/timelock')
            ? waha.timelock
            : url.endsWith('/capping')
              ? waha.capping
              : url.includes('/auth/qr')
                ? { value: '2@synthetic' }
                : { status: waha.status, me: waha.me };
        const push =
          own && url.endsWith('/timelock') ? onTimelockRead?.() : undefined;
        void Promise.resolve(push).then(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
        });
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const config = validateWahaAdapterConfig({
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        apiKey: 'waha-outbound-integration-key',
      });
      const lifecycle = new WahaSessionLifecycleAdapter({
        config,
        httpClient: new WahaHttpClient({ config }),
        secretResolver: new InMemoryWebhookSecretResolver([]),
      });
      const audit = new DrizzleMessagingAuditWriter();
      service = new ChannelConnectionsService(
        runner,
        { require: () => Promise.resolve() } as never,
        connections,
        { encrypt: () => 'synthetic' } as never,
        audit,
        lifecycle,
        intake,
      );
      worker = new MessagingWorkerService(
        null,
        runner,
        intake,
        scheduler as never,
        outbound().service,
        audit,
        undefined,
        lifecycle,
        connections,
        observations,
      );
    });

    afterAll(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    beforeEach(async () => {
      onTimelockRead = null;
      waha = {
        status: 'WORKING',
        timelock: wahaTimelock.inactive,
        capping: { cappingStatus: 'NONE' },
        me: null,
      };
      await poll();
      expect(await row()).toMatchObject({
        connectionStatus: 'CONNECTED',
        lastErrorCode: null,
      });
    });

    /** Instants have millisecond precision: keep consecutive facts apart. */
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

    /** A 60 s reconciliation pass. */
    async function poll() {
      await tick();
      await worker.reconcileConnectionObservations();
    }

    /** A `session.status` webhook through the real normalizer. */
    async function webhook(
      payload: Record<string, unknown>,
      timestamp = Date.now(),
    ) {
      const normalized = normalizeWahaEvent(
        createAuthenticatedWebhookIngress({
          provider: WAHA_PROVIDER_ID,
          assignment: {
            status: 'active',
            tenantId: tenantA,
            connectionId: connA,
            providerInstanceKey: 'inst-1',
          },
          receivedAt: new Date().toISOString(),
          parsedPayload: {
            event: 'session.status',
            session: 'inst-1',
            timestamp,
            payload,
          },
          authenticationKind: 'cryptographic_signature',
        }),
      );
      if (
        normalized.kind !== 'normalized' ||
        normalized.event.kind !== 'connection'
      ) {
        throw new Error('expected a connection event');
      }
      await observations.apply(
        keyA,
        observationInput(normalized.event.observation, 'webhook'),
      );
      await tick();
    }

    const requestQr = () =>
      service.requestQrChallenge({ tenantId: tenantA } as never, connA);

    it('keeps the restriction when the WAHA timer expires, until WhatsApp confirms', async () => {
      await webhook(wahaSessionStatus.timelockActive);
      waha.timelock = wahaTimelock.active;
      await webhook(wahaSessionStatus.timelockTimerExpired);
      waha.me = { reachoutTimelock: wahaTimelock.inactive };
      await poll();
      expect((await row()).lastErrorCode).toBe('PROVIDER_RESTRICTED');

      waha.timelock = wahaTimelock.inactive;
      await poll();
      expect(await row()).toMatchObject({
        lastErrorCode: null,
        connectionStatus: 'CONNECTED',
      });
    });

    it('releases on the next pass when the read itself makes WAHA push a webhook', async () => {
      await webhook(wahaSessionStatus.timelockActive);
      waha.timelock = wahaTimelock.inactive;
      let pushes = 0;
      onTimelockRead = async () => {
        onTimelockRead = null;
        pushes += 1;
        await webhook(wahaSessionStatus.timelockTimerExpired);
      };
      await poll();
      expect(pushes).toBe(1);
      expect((await row()).lastErrorCode).toBe('PROVIDER_RESTRICTED');

      await poll();
      expect(await row()).toMatchObject({
        lastErrorCode: null,
        connectionStatus: 'CONNECTED',
      });
    });

    it.each([
      ['a lost logout', []],
      ['a replaced stream', [wahaSessionStatus.streamReplaced]],
      ['a connect failure', [wahaSessionStatus.connectFailure]],
    ])(
      'recovers from %s: QR request, relink latch, confirmed pairing',
      async (_name, events) => {
        await webhook(wahaSessionStatus.timelockActive);
        waha.status = 'FAILED';
        waha.me = { reachoutTimelock: wahaTimelock.active };
        for (const event of events) await webhook(event);
        await poll();
        // Settings offers the QR from here: restricted and not connected.
        expect(await row()).toMatchObject({
          connectionStatus: 'DISCONNECTED',
          lastErrorCode: 'PROVIDER_RESTRICTED',
          requiresRelink: false,
        });

        // The `SCAN_QR_CODE` webhook never arrives: the challenge is the proof.
        await expect(requestQr()).resolves.toMatchObject({
          qrData: '2@synthetic',
        });
        expect(await row()).toMatchObject({
          connectionStatus: 'AWAITING_QR',
          lastErrorCode: 'PROVIDER_RESTRICTED',
          requiresRelink: true,
        });
        await poll();
        expect((await row()).lastErrorCode).toBe('PROVIDER_RESTRICTED');

        const { pairingGeneration } = await row();
        waha.status = 'WORKING';
        await tick();
        await webhook(wahaSessionStatus.working);
        expect(await row()).toMatchObject({
          connectionStatus: 'CONNECTED',
          lastErrorCode: null,
          requiresRelink: false,
          pairingGeneration: pairingGeneration + 1,
        });
      },
    );

    it('recovers when the logout is delivered before the timelock', async () => {
      const at = Date.now();
      waha.status = 'FAILED';
      waha.me = { reachoutTimelock: wahaTimelock.active };
      await webhook(wahaSessionStatus.loggedOut, at + 1);
      await webhook(wahaSessionStatus.timelockActive, at);
      await poll();
      expect(await row()).toMatchObject({
        connectionStatus: 'DISCONNECTED',
        lastErrorCode: 'PROVIDER_RESTRICTED',
      });
      await requestQr();
      waha.status = 'WORKING';
      await poll();
      expect((await row()).lastErrorCode).toBeNull();
    });

    it('does not take a WORKING after the logout as a new pairing', async () => {
      await webhook(wahaSessionStatus.timelockActive);
      await tick();
      await webhook(wahaSessionStatus.loggedOut);
      await webhook(wahaSessionStatus.working);
      await poll();
      expect(await row()).toMatchObject({
        connectionStatus: 'DISCONNECTED',
        lastErrorCode: 'PROVIDER_RESTRICTED',
        requiresRelink: true,
      });
      // The real relink still clears it.
      await webhook(wahaSessionStatus.scanQr);
      await webhook(wahaSessionStatus.working);
      expect((await row()).lastErrorCode).toBeNull();
    });

    it('never restarts a temporarily banned number before the reported end', async () => {
      const context = { tenantId: tenantA } as never;
      const before = await auditActions();
      const banned = { reason: 'connection_temporarily_banned' };
      waha.status = 'FAILED';
      waha.credentials = true;
      restarts = 0;
      await webhook(wahaSessionStatus.temporaryBan);
      // A redelivery and a pass add no episode.
      await webhook(wahaSessionStatus.temporaryBan);
      await poll();
      expect(await row()).toMatchObject({
        connectionStatus: 'DISCONNECTED',
        lastErrorCode: 'PROVIDER_RESTRICTED',
        requiresRelink: false,
        restrictedUntil: null,
      });
      expect((await row()).bannedUntil!.getTime()).toBeGreaterThan(
        Date.now() + 3_500_000,
      );
      await expect(requestQr()).rejects.toMatchObject(banned);
      await expect(
        service.rotateWebhookSecret(context, connA),
      ).rejects.toMatchObject(banned);
      expect(restarts).toBe(0);

      // Time passes: only the QR action comes back.
      await database.pool.query(
        `UPDATE channel_connections SET banned_until = now() - interval '1 second'
         WHERE id = $1`,
        [connA],
      );
      await poll();
      expect((await row()).lastErrorCode).toBe('PROVIDER_RESTRICTED');
      await expect(requestQr()).rejects.toMatchObject({
        reason: 'connection_already_connected',
      });
      expect(restarts).toBe(1);
      expect((await row()).lastErrorCode).toBe('PROVIDER_RESTRICTED');

      // Even with every webhook lost, the pass finds it connected again and
      // the live read of an account without timelock ends the episode.
      await poll();
      const released = await row();
      expect(released).toMatchObject({
        connectionStatus: 'CONNECTED',
        lastErrorCode: null,
        bannedUntil: null,
      });
      expect(released.slowStartUntil).not.toBeNull();
      expect((await auditActions()).length - before.length).toBe(2);
    });

    it('clears a cap from the live read, not from the cached session', async () => {
      const capped = { cappingStatus: 'CAPPED' };
      waha.me = { messageCapping: capped };
      waha.capping = capped;
      await poll();
      await poll();
      expect((await row()).newContactsCapped).toBe(true);
      waha.capping = { cappingStatus: 'NONE' };
      await poll();
      expect((await row()).newContactsCapped).toBe(false);
    });

    it('keeps a healthy number connected on an unreadable session', async () => {
      waha.status = 'NEW_STATUS';
      await poll();
      expect((await row()).connectionStatus).toBe('CONNECTED');
    });
  });
});
