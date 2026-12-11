// Real PostgreSQL 18 evidence for the tenant AI budget (AGT-04 F6). Prices are
// fictitious and no provider is called.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createDatabase,
  type DatabaseConnection,
  tenants,
} from '@agendoxa/database';
import { Logger } from '@nestjs/common';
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
import { AgentBudgetService } from '../src/modules/agent/budget/agent-budget.service.js';
import type {
  AttemptReport,
  AttemptRequest,
  BudgetAttempt,
} from '../src/modules/agent/budget/contracts.js';
import { DrizzleAgentBudgetRepository } from '../src/modules/agent/budget/drizzle-agent-budget.repository.js';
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

const databaseName = `agendoxa_budget_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;

/** Fictitious price: 1,000 input tokens cost one USD. */
const request = (
  dollars: number,
  overrides: Partial<AttemptRequest> = {},
): AttemptRequest => ({
  attemptId: randomUUID(),
  price: {
    version: 'fake-v1',
    inputMicroUsdPerMillion: 1_000_000_000,
    outputMicroUsdPerMillion: 0,
  },
  maxInputTokens: dollars * 1_000,
  maxOutputTokens: 0,
  isRetry: false,
  ...overrides,
});
const usage = (dollars: number) => ({
  inputTokens: dollars * 1_000,
  outputTokens: 0,
});
const report: AttemptReport = { outcome: 'succeeded', latencyMs: 20 };
const USD = 1_000_000;

describe('tenant AI budget (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  let database: DatabaseConnection;
  let budget: AgentBudgetService;
  let clock: Date;
  let created = false;

  /** A new instance over the same database, as after a restart. */
  const service = (repository = new DrizzleAgentBudgetRepository()) =>
    new AgentBudgetService(
      new DrizzleTransactionRunner(database.pool, new DrizzleTenantGuard()),
      repository,
      () => clock,
    );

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
  }, 30_000);

  beforeEach(() => {
    clock = new Date('2026-03-15T12:00:00Z');
    budget = service();
  });

  afterAll(async () => {
    await database?.close();
    if (created)
      await adminPool.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    await adminPool.end();
  });

  async function tenant(): Promise<string> {
    const id = randomUUID();
    await database.db.insert(tenants).values({
      id,
      name: 'Negocio ficticio',
      slug: `budget-${id}`,
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      aiEnabled: true,
    });
    return id;
  }

  it('never over-reserves under concurrency and alerts once', async () => {
    const id = await tenant();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => service().reserve(id, request(1))),
    );
    const reserved = results.filter((r) => r.kind === 'reserved');
    expect(reserved).toHaveLength(15);
    expect(reserved.filter((r) => r.alert)).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'rejected')).toHaveLength(5);
    expect(await budget.monthlyMetrics(id)).toMatchObject({
      reservedMicroUsd: 15 * USD,
      settledMicroUsd: 0,
      attempts: 15,
      rejectedAttempts: 5,
      alertedAt: clock,
    });
  });

  it('alerts at exactly 80% and does not repeat after freeing budget', async () => {
    const id = await tenant();
    const first = request(11);
    expect(await budget.reserve(id, first)).toMatchObject({ alert: false });
    const second = request(1);
    expect(await budget.reserve(id, second)).toMatchObject({ alert: true });
    await budget.settle(id, first.attemptId, usage(0), report);
    expect(await budget.reserve(id, request(11))).toMatchObject({
      kind: 'reserved',
      alert: false,
    });
  });

  it('does not call without a reservation', async () => {
    const id = await tenant();
    let calls = 0;
    const call = () => {
      calls += 1;
      return Promise.resolve({ value: 'ok', usage: usage(1) });
    };
    expect(await budget.runAttempt(id, request(16), call)).toEqual({
      kind: 'not_called',
      reason: 'budget_exhausted',
    });
    const attempt = request(2);
    expect(await budget.runAttempt(id, attempt, call)).toMatchObject({
      kind: 'completed',
      value: 'ok',
    });
    expect(await service().runAttempt(id, attempt, call)).toEqual({
      kind: 'not_called',
      reason: 'duplicate_attempt',
    });
    expect(calls).toBe(1);
  });

  it('rejects even a zero-cost call at exactly USD 15', async () => {
    const id = await tenant();
    const call = vi.fn(() => Promise.resolve({ value: 'ok', usage: usage(0) }));
    expect(await budget.runAttempt(id, request(0), call)).toMatchObject({
      kind: 'completed',
    });
    expect(await budget.reserve(id, request(15))).toMatchObject({
      kind: 'reserved',
    });
    expect(await budget.runAttempt(id, request(0), call)).toEqual({
      kind: 'not_called',
      reason: 'budget_exhausted',
    });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('exposes the committed crossing after the model throws', async () => {
    const id = await tenant();
    await budget.reserve(id, request(11));
    expect(await budget.monthlyAlert(id)).toBeNull();
    const attempt = request(1);
    await expect(
      budget.runAttempt(id, attempt, () =>
        Promise.reject(new Error('model unavailable')),
      ),
    ).rejects.toThrow('model unavailable');
    const alert = { tenantId: id, month: '2026-03-01', alertedAt: clock };
    expect(await service().monthlyAlert(id)).toEqual(alert);
    clock = new Date('2026-04-01T00:00:00Z');
    await budget.settle(id, attempt.attemptId, usage(0), report);
    expect(await service().monthlyAlert(id)).toBeNull();
    expect(await service().monthlyAlert(id, '2026-03-01')).toEqual(alert);
  });

  it('exposes the committed crossing after settlement rolls back', async () => {
    class FailingSettlementRepository extends DrizzleAgentBudgetRepository {
      override async saveAttempt(
        scope: TransactionScope,
        attempt: BudgetAttempt,
      ) {
        if (attempt.state === 'settled')
          throw new Error('settlement unavailable');
        await super.saveAttempt(scope, attempt);
      }
    }

    const id = await tenant();
    await budget.reserve(id, request(11));
    expect(await budget.monthlyAlert(id)).toBeNull();
    await expect(
      service(new FailingSettlementRepository()).runAttempt(
        id,
        request(1),
        () => Promise.resolve({ value: 'ok', usage: usage(0) }),
      ),
    ).rejects.toThrow('settlement unavailable');
    expect(await service().monthlyMetrics(id)).toMatchObject({
      reservedMicroUsd: 12 * USD,
      settledAttempts: 0,
    });
    expect(await service().monthlyAlert(id)).toEqual({
      tenantId: id,
      month: '2026-03-01',
      alertedAt: clock,
    });
  });

  it('passes ceilings to the callback and warns without clamping reported usage', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    try {
      const id = await tenant();
      const reported = { inputTokens: 16_000, outputTokens: 10_000_001 };
      const call = vi.fn(() =>
        Promise.resolve({ value: 'ok', usage: reported }),
      );
      expect(
        await budget.runAttempt(id, request(10, { maxOutputTokens: 5 }), call),
      ).toEqual({ kind: 'completed', value: 'ok', alert: true });
      expect(call).toHaveBeenCalledWith({
        maxInputTokens: 10_000,
        maxOutputTokens: 5,
      });
      expect(warn).toHaveBeenCalledWith({
        event: 'agent_budget_usage_exceeded_limits',
        tenantId: id,
        month: '2026-03-01',
        priceVersion: 'fake-v1',
        maxInputTokens: 10_000,
        maxOutputTokens: 5,
        ...reported,
        reservedMicroUsd: 10 * USD,
        costMicroUsd: 16 * USD,
      });
      expect(await service().monthlyMetrics(id)).toMatchObject({
        reservedMicroUsd: 0,
        settledMicroUsd: 16 * USD,
        ...reported,
      });
      expect(await service().monthlyAlert(id)).toEqual({
        tenantId: id,
        month: '2026-03-01',
        alertedAt: clock,
      });
      expect(await budget.runAttempt(id, request(0), call)).toEqual({
        kind: 'not_called',
        reason: 'budget_exhausted',
      });
      expect(call).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('settles each attempt once, also under concurrent retries', async () => {
    const id = await tenant();
    const attempt = request(5, { isRetry: true });
    await budget.reserve(id, attempt);
    expect(await budget.reserve(id, attempt)).toEqual({
      kind: 'duplicate',
      state: 'reserved',
    });
    expect(await budget.reserve(id, { ...attempt, isRetry: false })).toEqual({
      kind: 'conflict',
    });

    const settled = await Promise.all(
      Array.from({ length: 5 }, () =>
        service().settle(id, attempt.attemptId, usage(2), report),
      ),
    );
    expect(
      settled.filter((r) => r.kind === 'settled' && !r.replayed),
    ).toHaveLength(1);
    expect(
      await budget.settle(id, attempt.attemptId, usage(3), report),
    ).toEqual({ kind: 'conflict' });
    expect(await budget.monthlyMetrics(id)).toMatchObject({
      reservedMicroUsd: 0,
      settledMicroUsd: 2 * USD,
      attempts: 1,
      retries: 1,
      settledAttempts: 1,
      succeeded: 1,
      inputTokens: 2_000,
      latencyMsTotal: 20,
    });
  });

  it('retains the reservation while usage is unknown', async () => {
    const id = await tenant();
    const failed = request(10);
    await expect(
      budget.runAttempt(id, failed, () =>
        Promise.reject(new Error('connection lost')),
      ),
    ).rejects.toThrow('connection lost');
    await budget.runAttempt(id, request(5), () =>
      Promise.resolve({ value: null, usage: null }),
    );
    expect(await service().reserve(id, request(1))).toMatchObject({
      kind: 'rejected',
    });
    expect(await budget.monthlyMetrics(id)).toMatchObject({
      reservedMicroUsd: 15 * USD,
      unknownAttempts: 2,
      failures: 1,
      succeeded: 1,
    });

    // Later reconciliation releases only what was not used.
    await budget.settle(id, failed.attemptId, usage(1), report);
    expect(await budget.retainUnknown(id, failed.attemptId, report)).toEqual({
      kind: 'already_settled',
    });
    expect(await budget.monthlyMetrics(id)).toMatchObject({
      reservedMicroUsd: 5 * USD,
      settledMicroUsd: USD,
      unknownAttempts: 1,
      failures: 1,
      succeeded: 1,
    });
  });

  it('starts a UTC month clean and settles into the reserving month', async () => {
    const id = await tenant();
    clock = new Date('2026-03-31T23:59:59.999Z');
    const march = request(15);
    await budget.reserve(id, march);
    expect(await budget.reserve(id, request(1))).toMatchObject({
      kind: 'rejected',
    });

    clock = new Date('2026-04-01T00:00:00Z');
    expect(await budget.reserve(id, request(12))).toMatchObject({
      kind: 'reserved',
      alert: true,
    });
    await budget.settle(id, march.attemptId, usage(4), report);
    expect(await budget.monthlyMetrics(id, '2026-03-01')).toMatchObject({
      reservedMicroUsd: 0,
      settledMicroUsd: 4 * USD,
    });
    expect(await budget.monthlyMetrics(id)).toMatchObject({
      month: '2026-04-01',
      reservedMicroUsd: 12 * USD,
      settledMicroUsd: 0,
    });
  });

  it('isolates tenants, including a shared attempt ID', async () => {
    const first = await tenant();
    const second = await tenant();
    const attempt = request(15);
    await budget.reserve(first, attempt);

    expect(
      await budget.settle(second, attempt.attemptId, usage(1), report),
    ).toEqual({ kind: 'not_found' });
    expect(
      await budget.retainUnknown(second, attempt.attemptId, report),
    ).toEqual({ kind: 'not_found' });
    expect(await budget.reserve(second, attempt)).toMatchObject({
      kind: 'reserved',
    });
    await budget.settle(second, attempt.attemptId, usage(3), report);
    expect(await budget.monthlyMetrics(first)).toMatchObject({
      reservedMicroUsd: 15 * USD,
      settledMicroUsd: 0,
    });
    expect(await budget.monthlyMetrics(second)).toMatchObject({
      reservedMicroUsd: 0,
      settledMicroUsd: 3 * USD,
    });
  });
});
