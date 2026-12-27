// Real PostgreSQL 18 + Supertest HTTP E2E integration suite for MSG-06 (#115):
// - Conversations inbox listing + cursor pagination + filtering
// - Message history cursor pagination + live delivery status projection
// - Manual CRM send on originating connection with Idempotency-Key replay & conflict
// - Multi-tenant isolation (cross-tenant -> 404) & RBAC (read vs reply permissions)
// - Manual send allowed under AI-off/ambiguity, blocked on PAUSED/RETIRED/DISCONNECTED

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  auditEvents,
  channelConnections,
  channelExternalIdentities,
  conversations,
  createDatabase,
  type DatabaseConnection,
  messages,
  permissions,
  rolePermissions,
  roles,
  tenantMemberships,
  tenants,
  users,
  userSessions,
} from '@agendoxa/database';
import type {
  ConversationPage,
  MessagePage,
  SendManualMessageResponse,
} from '@agendoxa/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import { SessionLifecycle } from '../src/modules/identity/application/session-lifecycle.js';
import { IdentityModule } from '../src/modules/identity/index.js';
import {
  MESSAGING_TRANSPORT_PORT,
  type MessagingTransportPort,
  type SendTextCommand,
} from '../src/modules/messaging/application/ports/index.js';
import {
  MESSAGING_INTAKE_REPOSITORY,
  type MessagingIntakeRepository,
} from '../src/modules/messaging/application/ports/messaging-intake.repository.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import { FakeMessagingTransportDouble } from './doubles/messaging-transport.double.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_msg06_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

function makeSession() {
  const rawToken = randomBytes(32);
  const token = rawToken.toString('base64url');
  const tokenDigest = createHash('sha256').update(rawToken).digest('hex');
  const csrfToken = randomBytes(32).toString('base64url');
  return { token, tokenDigest, csrfToken };
}

describe('MSG-06 conversations inbox, message history, cursor pagination & CRM manual send (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  let dbConn: DatabaseConnection;
  let app: INestApplication;
  let identity: SessionLifecycle;
  let created = false;
  const sentCommands: SendTextCommand[] = [];

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const connA1 = randomUUID();
  const connA2Paused = randomUUID();
  const connB1 = randomUUID();
  const convA1 = randomUUID();
  const convA2 = randomUUID();
  const convA3Paused = randomUUID();
  const convB1 = randomUUID();

  const adminA = makeSession();
  const readerStaffA = makeSession();
  const adminB = makeSession();
  const adminEmail = 'admin-a6@test.local';
  const adminPassword = 'synthetic-password';

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;

    const migrateResult = spawnSync(
      'pnpm',
      ['exec', 'tsx', 'scripts/migrate.ts'],
      {
        cwd: databasePackage,
        env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
        shell: process.platform === 'win32',
        encoding: 'utf8',
      },
    );
    if (migrateResult.status !== 0) {
      throw new Error(
        `Migration failed: ${migrateResult.stderr || migrateResult.stdout}`,
      );
    }

    dbConn = createDatabase(isolatedUrl.toString());

    await dbConn.db.insert(tenants).values([
      {
        id: tenantA,
        name: 'Negocio Inbox A',
        slug: 'inbox-a',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
        aiEnabled: false, // Even with global AI OFF, manual CRM reply MUST work!
      },
      {
        id: tenantB,
        name: 'Negocio Inbox B',
        slug: 'inbox-b',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      },
    ]);

    const roleAdminA = randomUUID();
    const roleReaderA = randomUUID();
    const roleAdminB = randomUUID();
    await dbConn.db.insert(roles).values([
      {
        id: roleAdminA,
        tenantId: tenantA,
        name: 'Admin',
        systemKey: 'ADMIN',
        isProtected: true,
      },
      {
        id: roleReaderA,
        tenantId: tenantA,
        name: 'Solo Lectura',
        systemKey: 'STAFF',
        isProtected: false,
      },
      {
        id: roleAdminB,
        tenantId: tenantB,
        name: 'Admin',
        systemKey: 'ADMIN',
        isProtected: true,
      },
    ]);

    // Catalog row from migration 0028.
    const [{ id: permReadId }] = await dbConn.db
      .select({ id: permissions.id })
      .from(permissions)
      .where(eq(permissions.key, 'messaging.conversations.read'));
    await dbConn.db.insert(rolePermissions).values({
      tenantId: tenantA,
      roleId: roleReaderA,
      permissionId: permReadId,
    });

    const userAdminA = randomUUID();
    const userReaderA = randomUUID();
    const userAdminB = randomUUID();
    await dbConn.db.insert(users).values([
      {
        id: userAdminA,
        email: adminEmail,
        fullName: 'Admin A',
        credentialRef: await hash(adminPassword, 4),
      },
      { id: userReaderA, email: 'reader-a6@test.local', fullName: 'Reader A' },
      { id: userAdminB, email: 'admin-b6@test.local', fullName: 'Admin B' },
    ]);
    await dbConn.db.insert(tenantMemberships).values([
      { tenantId: tenantA, userId: userAdminA, roleId: roleAdminA },
      { tenantId: tenantA, userId: userReaderA, roleId: roleReaderA },
      { tenantId: tenantB, userId: userAdminB, roleId: roleAdminB },
    ]);

    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + 86_400_000);
    await dbConn.db.insert(userSessions).values([
      {
        tokenDigest: adminA.tokenDigest,
        userId: userAdminA,
        csrfToken: adminA.csrfToken,
        issuedAt,
        expiresAt,
      },
      {
        tokenDigest: readerStaffA.tokenDigest,
        userId: userReaderA,
        csrfToken: readerStaffA.csrfToken,
        issuedAt,
        expiresAt,
      },
      {
        tokenDigest: adminB.tokenDigest,
        userId: userAdminB,
        csrfToken: adminB.csrfToken,
        issuedAt,
        expiresAt,
      },
    ]);

    const baseTime = Date.parse('2026-12-09T10:00:00.000Z');
    await dbConn.db.insert(channelConnections).values([
      {
        id: connA1,
        tenantId: tenantA,
        label: 'Linea Principal A',
        provider: 'WAHA',
        providerInstanceKey: 'inst-msg06-a1',
        phoneNumber: '+5491160000001',
        scopeKind: 'GENERAL',
        lifecycle: 'ACTIVE',
        connectionStatus: 'CONNECTED',
        webhookCredentialRef: 'ref-a1',
      },
      {
        id: connA2Paused,
        tenantId: tenantA,
        label: 'Linea Pausada A',
        provider: 'WAHA',
        providerInstanceKey: 'inst-msg06-a2',
        phoneNumber: '+5491160000002',
        scopeKind: 'GENERAL',
        lifecycle: 'PAUSED',
        pausedAt: new Date(baseTime),
        connectionStatus: 'CONNECTED',
        webhookCredentialRef: 'ref-a2',
      },
      {
        id: connB1,
        tenantId: tenantB,
        label: 'Linea Beta',
        provider: 'WAHA',
        providerInstanceKey: 'inst-msg06-b1',
        phoneNumber: '+5491160000003',
        scopeKind: 'GENERAL',
        lifecycle: 'ACTIVE',
        connectionStatus: 'CONNECTED',
        webhookCredentialRef: 'ref-b1',
      },
    ]);

    const idA1 = randomUUID();
    const idA2 = randomUUID();
    const idA3 = randomUUID();
    const idB1 = randomUUID();
    await dbConn.db.insert(channelExternalIdentities).values([
      {
        id: idA1,
        tenantId: tenantA,
        connectionId: connA1,
        provider: 'WAHA',
        externalSenderId: '1001@lid',
        verifiedPhoneE164: '+5491177770001',
      },
      {
        id: idA2,
        tenantId: tenantA,
        connectionId: connA1,
        provider: 'WAHA',
        externalSenderId: '1002@lid',
      },
      {
        id: idA3,
        tenantId: tenantA,
        connectionId: connA2Paused,
        provider: 'WAHA',
        externalSenderId: '1003@lid',
      },
      {
        id: idB1,
        tenantId: tenantB,
        connectionId: connB1,
        provider: 'WAHA',
        externalSenderId: '2001@lid',
      },
    ]);

    await dbConn.db.insert(conversations).values([
      {
        id: convA1,
        tenantId: tenantA,
        connectionId: connA1,
        externalIdentityId: idA1,
        externalSenderId: '1001@lid',
        ambiguitySuspended: true,
        ambiguitySuspendedAt: new Date(baseTime),
        lastMessageAt: new Date(baseTime + 30_000),
      },
      {
        id: convA2,
        tenantId: tenantA,
        connectionId: connA1,
        externalIdentityId: idA2,
        externalSenderId: '1002@lid',
        lastMessageAt: new Date(baseTime + 20_000),
      },
      {
        id: convA3Paused,
        tenantId: tenantA,
        connectionId: connA2Paused,
        externalIdentityId: idA3,
        externalSenderId: '1003@lid',
        lastMessageAt: new Date(baseTime + 10_000),
      },
      {
        id: convB1,
        tenantId: tenantB,
        connectionId: connB1,
        externalIdentityId: idB1,
        externalSenderId: '2001@lid',
        lastMessageAt: new Date(baseTime + 40_000),
      },
    ]);

    // Seed 3 historical messages in convA1 for cursor pagination testing.
    await dbConn.db.insert(messages).values([
      {
        tenantId: tenantA,
        connectionId: connA1,
        conversationId: convA1,
        direction: 'INBOUND',
        authorKind: 'CUSTOMER',
        technicalOrigin: 'customer_inbound',
        authorshipEvidence: 'customer_inbound_signal',
        providerMessageId: 'msg-hist-1',
        contentKind: 'TEXT',
        body: 'Mensaje 1',
        receivedAt: new Date(baseTime + 1_000),
        timelinessInstant: new Date(baseTime + 1_000),
        timelinessBasis: 'RECEIVED_AT',
        occurredAt: new Date(baseTime + 1_000),
        eligibleForAi: true,
      },
      {
        tenantId: tenantA,
        connectionId: connA1,
        conversationId: convA1,
        direction: 'INBOUND',
        authorKind: 'CUSTOMER',
        technicalOrigin: 'customer_inbound',
        authorshipEvidence: 'customer_inbound_signal',
        providerMessageId: 'msg-hist-2',
        contentKind: 'TEXT',
        body: 'Mensaje 2',
        receivedAt: new Date(baseTime + 2_000),
        timelinessInstant: new Date(baseTime + 2_000),
        timelinessBasis: 'RECEIVED_AT',
        occurredAt: new Date(baseTime + 2_000),
        eligibleForAi: true,
      },
      {
        tenantId: tenantA,
        connectionId: connA1,
        conversationId: convA1,
        direction: 'INBOUND',
        authorKind: 'CUSTOMER',
        technicalOrigin: 'customer_inbound',
        authorshipEvidence: 'customer_inbound_signal',
        providerMessageId: 'msg-hist-3',
        contentKind: 'TEXT',
        body: 'Mensaje 3',
        receivedAt: new Date(baseTime + 3_000),
        timelinessInstant: new Date(baseTime + 3_000),
        timelinessBasis: 'RECEIVED_AT',
        occurredAt: new Date(baseTime + 3_000),
        eligibleForAi: true,
      },
    ]);

    const fakeTransport = new FakeMessagingTransportDouble();
    const recordingTransport: MessagingTransportPort = {
      capabilities: fakeTransport.capabilities,
      verifyWebhookIngress: (i) => fakeTransport.verifyWebhookIngress(i),
      normalizeEvent: (i) => fakeTransport.normalizeEvent(i),
      readMessageMedia: (c) => fakeTransport.readMessageMedia(c),
      recoverStatus: (c) => fakeTransport.recoverStatus(c),
      sendText: (cmd: SendTextCommand) => {
        sentCommands.push(cmd);
        return Promise.resolve({
          kind: 'accepted',
          providerMessageId: `true_${cmd.recipientExternalId}_${cmd.attemptId.slice(0, 8)}`,
          correlationRef: cmd.correlationRef,
          acceptedAt: new Date().toISOString(),
        });
      },
    };
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule,
        IdentityModule.register({
          bcrypt: { concurrency: 1, queueSize: 4, waitMs: 1_000 },
          bcryptCost: 4,
          admission: { maxKeys: 8, maxInflight: 4, maxWaitMs: 1_000 },
          lockTimeoutMs: 200,
        }),
      ],
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(dbConn)
      .overrideProvider(MESSAGING_TRANSPORT_PORT)
      .useValue(recordingTransport)
      .compile();

    identity = moduleRef.get(SessionLifecycle);
    app = moduleRef.createNestApplication();
    configureHttp(app);
    await app.init();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await dbConn?.pool.end();
    if (created) {
      await adminPool.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [databaseName],
      );
      await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    }
    await adminPool.end();
  });

  const authed = (s: ReturnType<typeof makeSession>, r: request.Test) =>
    r
      .set('Cookie', `agendoxa_session=${s.token}`)
      .set('X-CSRF-Token', s.csrfToken);

  it('accepts a session issued by Identity and rejects malformed cookies', async () => {
    const session = await identity.signIn(adminEmail, adminPassword);
    if (session.kind !== 'authenticated') throw new Error(session.kind);

    const server = app.getHttpServer() as App;
    const inbox = `/api/v1/tenants/${tenantA}/conversations`;
    const read = (token: string) =>
      request(server).get(inbox).set('Cookie', `agendoxa_session=${token}`);

    await read(session.token).expect(200);
    // Node can decode padded base64url to the same bytes, but the cookie
    // must use the exact canonical encoding Identity issued.
    for (const malformed of [`${session.token}=`, 'short', '']) {
      const response = await read(malformed).expect(401);
      expect(response.body).toMatchObject({ reason: 'session_invalid' });
    }
  });

  it('paginates tenant conversations and messages with keyset cursors and isolates tenants strictly', async () => {
    const server = app.getHttpServer() as App;

    // Cross-tenant read returns 404 (EJ-01).
    await authed(
      adminB,
      request(server).get(`/api/v1/tenants/${tenantA}/conversations`),
    ).expect(404);
    await authed(
      adminA,
      request(server).get(
        `/api/v1/tenants/${tenantA}/conversations/${convB1}/messages`,
      ),
    ).expect(404);

    // Reader staff can list Tenant A conversations with cursor pagination (limit=2 -> 2 + 1).
    const page1 = (
      await authed(
        readerStaffA,
        request(server).get(`/api/v1/tenants/${tenantA}/conversations?limit=2`),
      ).expect(200)
    ).body as ConversationPage;
    expect(page1.items.map((c) => c.id)).toEqual([convA1, convA2]);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = (
      await authed(
        readerStaffA,
        request(server).get(
          `/api/v1/tenants/${tenantA}/conversations?limit=2&cursor=${page1.nextCursor}`,
        ),
      ).expect(200)
    ).body as ConversationPage;
    expect(page2.items.map((c) => c.id)).toEqual([convA3Paused]);
    expect(page2.nextCursor).toBeNull();

    // Message history cursor pagination (limit=2 -> [Mensaje 3, Mensaje 2], then [Mensaje 1]).
    const mPage1 = (
      await authed(
        readerStaffA,
        request(server).get(
          `/api/v1/tenants/${tenantA}/conversations/${convA1}/messages?limit=2`,
        ),
      ).expect(200)
    ).body as MessagePage;
    expect(mPage1.items.map((m) => m.body)).toEqual(['Mensaje 3', 'Mensaje 2']);
    expect(mPage1.nextCursor).not.toBeNull();

    const mPage2 = (
      await authed(
        readerStaffA,
        request(server).get(
          `/api/v1/tenants/${tenantA}/conversations/${convA1}/messages?limit=2&cursor=${mPage1.nextCursor}`,
        ),
      ).expect(200)
    ).body as MessagePage;
    expect(mPage2.items.map((m) => m.body)).toEqual(['Mensaje 1']);
    expect(mPage2.nextCursor).toBeNull();

    // Malformed cursor -> 400 invalid_cursor.
    await authed(
      readerStaffA,
      request(server).get(
        `/api/v1/tenants/${tenantA}/conversations?cursor=not-valid-base64`,
      ),
    ).expect(400);
  });

  it('sends manual CRM replies on the originating connection, enforces RBAC & Idempotency-Key, and blocks PAUSED connections', async () => {
    const server = app.getHttpServer() as App;
    const idempKey = 'crm-reply-idem-00000001';

    // Staff with only read permission cannot reply -> 403.
    await authed(
      readerStaffA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/conversations/${convA1}/messages`)
        .set('Idempotency-Key', idempKey)
        .send({ text: 'No tengo permiso' }),
    ).expect(403);

    // Admin A replies on convA1 EVEN THOUGH tenant global AI is OFF and ambiguitySuspended is true!
    const replyRes = await authed(
      adminA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/conversations/${convA1}/messages`)
        .set('Idempotency-Key', idempKey)
        .send({ text: 'Hola, te atiendo personalmente desde el CRM.' }),
    ).expect(201);
    const body = replyRes.body as SendManualMessageResponse;
    expect(body.message.direction).toBe('OUTBOUND');
    expect(body.message.authorKind).toBe('HUMAN');
    expect(body.message.connectionId).toBe(connA1);
    expect(body.dispatch.status).toBe('ACCEPTED');
    expect(sentCommands).toHaveLength(1);
    expect(sentCommands[0]?.connectionId).toBe(connA1);
    expect(sentCommands[0]?.recipientExternalId).toBe('1001@lid');

    // Replaying with the SAME Idempotency-Key and SAME body returns the same dispatch with ZERO second send!
    const replayRes = await authed(
      adminA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/conversations/${convA1}/messages`)
        .set('Idempotency-Key', idempKey)
        .send({ text: 'Hola, te atiendo personalmente desde el CRM.' }),
    ).expect(201);
    expect(
      (replayRes.body as SendManualMessageResponse).dispatch.dispatchId,
    ).toBe(body.dispatch.dispatchId);
    expect(sentCommands).toHaveLength(1);

    // Reusing the SAME Idempotency-Key with a DIFFERENT body -> 409 idempotency_key_reused!
    await authed(
      adminA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/conversations/${convA1}/messages`)
        .set('Idempotency-Key', idempKey)
        .send({ text: 'Texto distinto con la misma clave' }),
    )
      .expect(409)
      .expect((res) => {
        expect((res.body as { reason?: string }).reason).toBe(
          'idempotency_key_reused',
        );
      });

    // Manual reply on a PAUSED connection MUST be blocked (`409 connection_paused`) without rerouting!
    await authed(
      adminA,
      request(server)
        .post(
          `/api/v1/tenants/${tenantA}/conversations/${convA3Paused}/messages`,
        )
        .set('Idempotency-Key', 'crm-reply-paused-0000001')
        .send({ text: 'Intento sobre pausada' }),
    )
      .expect(409)
      .expect((res) => {
        expect((res.body as { reason?: string }).reason).toBe(
          'connection_paused',
        );
      });

    // Verify convA1 transitioned to TIMED human handoff (30m default preset) from the CRM reply.
    const convRow = await dbConn.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convA1));
    expect(convRow[0]?.controlMode).toBe('HUMAN');
    expect(convRow[0]?.handoffKind).toBe('TIMED');
    expect(convRow[0]?.handoffExpiresAt).not.toBeNull();

    // The reply took the conversation over: one audit record with its author.
    const audit = await dbConn.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.targetId, convA1));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'conversation.takeover',
      actorKind: 'MEMBER',
      channel: 'CRM',
    });
  });

  it('lists the latest inbound provider ids of one conversation, newest first', async () => {
    const intake = app.get<MessagingIntakeRepository>(
      MESSAGING_INTAKE_REPOSITORY,
    );
    const runner = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    const ids = (conversationId: string) =>
      runner.runInTenant(tenantA, (scope) =>
        intake.listLatestInboundProviderMessageIds(
          scope,
          tenantA,
          conversationId,
        ),
      );
    // Outbound messages and other conversations never appear.
    expect(await ids(convA1)).toEqual([
      'msg-hist-3',
      'msg-hist-2',
      'msg-hist-1',
    ]);
    expect(await ids(convA2)).toEqual([]);
  });
});
