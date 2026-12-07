import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  createScheduledAction,
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  SAFE_DB_RETRY_POLICY,
} from '../../src/platform/jobs/index.js';
import { DeterministicSchedulerDouble } from './scheduler.double.js';
import { RecordingTransactionRunner } from './transaction-runner.double.js';

describe('DeterministicSchedulerDouble', () => {
  const initialNow = '2026-12-07T18:00:00.000Z';

  it('commits staged enqueues and discards them on transaction rollback', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });

    const rolledBack = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'booking.hold-expiry.v1',
      targetId: 'booking-1',
      generation: 'hold-1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });

    await expect(
      runner.runInTenant('tenant-a', async (scope) => {
        await scheduler.enqueue(scope, rolledBack);
        throw new Error('business write failed');
      }),
    ).rejects.toThrow('business write failed');

    expect(scheduler.listJobs()).toEqual([]);

    const committed = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'booking.hold-expiry.v1',
      targetId: 'booking-2',
      generation: 'hold-1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });

    const result = await runner.runInTenant('tenant-a', (scope) =>
      scheduler.enqueue(scope, committed),
    );

    expect(result).toEqual({
      kind: 'scheduled',
      jobId: expect.any(String),
    });
    expect(scheduler.listJobs('booking.hold-expiry.v1')).toHaveLength(1);
    expect(
      runner.events.map((event) =>
        event.type === 'use' ? event.label : event.type,
      ),
    ).toEqual([
      'lockTenant',
      'scheduler.enqueue',
      'rollback',
      'lockTenant',
      'scheduler.enqueue',
      'commit',
    ]);
  });

  it('rejects scopes used outside an open transaction', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });
    const closedScope = await runner.runInTenant('tenant-a', (scope) =>
      Promise.resolve(scope),
    );

    const action = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'booking.hold-expiry.v1',
      targetId: 'booking-1',
      generation: 'hold-1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });

    await expect(scheduler.enqueue(closedScope, action)).rejects.toThrow(
      /outside an open transaction/,
    );
  });

  it('deduplicates identical live actions without suppressing newer generations (exclusive policy)', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });

    const gen1 = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'conversation.group.v1',
      targetId: 'conv-1',
      generation: 'msg-1',
      dueAt: '2026-12-07T18:00:05.000Z',
    });
    const gen2 = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'conversation.group.v1',
      targetId: 'conv-1',
      generation: 'msg-2',
      dueAt: '2026-12-07T18:00:08.000Z',
    });

    const first = await runner.runInTenant('tenant-a', (scope) =>
      scheduler.enqueue(scope, gen1),
    );
    const duplicate = await runner.runInTenant('tenant-a', (scope) =>
      scheduler.enqueue(scope, gen1),
    );
    const newer = await runner.runInTenant('tenant-a', (scope) =>
      scheduler.enqueue(scope, gen2),
    );

    expect(first.kind).toBe('scheduled');
    expect(duplicate).toEqual({ kind: 'already_scheduled' });
    expect(newer.kind).toBe('scheduled');

    const latestGenerationByConversation = new Map([['conv-1', 'msg-2']]);
    const processedGenerations: string[] = [];

    scheduler.advanceTo('2026-12-07T18:00:10.000Z');
    await scheduler.runDue({
      'conversation.group.v1': (action) => {
        if (
          latestGenerationByConversation.get(action.targetId) !==
          action.generation
        ) {
          return Promise.resolve();
        }
        processedGenerations.push(action.generation);
        return Promise.resolve();
      },
    });

    expect(processedGenerations).toEqual(['msg-2']);
  });

  it('supports delayed HOLD expiry (15 s margin), post-commit redelivery and concurrent cancel races', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });

    const holdExpiry = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'booking.hold-expiry.v1',
      targetId: 'booking-99',
      generation: 'hold-v1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });

    const scheduled = await runner.runInTenant('tenant-a', (scope) =>
      scheduler.enqueue(scope, holdExpiry),
    );
    expect(scheduled.kind).toBe('scheduled');
    if (scheduled.kind !== 'scheduled') return;

    // Before dueAt (10 min + 15 s admission margin), nothing executes.
    scheduler.advanceTo('2026-12-07T18:10:14.000Z');
    const handlerCalls = vi.fn(() => Promise.resolve());
    expect(
      await scheduler.runDue({ 'booking.hold-expiry.v1': handlerCalls }),
    ).toBe(0);

    // Authoritative booking state transitions once on due execution and stays
    // idempotent across simulated post-commit / pre-ack redelivery.
    let bookingState: 'HOLD' | 'EXPIRED' = 'HOLD';
    let releaseCount = 0;
    const expireHold = () => {
      if (bookingState !== 'HOLD') return Promise.resolve();
      bookingState = 'EXPIRED';
      releaseCount += 1;
      return Promise.resolve();
    };

    scheduler.advanceTo('2026-12-07T18:10:15.000Z');
    await scheduler.runDue({ 'booking.hold-expiry.v1': expireHold });
    await scheduler.redeliver(scheduled.jobId, {
      'booking.hold-expiry.v1': expireHold,
    });

    expect(bookingState).toBe('EXPIRED');
    expect(releaseCount).toBe(1);

    // Concurrent cancel racing an already-active job: confirmation wins and
    // active expiry rechecks authoritative state as a no-op.
    const racingHold = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'booking.hold-expiry.v1',
      targetId: 'booking-100',
      generation: 'hold-v1',
      dueAt: '2026-12-07T18:20:15.000Z',
    });
    const racingScheduled = await runner.runInTenant('tenant-a', (scope) =>
      scheduler.enqueue(scope, racingHold),
    );
    if (racingScheduled.kind !== 'scheduled') return;

    let racingStatus: 'HOLD' | 'CONFIRMED' | 'EXPIRED' = 'HOLD';
    scheduler.advanceTo('2026-12-07T18:20:15.000Z');
    await scheduler.runWithConcurrentCancel(
      racingScheduled.jobId,
      {
        'booking.hold-expiry.v1': () => {
          if (racingStatus === 'HOLD') racingStatus = 'EXPIRED';
          return Promise.resolve();
        },
      },
      async () => {
        await runner.runInTenant('tenant-a', async (scope) => {
          racingStatus = 'CONFIRMED';
          await scheduler.cancel(scope, {
            tenantId: 'tenant-a',
            kind: 'booking.hold-expiry.v1',
            jobId: racingScheduled.jobId,
          });
        });
      },
    );

    expect(racingStatus).toBe('CONFIRMED');
  });

  it('rolls back transactional cancellation when the caller transaction aborts', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });

    const action = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'booking.hold-expiry.v1',
      targetId: 'booking-7',
      generation: 'hold-1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });
    const scheduled = await runner.runInTenant('tenant-a', (scope) =>
      scheduler.enqueue(scope, action),
    );
    if (scheduled.kind !== 'scheduled') return;

    await expect(
      runner.runInTenant('tenant-a', async (scope) => {
        await scheduler.cancel(scope, {
          tenantId: 'tenant-a',
          kind: 'booking.hold-expiry.v1',
          jobId: scheduled.jobId,
        });
        throw new Error('confirm failed');
      }),
    ).rejects.toThrow('confirm failed');

    expect(scheduler.listJobs('booking.hold-expiry.v1')[0]?.state).toBe(
      'created',
    );
  });

  it('keeps unhandled jobs runnable when runDue is called without a matching handler and enforces tenant scoping on same-tx cancel', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });

    const action = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'booking.hold-expiry.v1',
      targetId: 'booking-guard',
      generation: 'hold-1',
      dueAt: initialNow,
    });
    const scheduled = await runner.runInTenant('tenant-a', (scope) =>
      scheduler.enqueue(scope, action),
    );
    if (scheduled.kind !== 'scheduled') return;

    // Wrong-tenant cancel inside a new transaction must not bypass exclusive dedupe.
    const dupResult = await runner.runInTenant('tenant-b', async (scope) => {
      await scheduler.cancel(scope, {
        tenantId: 'tenant-b',
        kind: 'booking.hold-expiry.v1',
        jobId: scheduled.jobId,
      });
      return scheduler.enqueue(scope, action);
    });
    expect(dupResult).toEqual({ kind: 'already_scheduled' });

    // Missing handler throws without leaving the job stuck in `active` or incremented attempts.
    await expect(scheduler.runDue({})).rejects.toThrow(/No handler registered/);
    const [job] = scheduler.listJobs('booking.hold-expiry.v1');
    expect(job?.state).toBe('created');
    expect(job?.attempts).toBe(0);
  });

  it('applies bounded retries, disables blind retries for external sends, and exposes terminal failures', async () => {
    const scheduler = new DeterministicSchedulerDouble({
      initialNow,
      policies: {
        'booking.hold-expiry.v1': {
          ...SAFE_DB_RETRY_POLICY,
          retryLimit: 2,
        },
        'notification.dispatch.v1': EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
      },
    });
    const runner = new RecordingTransactionRunner();

    const dbAction = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'booking.hold-expiry.v1',
      targetId: 'booking-err',
      generation: 'hold-1',
      dueAt: initialNow,
    });
    const sendAction = createScheduledAction({
      tenantId: 'tenant-a',
      kind: 'notification.dispatch.v1',
      targetId: 'notice-1',
      generation: 'attempt-1',
      dueAt: initialNow,
    });

    await runner.runInTenant('tenant-a', async (scope) => {
      await scheduler.enqueue(scope, dbAction);
      await scheduler.enqueue(scope, sendAction);
    });

    const failingDb = vi.fn(() => Promise.reject(new Error('transient lock')));
    const failingSend = vi.fn(() =>
      Promise.reject(new Error('network timeout')),
    );

    // Attempt 1: DB job moves to retry (1 s backoff); send job fails terminally (0 retries).
    await scheduler.runDue({
      'booking.hold-expiry.v1': failingDb,
      'notification.dispatch.v1': failingSend,
    });
    expect(failingDb).toHaveBeenCalledTimes(1);
    expect(failingSend).toHaveBeenCalledTimes(1);

    const sendStats = await scheduler.getQueueStats('notification.dispatch.v1');
    expect(sendStats.failedCount).toBe(1);
    expect(sendStats.failedDelta).toBe(1);

    // Attempt 2 (+1 s) and Attempt 3 (+2 s) exhaust retryLimit: 2.
    scheduler.advanceByMs(1_000);
    await scheduler.runDue({ 'booking.hold-expiry.v1': failingDb });
    scheduler.advanceByMs(2_000);
    await scheduler.runDue({ 'booking.hold-expiry.v1': failingDb });

    expect(failingDb).toHaveBeenCalledTimes(3);
    const dbStats = await scheduler.getQueueStats('booking.hold-expiry.v1');
    expect(dbStats.failedCount).toBe(1);
    expect(dbStats.readyCount).toBe(0);

    // Unknown payload version fails terminally without invoking domain handler.
    const unknownHandler = vi.fn(() => Promise.resolve());
    scheduler.injectRawJob('booking.hold-expiry.v1', {
      ...dbAction,
      version: 99,
    });
    await scheduler.runDue({ 'booking.hold-expiry.v1': unknownHandler });
    expect(unknownHandler).not.toHaveBeenCalled();
    expect(scheduler.terminalFailures.at(-1)?.reason).toBe(
      'unsupported_payload_version',
    );
  });

  describe('import boundary isolation (platform/jobs and double)', () => {
    const files = [
      '../../src/platform/jobs/scheduled-action.ts',
      '../../src/platform/jobs/scheduler-port.ts',
      '../../src/platform/jobs/index.ts',
      './scheduler.double.ts',
    ];

    it.each(files)(
      '%s imports no NestJS, Drizzle, database or pg-boss modules',
      (file) => {
        const source = readFileSync(new URL(file, import.meta.url), 'utf8');
        const specifiers = [...source.matchAll(/from '([^']+)'/g)].map(
          ([, specifier]) => specifier,
        );

        for (const specifier of specifiers) {
          expect(specifier).toMatch(
            /^(node:|\.\/[\w.-]+\.js$|\.\.\/transactions\/transaction-runner\.js$|\.\.\/\.\.\/src\/platform\/(jobs|transactions)\/)/,
          );
        }
      },
    );
  });
});
