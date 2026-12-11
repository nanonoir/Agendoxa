// Real PostgreSQL 18 + NestJS AppModule integration & HTTP E2E suite for MSG-04 (#113):
// multi-tenant channel connections, global uniqueness, encrypted credential rotation,
// real IAM-03 session + RBAC authorization, T-2 external identity, QR pairing,
// pause/resume/retire, retired-binding webhook lookup, and WEB-01 public links.

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  channelConnectionCredentials,
  channelConnections,
  createDatabase,
  type DatabaseConnection,
  permissions,
  resources,
  rolePermissions,
  roles,
  tenantMemberships,
  tenants,
  users,
  userSessions,
} from '@agendoxa/database';
import type {
  ChannelConnection,
  PublicWhatsappLinkList,
  RotateWebhookSecretResponse,
} from '@agendoxa/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import { DrizzleMessagingPermissionChecker } from '../src/modules/messaging/adapters/in/http/messaging-request-context.js';
import {
  CHANNEL_CONNECTION_REPOSITORY,
  type ChannelConnectionRepository,
} from '../src/modules/messaging/application/ports/channel-connection.repository.js';
import {
  CUSTOMER_IDENTITY_PORT,
  type CustomerIdentityPort,
} from '../src/modules/messaging/application/ports/customer-identity.port.js';
import { MESSAGING_SESSION_LIFECYCLE_PORT } from '../src/modules/messaging/application/ports/index.js';
import { WAHA_WEBHOOK_SECRET_RESOLVER } from '../src/modules/messaging/messaging.module.js';
import type { WebhookSecretResolver } from '../src/modules/messaging/adapters/out/waha/waha-config.js';
import {
  PermissionDeniedError,
  verifiedTenantContext,
} from '../src/platform/context/tenant-context.js';
import { configureHttp } from '../src/platform/http/configure-http.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import { FakeMessagingSessionLifecycleDouble } from './doubles/messaging-transport.double.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_msg04_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

function makeSessionCredentials() {
  const rawToken = randomBytes(32);
  const token = rawToken.toString('base64url');
  const tokenDigest = createHash('sha256').update(rawToken).digest('hex');
  const csrfToken = randomBytes(32).toString('base64url');
  return { token, tokenDigest, csrfToken };
}

describe('MSG-04 channel connections, credentials, identity & public links (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  let dbConn: DatabaseConnection;
  let app: INestApplication;
  let created = false;
  const lifecycleDouble = new FakeMessagingSessionLifecycleDouble();

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const resourceA1 = randomUUID();
  const resourceA2 = randomUUID();
  const resourceB1 = randomUUID();

  const adminA = makeSessionCredentials();
  const staffA = makeSessionCredentials();
  const adminB = makeSessionCredentials();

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

    // Seed two tenants, resources, roles, memberships, and real IAM-03 user_sessions.
    await dbConn.db.insert(tenants).values([
      {
        id: tenantA,
        name: 'Barberia Alpha',
        slug: 'barberia-alpha',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      },
      {
        id: tenantB,
        name: 'Club Beta',
        slug: 'club-beta',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      },
    ]);

    await dbConn.db.insert(resources).values([
      {
        id: resourceA1,
        tenantId: tenantA,
        name: 'Juan Barbero',
        kind: 'PROFESSIONAL',
      },
      {
        id: resourceA2,
        tenantId: tenantA,
        name: 'Silla 2',
        kind: 'PHYSICAL',
      },
      {
        id: resourceB1,
        tenantId: tenantB,
        name: 'Cancha 1',
        kind: 'PHYSICAL',
      },
    ]);

    const roleAdminA = randomUUID();
    const roleStaffA = randomUUID();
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
        id: roleStaffA,
        tenantId: tenantA,
        name: 'Recepcion',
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

    const permReadId = randomUUID();
    await dbConn.db.insert(permissions).values({
      id: permReadId,
      key: 'messaging.connections.read',
      description: 'Read WhatsApp connections',
      isDelegable: true,
    });
    await dbConn.db.insert(rolePermissions).values({
      tenantId: tenantA,
      roleId: roleStaffA,
      permissionId: permReadId,
    });

    const userAdminA = randomUUID();
    const userStaffA = randomUUID();
    const userAdminB = randomUUID();
    await dbConn.db.insert(users).values([
      { id: userAdminA, email: 'admin-a@test.local', fullName: 'Admin A' },
      { id: userStaffA, email: 'staff-a@test.local', fullName: 'Staff A' },
      { id: userAdminB, email: 'admin-b@test.local', fullName: 'Admin B' },
    ]);

    await dbConn.db.insert(tenantMemberships).values([
      { tenantId: tenantA, userId: userAdminA, roleId: roleAdminA },
      { tenantId: tenantA, userId: userStaffA, roleId: roleStaffA },
      { tenantId: tenantB, userId: userAdminB, roleId: roleAdminB },
    ]);

    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + 24 * 60 * 60 * 1000);
    await dbConn.db.insert(userSessions).values([
      {
        tokenDigest: adminA.tokenDigest,
        userId: userAdminA,
        csrfToken: adminA.csrfToken,
        issuedAt,
        expiresAt,
      },
      {
        tokenDigest: staffA.tokenDigest,
        userId: userStaffA,
        csrfToken: staffA.csrfToken,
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

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(dbConn)
      .overrideProvider(MESSAGING_SESSION_LIFECYCLE_PORT)
      .useValue(lifecycleDouble)
      .compile();

    app = moduleRef.createNestApplication();
    configureHttp(app);
    await app.init();
  });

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

  const authed = (
    creds: ReturnType<typeof makeSessionCredentials>,
    req: request.Test,
  ) =>
    req
      .set('Cookie', `agendoxa_session=${creds.token}`)
      .set('X-CSRF-Token', creds.csrfToken);

  it('applies the same permission rule inside a guarded tenant transaction', async () => {
    const [staff] = await dbConn.db
      .select({
        membershipId: tenantMemberships.id,
        userId: tenantMemberships.userId,
      })
      .from(tenantMemberships)
      .innerJoin(users, eq(users.id, tenantMemberships.userId))
      .where(eq(users.email, 'staff-a@test.local'));
    const context = verifiedTenantContext({
      tenantId: tenantA,
      actor: { kind: 'member', ...staff! },
    });
    const checker = new DrizzleMessagingPermissionChecker(dbConn.db);
    const transactions = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    const inScope = (permission: string) =>
      transactions.runInTenant(tenantA, (scope) =>
        checker.requireInScope(scope, context, permission),
      );

    await expect(
      inScope('messaging.connections.read'),
    ).resolves.toBeUndefined();
    await expect(
      inScope('messaging.connections.manage'),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });
  it('enforces multi-tenant RBAC, global active/paused uniqueness, encrypted secret rotation, QR pairing, and WEB-01 public links', async () => {
    const server = app.getHttpServer() as App;

    // 1. Unauthenticated -> 401; Cross-tenant membership -> 404 (EJ-01); Staff without manage perm -> 403.
    await request(server)
      .get(`/api/v1/tenants/${tenantA}/channel-connections`)
      .expect(401);

    await authed(
      adminB,
      request(server).get(`/api/v1/tenants/${tenantA}/channel-connections`),
    ).expect(404);

    await authed(
      staffA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/channel-connections`)
        .send({
          label: 'No Permitida',
          number: '+5491112340001',
          scope: { kind: 'GENERAL' },
        }),
    ).expect(403);

    // 2. Admin A creates a GENERAL connection + a RESOURCES-scoped connection.
    const generalRes = await authed(
      adminA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/channel-connections`)
        .send({
          label: 'WhatsApp General',
          number: '+5491112340001',
          scope: { kind: 'GENERAL' },
        }),
    ).expect(201);
    const generalConn = generalRes.body as ChannelConnection;
    expect(generalConn.lifecycle).toBe('ACTIVE');
    expect(generalConn.status).toBe('AWAITING_QR');
    expect(generalConn.handoffPresetMinutes).toBe(30);
    // Secrets must NEVER leak in HTTP response.
    expect(JSON.stringify(generalConn)).not.toContain('whsec-');

    // Verify encrypted credential stored in PostgreSQL and decryptable via DrizzleWebhookSecretResolver.
    const credRows = await dbConn.db
      .select()
      .from(channelConnectionCredentials)
      .where(eq(channelConnectionCredentials.connectionId, generalConn.id));
    expect(credRows).toHaveLength(1);
    expect(credRows[0]?.activeSecretEncrypted.startsWith('v1:')).toBe(true);

    const secretResolver = app.get<WebhookSecretResolver>(
      WAHA_WEBHOOK_SECRET_RESOLVER,
    );
    const repo = app.get<ChannelConnectionRepository>(
      CHANNEL_CONNECTION_REPOSITORY,
    );
    const lookupBefore = await repo.resolveForWebhookByConnectionId(
      generalConn.id,
    );
    expect(lookupBefore.kind).toBe('found');
    if (lookupBefore.kind !== 'found') throw new Error('expected found');
    const instanceKey =
      lookupBefore.assignment.status === 'active'
        ? lookupBefore.assignment.providerInstanceKey
        : '';
    const keysBefore = await secretResolver.resolveVerificationKeys({
      credentialRef: lookupBefore.credential.credentialRef,
      connectionId: generalConn.id,
      providerInstanceKey: instanceKey,
    });
    expect(keysBefore).toHaveLength(1);
    expect((keysBefore?.[0] ?? '').length).toBeGreaterThan(20);

    // Rotate webhook secret -> bounded previous key preserved alongside new active key.
    const rotateRes = await authed(
      adminA,
      request(server)
        .post(
          `/api/v1/tenants/${tenantA}/channel-connections/${generalConn.id}/rotate-webhook-secret`,
        )
        .send({ overlapMinutes: 15 }),
    ).expect(200);
    const rotated = rotateRes.body as RotateWebhookSecretResponse;
    const keysDuringOverlap = await secretResolver.resolveVerificationKeys({
      credentialRef: rotated.credentialRef,
      connectionId: generalConn.id,
      providerInstanceKey: instanceKey,
    });
    expect(keysDuringOverlap).toHaveLength(2);
    expect(keysDuringOverlap?.[0]).not.toBe(keysBefore?.[0]);
    expect(keysDuringOverlap?.[1]).toBe(keysBefore?.[0]);

    // After the bounded rotation window expires, previous key is no longer accepted.
    const keysAfterExpiry = await secretResolver.resolveVerificationKeys({
      credentialRef: rotated.credentialRef,
      connectionId: generalConn.id,
      providerInstanceKey: instanceKey,
      nowMs: Date.parse(rotated.previousKeyExpiresAt) + 1_000,
    });
    expect(keysAfterExpiry).toEqual([keysDuringOverlap?.[0]]);

    // Cross-tenant resource in scope must be rejected (422 invalid_resources).
    await authed(
      adminA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/channel-connections`)
        .send({
          label: 'Recurso Ajeno',
          number: '+5491112340002',
          scope: { kind: 'RESOURCES', resourceIds: [resourceB1] },
        }),
    )
      .expect(422)
      .expect((res) => {
        expect((res.body as { reason?: string }).reason).toBe(
          'invalid_resources',
        );
      });

    // Valid resource-restricted connection on Tenant A.
    const restrictedRes = await authed(
      adminA,
      request(server)
        .post(`/api/v1/tenants/${tenantA}/channel-connections`)
        .send({
          label: 'WhatsApp Juan',
          number: '+5491112340002',
          scope: { kind: 'RESOURCES', resourceIds: [resourceA1] },
          handoffPresetMinutes: 15,
        }),
    ).expect(201);
    const restrictedConn = restrictedRes.body as ChannelConnection;
    expect(restrictedConn.scope).toEqual({
      kind: 'RESOURCES',
      resourceIds: [resourceA1],
    });

    // 3. Cross-tenant number uniqueness while ACTIVE (409 number_in_use).
    await authed(
      adminB,
      request(server)
        .post(`/api/v1/tenants/${tenantB}/channel-connections`)
        .send({
          label: 'Duplicado Beta',
          number: '+5491112340001',
          scope: { kind: 'GENERAL' },
        }),
    )
      .expect(409)
      .expect((res) => {
        expect((res.body as { reason?: string }).reason).toBe('number_in_use');
      });

    // 4. QR pairing outside transaction via sessionLifecycle double.
    lifecycleDouble.seedQrChallenge({
      tenantId: tenantA,
      connectionId: generalConn.id,
      providerInstanceKey: instanceKey,
      qrData: '2@agendoxa-test-qr-token',
      observedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const qrRes = await authed(
      adminA,
      request(server).post(
        `/api/v1/tenants/${tenantA}/channel-connections/${generalConn.id}/qr`,
      ),
    ).expect(200);
    expect((qrRes.body as { qrData: string }).qrData).toBe(
      '2@agendoxa-test-qr-token',
    );

    // 5. Public landing links (WEB-01): before CONNECTED -> empty list!
    const publicBefore = await request(server)
      .get('/api/v1/public/businesses/barberia-alpha/whatsapp-links')
      .expect(200);
    expect((publicBefore.body as PublicWhatsappLinkList).items).toEqual([]);

    // Mark both connections CONNECTED in DB to verify public general vs resource views.
    await dbConn.db
      .update(channelConnections)
      .set({ connectionStatus: 'CONNECTED', lastConnectedAt: new Date() })
      .where(eq(channelConnections.tenantId, tenantA));

    const publicGeneral = await request(server)
      .get('/api/v1/public/businesses/barberia-alpha/whatsapp-links')
      .expect(200);
    expect((publicGeneral.body as PublicWhatsappLinkList).items).toEqual([
      { url: 'https://wa.me/5491112340001', scope: 'GENERAL', resources: [] },
      {
        url: 'https://wa.me/5491112340002',
        scope: 'RESOURCE',
        resources: [{ id: resourceA1, name: 'Juan Barbero' }],
      },
    ]);

    // Resource view for resourceA2 includes ONLY GENERAL (not resourceA1's restricted line).
    const publicForA2 = await request(server)
      .get(
        `/api/v1/public/businesses/barberia-alpha/whatsapp-links?resourceId=${resourceA2}`,
      )
      .expect(200);
    expect((publicForA2.body as PublicWhatsappLinkList).items).toEqual([
      { url: 'https://wa.me/5491112340001', scope: 'GENERAL', resources: [] },
    ]);

    // 6. Pause -> excluded from public links, webhook resolves as `paused`, number still reserved.
    await authed(
      adminA,
      request(server).post(
        `/api/v1/tenants/${tenantA}/channel-connections/${generalConn.id}/pause`,
      ),
    ).expect(200);

    const pausedLookup = await repo.resolveForWebhookByConnectionId(
      generalConn.id,
    );
    expect(pausedLookup.kind).toBe('found');
    if (pausedLookup.kind === 'found') {
      expect(pausedLookup.assignment.status).toBe('paused');
    }

    const publicAfterPause = await request(server)
      .get('/api/v1/public/businesses/barberia-alpha/whatsapp-links')
      .expect(200);
    expect(
      (publicAfterPause.body as PublicWhatsappLinkList).items,
    ).toHaveLength(1);

    // 7. Retire -> webhook resolves as `retired`, number freed for Tenant B!
    await authed(
      adminA,
      request(server).post(
        `/api/v1/tenants/${tenantA}/channel-connections/${generalConn.id}/retire`,
      ),
    ).expect(200);

    const retiredLookup = await repo.resolveForWebhookByConnectionId(
      generalConn.id,
    );
    expect(retiredLookup.kind).toBe('found');
    if (retiredLookup.kind === 'found') {
      expect(retiredLookup.assignment.status).toBe('retired');
    }

    // Tenant B can now claim the retired phone number while Tenant A keeps history.
    await authed(
      adminB,
      request(server)
        .post(`/api/v1/tenants/${tenantB}/channel-connections`)
        .send({
          label: 'Reutilizado Beta',
          number: '+5491112340001',
          scope: { kind: 'GENERAL' },
        }),
    ).expect(201);
  });

  it('implements T-2 external identity: unifies across connections ONLY by verified phone and keeps phone-less @lid isolated', async () => {
    const transactions = app.get<TransactionRunner>(TRANSACTION_RUNNER);
    const repo = app.get<ChannelConnectionRepository>(
      CHANNEL_CONNECTION_REPOSITORY,
    );
    const customerIdentity = app.get<CustomerIdentityPort>(
      CUSTOMER_IDENTITY_PORT,
    );

    const server = app.getHttpServer() as App;
    const c1 = (
      await authed(
        adminA,
        request(server)
          .post(`/api/v1/tenants/${tenantA}/channel-connections`)
          .send({
            label: 'Linea ID 1',
            number: '+5491199990001',
            scope: { kind: 'GENERAL' },
          }),
      ).expect(201)
    ).body as ChannelConnection;
    const c2 = (
      await authed(
        adminA,
        request(server)
          .post(`/api/v1/tenants/${tenantA}/channel-connections`)
          .send({
            label: 'Linea ID 2',
            number: '+5491199990002',
            scope: { kind: 'GENERAL' },
          }),
      ).expect(201)
    ).body as ChannelConnection;

    const result = await transactions.runInTenant(tenantA, async (scope) => {
      const now = new Date();
      // Two phone-less @lid identities on two connections -> MUST remain distinct customers!
      const lid1Cust = await customerIdentity.resolveOrCreateForSender(scope, {
        tenantId: tenantA,
        now,
      });
      const lid1 = await repo.upsertExternalIdentity(scope, {
        tenantId: tenantA,
        connectionId: c1.id,
        provider: 'WAHA',
        externalSenderId: '111111111111111@lid',
        customerId: lid1Cust.customerId,
        now,
      });
      const lid2Cust = await customerIdentity.resolveOrCreateForSender(scope, {
        tenantId: tenantA,
        now,
      });
      const lid2 = await repo.upsertExternalIdentity(scope, {
        tenantId: tenantA,
        connectionId: c2.id,
        provider: 'WAHA',
        externalSenderId: '111111111111111@lid',
        customerId: lid2Cust.customerId,
        now,
      });

      // Two connections receiving the same verified E.164 phone -> unified within tenant!
      const phoneCust1 = await customerIdentity.resolveOrCreateForSender(
        scope,
        {
          tenantId: tenantA,
          verifiedPhoneE164: '+5491155551234',
          now,
        },
      );
      const phoneId1 = await repo.upsertExternalIdentity(scope, {
        tenantId: tenantA,
        connectionId: c1.id,
        provider: 'WAHA',
        externalSenderId: '5491155551234@s.whatsapp.net',
        verifiedPhoneE164: '+5491155551234',
        customerId: phoneCust1.customerId,
        now,
      });
      const phoneCust2 = await customerIdentity.resolveOrCreateForSender(
        scope,
        {
          tenantId: tenantA,
          verifiedPhoneE164: '+5491155551234',
          now,
        },
      );
      const phoneId2 = await repo.upsertExternalIdentity(scope, {
        tenantId: tenantA,
        connectionId: c2.id,
        provider: 'WAHA',
        externalSenderId: '5491155551234@c.us',
        verifiedPhoneE164: '+5491155551234',
        customerId: phoneCust2.customerId,
        now,
      });

      return { lid1, lid2, phoneId1, phoneId2 };
    });

    expect(result.lid1.customerId).not.toBe(result.lid2.customerId);
    expect(result.lid1.verifiedPhoneE164).toBeNull();
    expect(result.phoneId1.customerId).toBe(result.phoneId2.customerId);
    expect(result.phoneId1.verifiedPhoneE164).toBe('+5491155551234');
  });
});
