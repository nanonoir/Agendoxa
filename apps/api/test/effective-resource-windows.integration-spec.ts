import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  availabilityCalendars,
  availabilityExceptions,
  availabilityRules,
  createDatabase,
  resources,
  roles,
  tenantMemberships,
  tenants,
  users,
  type DatabaseConnection,
} from '@agendoxa/database';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE_CONNECTION } from '../src/database/database.module.js';
import {
  EFFECTIVE_RESOURCE_WINDOWS_READER,
  LOCAL_DATE_RESOURCE_WINDOWS_READER,
  type EffectiveResourceWindowsReader,
  type LocalDateResourceWindowsReader,
} from '../src/modules/catalog/contracts/effective-resource-windows-reader.js';
import { CatalogModule } from '../src/modules/catalog/index.js';
import { tenantTransactionOf } from '../src/platform/transactions/drizzle-transaction-runner.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../src/platform/transactions/transaction-runner.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}
const databaseName = `agendoxa_windows_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);
const tenantA = randomUUID();
const tenantB = randomUUID();
const resourceA = randomUUID();
const resourceB = randomUUID();
const customResource = randomUUID();
const calendarA = randomUUID();
const calendarB = randomUUID();
const archivedCalendar = randomUUID();
const ruleA = randomUUID();
const monday = (time: string) => new Date(`2026-04-06T${time}Z`);
const window = (from: string, to: string) => ({
  startAt: monday(from),
  endAt: monday(to),
});
const period = { from: monday('10:00:00'), to: monday('20:00:00') };
const selectionA = { ...period, tenantId: tenantA, resourceId: resourceA };

describe('Effective resource windows on PostgreSQL', () => {
  const admin = createDatabase(testUrl);
  let created = false;
  let module: TestingModule | undefined;
  let connection: DatabaseConnection | undefined;
  let runner: TransactionRunner;
  let reader: EffectiveResourceWindowsReader;
  let preview: LocalDateResourceWindowsReader;

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migration = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/migrate.ts'],
      {
        cwd: databasePackage,
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
        timeout: 30_000,
      },
    );
    expect(migration.status, migration.stderr || migration.error?.message).toBe(
      0,
    );
    connection = createDatabase(isolatedUrl.toString());
    const { db } = connection;
    await db.insert(tenants).values([
      {
        id: tenantA,
        name: 'Buenos Aires',
        slug: 'buenos-aires',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      },
      {
        id: tenantB,
        name: 'Santiago',
        slug: 'santiago',
        timezone: 'America/Santiago',
        currency: 'CLP',
      },
    ]);
    await db.insert(resources).values([
      {
        id: resourceA,
        tenantId: tenantA,
        name: 'Inherited A',
        kind: 'PHYSICAL',
      },
      {
        id: customResource,
        tenantId: tenantA,
        name: 'Closed A',
        kind: 'PHYSICAL',
      },
      {
        id: resourceB,
        tenantId: tenantB,
        name: 'Inherited B',
        kind: 'PHYSICAL',
      },
    ]);
    await db.insert(availabilityCalendars).values([
      { id: calendarA, tenantId: tenantA, scope: 'TENANT' },
      { id: calendarB, tenantId: tenantB, scope: 'TENANT' },
      {
        id: archivedCalendar,
        tenantId: tenantA,
        scope: 'RESOURCE',
        resourceId: customResource,
        archivedAt: monday('10:00:00'),
      },
      { tenantId: tenantA, scope: 'RESOURCE', resourceId: customResource },
    ]);
    await db.insert(availabilityRules).values([
      {
        id: ruleA,
        tenantId: tenantA,
        calendarId: calendarA,
        weekday: 1,
        startTime: '09:00',
        endTime: '12:00',
      },
      {
        tenantId: tenantB,
        calendarId: calendarB,
        weekday: 1,
        startTime: '09:00',
        endTime: '12:00',
      },
      {
        tenantId: tenantB,
        calendarId: calendarB,
        weekday: 6,
        startTime: '23:15',
        endTime: '23:45',
      },
      {
        tenantId: tenantA,
        calendarId: archivedCalendar,
        weekday: 1,
        startTime: '14:00',
        endTime: '24:00',
      },
    ]);
    const userId = randomUUID();
    const roleId = randomUUID();
    const memberId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: 'owner@example.test',
      fullName: 'Test owner',
    });
    await db
      .insert(roles)
      .values({ id: roleId, tenantId: tenantA, name: 'Staff' });
    await db
      .insert(tenantMemberships)
      .values({ id: memberId, tenantId: tenantA, userId, roleId });
    await db.insert(availabilityExceptions).values([
      {
        tenantId: tenantA,
        calendarId: calendarA,
        kind: 'OPENING',
        ...window('17:00:00', '19:00:00'),
        createdByMembershipId: memberId,
        removedAt: monday('10:00:00'),
        removedByMembershipId: memberId,
      },
      {
        tenantId: tenantA,
        calendarId: calendarA,
        kind: 'BLOCK',
        ...window('19:00:00', '19:15:00'),
        createdByMembershipId: memberId,
      },
    ]);

    module = await Test.createTestingModule({ imports: [CatalogModule] })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(connection)
      .compile();
    runner = module.get<TransactionRunner>(TRANSACTION_RUNNER);
    reader = module.get<EffectiveResourceWindowsReader>(
      EFFECTIVE_RESOURCE_WINDOWS_READER,
    );
    preview = module.get<LocalDateResourceWindowsReader>(
      LOCAL_DATE_RESOURCE_WINDOWS_READER,
    );
  }, 40_000);

  afterAll(async () => {
    await module?.close();
    if (connection) await connection.pool.end();
    if (created)
      await admin.pool.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await admin.pool.end();
  });

  it('reads uncommitted timezone and calendar changes on the same scope and hides them after rollback', async () => {
    const rolledBack = new Error('roll back schedule edit');
    await expect(
      runner.runInTenant(tenantA, async (scope) => {
        const tx = tenantTransactionOf(scope, tenantA);
        await tx
          .update(tenants)
          .set({ timezone: 'America/Santiago' })
          .where(eq(tenants.id, tenantA));
        await tx
          .update(availabilityRules)
          .set({ startTime: '07:00:30' })
          .where(eq(availabilityRules.id, ruleA));
        expect(await reader.read(scope, selectionA)).toEqual({
          kind: 'found',
          windows: [window('11:00:30', '16:00:00')],
        });
        throw rolledBack;
      }),
    ).rejects.toBe(rolledBack);

    expect(
      await runner.runInTenant(tenantA, (scope) =>
        reader.read(scope, selectionA),
      ),
    ).toEqual({
      kind: 'found',
      windows: [window('12:00:00', '15:00:00')],
    });
  });

  it('scopes resource selection and timezone lookup to the protected tenant', async () => {
    const selectionB = { ...period, tenantId: tenantB, resourceId: resourceB };
    await runner.runInTenant(tenantA, async (scope) => {
      expect(
        await reader.read(scope, { ...selectionA, resourceId: resourceB }),
      ).toEqual({ kind: 'not_found' });
      await expect(reader.read(scope, selectionB)).rejects.toThrow(
        'scope does not protect',
      );
    });
    expect(
      await runner.runInTenant(tenantB, (scope) =>
        reader.read(scope, selectionB),
      ),
    ).toEqual({
      kind: 'found',
      windows: [window('13:00:00', '16:00:00')],
    });
  });

  it('treats an active empty custom calendar as closed and ignores its archived predecessor', async () => {
    expect(
      await runner.runInTenant(tenantA, (scope) =>
        reader.read(scope, { ...selectionA, resourceId: customResource }),
      ),
    ).toEqual({ kind: 'found', windows: [] });
  });

  it('reads the first occurrence of a repeated wall time through local-date preview', async () => {
    expect(
      await runner.runInTenant(tenantB, (scope) =>
        preview.readLocalDates(scope, {
          tenantId: tenantB,
          resourceId: resourceB,
          from: '2026-04-04',
          to: '2026-04-04',
        }),
      ),
    ).toEqual({
      kind: 'found',
      windows: [
        {
          startAt: new Date('2026-04-05T02:15:00Z'),
          endAt: new Date('2026-04-05T02:45:00Z'),
        },
      ],
    });
  });
});
