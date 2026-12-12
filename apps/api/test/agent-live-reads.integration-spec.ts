// AGT-02 I8: the executor wired by `MessagingAgentWorkflowModule`, with real
// messaging authority and the real `tenants`, `catalog` and `bookings` owner
// reads on PostgreSQL. No runtime run, transport or job is triggered.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  availabilityCalendars,
  availabilityRules,
  bookings,
  createDatabase,
  customers,
  resources,
  serviceResources,
  services,
  slotClaims,
  tenants,
} from '@agendoxa/database';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import type {
  CustomerContext,
  CustomerToolExecutor,
  EnabledToolName,
} from '../src/modules/agent/tools/contracts.js';
import {
  CHANNEL_CONNECTION_REPOSITORY,
  type ChannelConnectionRepository,
} from '../src/modules/messaging/application/ports/channel-connection.repository.js';
import {
  MESSAGING_INTAKE_REPOSITORY,
  type MessagingIntakeRepository,
} from '../src/modules/messaging/application/ports/messaging-intake.repository.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';
import { CUSTOMER_TOOL_EXECUTOR } from '../src/workflows/messaging/messaging-agent-workflow.module.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}
const databaseName = `agendoxa_agt_reads_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

const business = randomUUID();
const foreign = randomUUID();
const cut = randomUUID();
const colour = randomUUID();
const unassigned = randomUUID();
const retired = randomUUID();
const foreignService = randomUUID();
const ana = randomUUID();
const bruno = randomUUID();
const foreignResource = randomUUID();
const requester = randomUUID();
const otherCustomer = randomUUID();
const foreignCustomer = randomUUID();
const anaBooking = randomUUID();
const brunoBooking = randomUUID();
const otherBooking = randomUUID();
const cancelledBooking = randomUUID();
// A Monday. Buenos Aires is UTC-3, so 09:00 local is 12:00Z.
const day = '2031-06-09';
const at = (time: string) => new Date(`${day}T${time}:00Z`);

describe('AGT-02 live reads on PostgreSQL (I8)', () => {
  const admin = createDatabase(testUrl);
  const connection = createDatabase(isolatedUrl.toString());
  const { db } = connection;
  let created = false;
  let app: TestingModule | undefined;
  let tools: CustomerToolExecutor;
  let general: CustomerContext;
  let restricted: CustomerContext;

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migration = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/migrate.ts'],
      {
        cwd: databasePackage,
        env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    expect(migration.status, migration.stderr || migration.error?.message).toBe(
      0,
    );
    await seed();
    app = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(connection)
      .compile();
    tools = app.get<CustomerToolExecutor>(CUSTOMER_TOOL_EXECUTOR, {
      strict: false,
    });
    general = await openConversation({ kind: 'GENERAL' }, '+5491100000001');
    restricted = await openConversation(
      { kind: 'RESOURCES', resourceIds: [ana] },
      '+5491100000002',
    );
  }, 60_000);

  afterAll(async () => {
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

  async function seed() {
    await db.insert(tenants).values([
      {
        id: business,
        name: 'Barbería',
        slug: 'barberia',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
        aiEnabled: true,
      },
      {
        id: foreign,
        name: 'Ajeno',
        slug: 'ajeno',
        timezone: 'UTC',
        currency: 'ARS',
        aiEnabled: true,
      },
    ]);
    await db.insert(customers).values([
      { id: requester, tenantId: business, fullName: 'Solicitante' },
      { id: otherCustomer, tenantId: business, fullName: 'Otra persona' },
      { id: foreignCustomer, tenantId: foreign, fullName: 'Ajeno' },
    ]);
    const service = (id: string, tenantId: string, name: string) => ({
      id,
      tenantId,
      name,
      duration: 30,
      price: '7500.00',
    });
    await db
      .insert(services)
      .values([
        service(cut, business, 'Corte'),
        service(colour, business, 'Color'),
        service(unassigned, business, 'Sin recurso'),
        { ...service(retired, business, 'Retirado'), isActive: false },
        service(foreignService, foreign, 'Ajeno'),
      ]);
    await db.insert(resources).values([
      { id: ana, tenantId: business, name: 'Ana', kind: 'PROFESSIONAL' },
      { id: bruno, tenantId: business, name: 'Bruno', kind: 'PROFESSIONAL' },
      {
        id: foreignResource,
        tenantId: foreign,
        name: 'Ajeno',
        kind: 'PROFESSIONAL',
      },
    ]);
    await db.insert(serviceResources).values([
      { tenantId: business, serviceId: cut, resourceId: ana },
      { tenantId: business, serviceId: cut, resourceId: bruno },
      { tenantId: business, serviceId: colour, resourceId: bruno },
      { tenantId: business, serviceId: retired, resourceId: ana },
      {
        tenantId: foreign,
        serviceId: foreignService,
        resourceId: foreignResource,
      },
    ]);
    const calendarId = randomUUID();
    await db
      .insert(availabilityCalendars)
      .values({ id: calendarId, tenantId: business, scope: 'TENANT' });
    await db.insert(availabilityRules).values({
      tenantId: business,
      calendarId,
      weekday: 1,
      startTime: '09:00',
      endTime: '10:00',
    });
    const rows = [
      [anaBooking, requester, ana, 'CONFIRMED', '15:00', '15:30'],
      [brunoBooking, requester, bruno, 'CONFIRMED', '16:00', '16:30'],
      [otherBooking, otherCustomer, ana, 'CONFIRMED', '17:00', '17:30'],
      [cancelledBooking, requester, ana, 'CANCELLED', '18:00', '18:30'],
    ] as const;
    await db.insert(bookings).values(
      rows.map(([id, customerId, resourceId, status]) => ({
        id,
        tenantId: business,
        customerId,
        serviceId: resourceId === ana ? cut : colour,
        status,
        origin: 'WHATSAPP' as const,
        agreedPrice: '7500.00',
        noticeSnapshot: 600,
        collectionModeSnapshot: 'ALL_PROFESSIONAL' as const,
      })),
    );
    await db.insert(slotClaims).values(
      rows.map(([bookingId, , resourceId, status, start, end]) => ({
        tenantId: business,
        bookingId,
        resourceId,
        kind: 'BOOKING' as const,
        startAt: at(start),
        endAt: at(end),
        ...(status === 'CANCELLED'
          ? { status: 'CLOSED' as const, closedAt: new Date() }
          : {}),
      })),
    );
  }

  async function openConversation(
    scope: { kind: 'GENERAL' } | { kind: 'RESOURCES'; resourceIds: string[] },
    phoneNumber: string,
  ): Promise<CustomerContext> {
    const transactions = app!.get<TransactionRunner>(TRANSACTION_RUNNER, {
      strict: false,
    });
    const connections = app!.get<ChannelConnectionRepository>(
      CHANNEL_CONNECTION_REPOSITORY,
      { strict: false },
    );
    const intake = app!.get<MessagingIntakeRepository>(
      MESSAGING_INTAKE_REPOSITORY,
      { strict: false },
    );
    const connectionId = randomUUID();
    const sender = `${phoneNumber.slice(1)}@lid`;
    const now = new Date();
    const conversation = await transactions.runInTenant(
      business,
      async (transaction) => {
        await connections.create(transaction, {
          id: connectionId,
          tenantId: business,
          label: phoneNumber,
          provider: 'WAHA',
          providerInstanceKey: `inst-${connectionId}`,
          phoneNumber,
          scope,
          isPublic: true,
          aiEnabled: true,
          handoffPresetMinutes: 30,
          webhookCredentialRef: `ref-${connectionId}`,
          activeSecretEncrypted: 'unused-by-reads',
          now,
        });
        const identity = await connections.upsertExternalIdentity(transaction, {
          tenantId: business,
          connectionId,
          provider: 'WAHA',
          externalSenderId: sender,
          now,
        });
        return intake.findOrCreateConversationForUpdate(transaction, {
          tenantId: business,
          connectionId,
          externalIdentityId: identity.id,
          externalSenderId: sender,
          customerId: requester,
          now,
        });
      },
    );
    return {
      tenantId: business,
      connectionId,
      conversationId: conversation.id,
      requesterId: requester,
      sourceMessageIds: [],
      controlRevision: `rev-${conversation.controlRevision}`,
    };
  }

  const run = <K extends EnabledToolName>(
    name: K,
    customer: CustomerContext,
    input: unknown = {},
  ) => tools.execute(name, input, { customer, requestId: randomUUID() });

  async function value<K extends EnabledToolName>(
    name: K,
    customer: CustomerContext,
    input?: unknown,
  ) {
    const result = await run(name, customer, input);
    if (result.kind !== 'ok') throw new Error(JSON.stringify(result.error));
    return result.value;
  }

  const slots = (serviceId: string, resourceId?: string) => ({
    serviceId,
    resource: resourceId ? { mode: 'SPECIFIC', resourceId } : { mode: 'ANY' },
    from: day,
    to: day,
  });

  it('projects only the public profile, zone and tenant weekly hours', async () => {
    expect(await value('getBusinessInformation', restricted)).toEqual({
      name: 'Barbería',
      timezone: 'America/Argentina/Buenos_Aires',
      informationalHours: ['MONDAY 09:00-10:00'],
    });
  });

  it('lists active tenant services and narrows them to a restricted scope', async () => {
    const all = await value('listServices', general);
    expect(all.items.map((item) => item.id)).toEqual([colour, cut, unassigned]);
    expect(await value('listServices', restricted)).toEqual({
      items: [
        { id: cut, name: 'Corte', durationMinutes: 30, price: '7500.00' },
      ],
    });
  });

  it('keeps ANY inside the connection scope and uses the tenant zone', async () => {
    const input = slots(cut);
    const wide = await value('findFreeSlots', general, input);
    expect(
      new Set(
        wide.items.map(({ selection }) =>
          selection.resource.mode === 'SPECIFIC'
            ? selection.resource.resourceId
            : 'ANY',
        ),
      ),
    ).toEqual(new Set([ana, bruno]));

    const narrow = await value('findFreeSlots', restricted, input);
    expect(narrow.items.length).toBeGreaterThan(0);
    expect(narrow.items[0]).toEqual({
      selection: {
        serviceId: cut,
        resource: { mode: 'SPECIFIC', resourceId: ana },
        startAt: at('12:00').toISOString(),
      },
      endAt: at('12:30').toISOString(),
      price: '7500.00',
    });
    for (const { selection } of narrow.items) {
      expect(selection.resource).toEqual({ mode: 'SPECIFIC', resourceId: ana });
    }
    expect(await value('findFreeSlots', restricted, slots(colour))).toEqual({
      items: [],
    });
  });

  it('refuses out-of-scope, foreign and inactive selections', async () => {
    for (const [customer, input] of [
      [restricted, slots(cut, bruno)],
      [general, slots(cut, foreignResource)],
      [general, slots(foreignService)],
    ] as const) {
      expect(await run('findFreeSlots', customer, input)).toMatchObject({
        kind: 'refused',
        error: { code: 'not_found' },
      });
    }
    expect(await run('findFreeSlots', general, slots(retired))).toMatchObject({
      kind: 'refused',
      error: { code: 'rule_violation', reason: 'inactive_service' },
    });
  });

  it('returns only the requester own manageable bookings within scope', async () => {
    const wide = await value('listOwnBookings', general);
    expect(wide.items.map((item) => item.id).sort()).toEqual(
      [anaBooking, brunoBooking].sort(),
    );
    expect(await value('listOwnBookings', restricted)).toEqual({
      items: [
        {
          id: anaBooking,
          serviceName: 'Corte',
          resourceName: 'Ana',
          startAt: at('15:00').toISOString(),
          endAt: at('15:30').toISOString(),
          status: 'CONFIRMED',
        },
      ],
    });
  });

  it('denies a spoofed requester or tenant and requires a trusted batch for mutations', async () => {
    for (const customer of [
      { ...general, requesterId: otherCustomer },
      { ...general, tenantId: foreign, requesterId: foreignCustomer },
    ]) {
      expect(await run('listOwnBookings', customer)).toMatchObject({
        kind: 'refused',
        error: { code: 'unauthorized' },
      });
    }
    const outcome = await tools.execute(
      'createHold',
      {
        slot: {
          serviceId: cut,
          resource: { mode: 'ANY' },
          startAt: at('12:00').toISOString(),
        },
      },
      { customer: general, requestId: randomUUID(), operationId: randomUUID() },
    );
    expect(outcome).toMatchObject({
      kind: 'refused',
      error: { code: 'validation', reason: 'invalid_arguments' },
    });
    expect(
      await db.select().from(bookings).where(eq(bookings.tenantId, business)),
    ).toHaveLength(4);
  });
});
