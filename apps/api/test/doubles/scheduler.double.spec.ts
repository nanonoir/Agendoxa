import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  createScheduledAction,
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  SAFE_DB_RETRY_POLICY,
} from '../../src/platform/jobs/index.js';
import { DeterministicSchedulerDouble } from './scheduler.double.js';
import { RecordingTransactionRunner } from './transaction-runner.double.js';

const TENANT_A = 'a0000000-0000-4000-8000-000000000001';
const TENANT_B = 'a0000000-0000-4000-8000-000000000002';
const TARGET = 'b0000000-0000-4000-8000-000000000001';
const OTHER_TARGET = 'b0000000-0000-4000-8000-000000000002';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe('DeterministicSchedulerDouble', () => {
  const initialNow = '2026-12-07T18:00:00.000Z';

  it('commits staged enqueues and discards them on transaction rollback', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });

    const rolledBack = createScheduledAction({
      tenantId: TENANT_A,
      kind: 'booking.hold-expiry.v1',
      targetId: TARGET,
      generation: 'hold-1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });

    await expect(
      runner.runInTenant(TENANT_A, async (scope) => {
        await scheduler.enqueue(scope, rolledBack);
        throw new Error('business write failed');
      }),
    ).rejects.toThrow('business write failed');

    expect(scheduler.listJobs()).toEqual([]);

    const committed = createScheduledAction({
      tenantId: TENANT_A,
      kind: 'booking.hold-expiry.v1',
      targetId: OTHER_TARGET,
      generation: 'hold-1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });

    const result = await runner.runInTenant(TENANT_A, (scope) =>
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
    const closedScope = await runner.runInTenant(TENANT_A, (scope) =>
      Promise.resolve(scope),
    );

    const action = createScheduledAction({
      tenantId: TENANT_A,
      kind: 'booking.hold-expiry.v1',
      targetId: TARGET,
      generation: 'hold-1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });

    await expect(scheduler.enqueue(closedScope, action)).rejects.toThrow(
      /outside an open transaction/,
    );
    await expect(
      scheduler.cancel(closedScope, {
        tenantId: TENANT_A,
        kind: action.kind,
        jobId: TARGET,
      }),
    ).rejects.toThrow(/outside an open transaction/);
    expect(scheduler.listJobs()).toEqual([]);
  });

  it.each([false, true])(
    'waits for a concurrent duplicate (rollback=%s)',
    async (rollback) => {
      const runner = new RecordingTransactionRunner();
      const scheduler = new DeterministicSchedulerDouble({ runner });
      const action = createScheduledAction({
        tenantId: TENANT_A,
        targetId: TARGET,
        kind: 'booking.hold-expiry.v1',
        generation: 'hold-1',
        dueAt: initialNow,
      });
      const staged = deferred<string>();
      const release = deferred<void>();
      const attempted = deferred<void>();
      const t1 = runner.runInTenant(TENANT_A, async (scope) => {
        const result = await scheduler.enqueue(scope, action);
        if (result.kind !== 'scheduled') throw new Error('Expected a job');
        staged.resolve(result.jobId);
        await release.promise;
        if (rollback) throw new Error('rollback T1');
        return result;
      });
      void t1.catch(staged.reject);
      const firstId = await staged.promise;

      const secondOutcome = vi.fn();
      const t2 = runner.runInTenant(TENANT_A, async (scope) => {
        const pending = scheduler.enqueue(scope, action);
        attempted.resolve();
        const result = await pending;
        secondOutcome(result);
        return result;
      });
      try {
        await attempted.promise;
        expect(secondOutcome).not.toHaveBeenCalled();
        expect(scheduler.listJobs()).toEqual([]);
      } finally {
        release.resolve();
        await Promise.allSettled([t1, t2]);
      }
      const second = await t2;
      if (rollback) {
        await expect(t1).rejects.toThrow('rollback T1');
        if (second.kind !== 'scheduled')
          throw new Error('Expected a retried insert');
        expect(second.jobId).not.toBe(firstId);
        expect(scheduler.listJobs().map((job) => job.jobId)).toEqual([
          second.jobId,
        ]);
      } else {
        await expect(t1).resolves.toEqual({
          kind: 'scheduled',
          jobId: firstId,
        });
        expect(second).toEqual({ kind: 'already_scheduled' });
        expect(scheduler.listJobs().map((job) => job.jobId)).toEqual([firstId]);
      }
    },
  );

  it('deduplicates within a transaction and can reschedule after transactional cancel', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ runner });
    const action = createScheduledAction({
      tenantId: TENANT_A,
      targetId: TARGET,
      kind: 'booking.hold-expiry.v1',
      generation: 'hold-1',
      dueAt: initialNow,
    });
    const ids = await runner.runInTenant(
      TENANT_A.toUpperCase(),
      async (scope) => {
        const first = await scheduler.enqueue(scope, action);
        if (first.kind !== 'scheduled') throw new Error('Expected a job');
        await expect(scheduler.enqueue(scope, action)).resolves.toEqual({
          kind: 'already_scheduled',
        });
        await scheduler.cancel(scope, {
          tenantId: TENANT_A,
          kind: action.kind,
          jobId: first.jobId,
        });
        const replacement = await scheduler.enqueue(scope, action);
        if (replacement.kind !== 'scheduled')
          throw new Error('Expected a replacement');
        return [first.jobId, replacement.jobId];
      },
    );
    expect(scheduler.listJobs().map((job) => [job.jobId, job.state])).toEqual([
      [ids[0], 'cancelled'],
      [ids[1], 'created'],
    ]);
  });

  it('deduplicates identical live actions without suppressing newer generations (exclusive policy)', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });

    const gen1 = createScheduledAction({
      tenantId: TENANT_A,
      kind: 'conversation.group.v1',
      targetId: TARGET,
      generation: 'msg-1',
      dueAt: '2026-12-07T18:00:05.000Z',
    });
    const gen2 = createScheduledAction({
      tenantId: TENANT_A,
      kind: 'conversation.group.v1',
      targetId: TARGET,
      generation: 'msg-2',
      dueAt: '2026-12-07T18:00:08.000Z',
    });

    const first = await runner.runInTenant(TENANT_A, (scope) =>
      scheduler.enqueue(scope, gen1),
    );
    const duplicate = await runner.runInTenant(TENANT_A, (scope) =>
      scheduler.enqueue(scope, gen1),
    );
    const newer = await runner.runInTenant(TENANT_A, (scope) =>
      scheduler.enqueue(scope, gen2),
    );

    expect(first.kind).toBe('scheduled');
    expect(duplicate).toEqual({ kind: 'already_scheduled' });
    expect(newer.kind).toBe('scheduled');

    const latestGenerationByConversation = new Map([[TARGET, 'msg-2']]);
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

  it.each([
    { outcome: 'commit', secondState: 'cancelled', secondAttempts: 0 },
    { outcome: 'rollback', secondState: 'completed', secondAttempts: 1 },
  ])(
    'respects a cancellation with $outcome between candidates in runDue',
    async ({ outcome, secondState, secondAttempts }) => {
      const runner = new RecordingTransactionRunner();
      const scheduler = new DeterministicSchedulerDouble({
        initialNow,
        runner,
      });
      const first = createScheduledAction({
        tenantId: TENANT_A,
        kind: 'booking.hold-expiry.v1',
        targetId: TARGET,
        generation: 'hold-1',
        dueAt: initialNow,
      });
      const second = createScheduledAction({
        ...first,
        kind: 'conversation.group.v1',
        targetId: OTHER_TARGET,
        dedupeKey: undefined,
      });
      const secondResult = await runner.runInTenant(TENANT_A, async (scope) => {
        await scheduler.enqueue(scope, first);
        return scheduler.enqueue(scope, second);
      });
      if (secondResult.kind !== 'scheduled') throw new Error('Expected a job');

      const abort = new Error('rollback cancellation');
      const cancelSecond = () =>
        runner.runInTenant(TENANT_A, async (scope) => {
          await scheduler.cancel(scope, {
            tenantId: TENANT_A,
            kind: second.kind,
            jobId: secondResult.jobId,
          });
          if (outcome === 'rollback') throw abort;
        });
      const secondHandler = vi.fn(() => Promise.resolve());

      const executed = await scheduler.runDue({
        [first.kind]: async () => {
          try {
            await cancelSecond();
          } catch (error) {
            if (error !== abort) throw error;
          }
        },
        [second.kind]: secondHandler,
      });

      expect(secondHandler).toHaveBeenCalledTimes(secondAttempts);
      expect(executed).toBe(1 + secondAttempts);
      expect(scheduler.listJobs(first.kind)).toMatchObject([
        { state: 'completed', attempts: 1 },
      ]);
      expect(scheduler.listJobs(second.kind)).toMatchObject([
        { state: secondState, attempts: secondAttempts },
      ]);
    },
  );

  it('supports delayed HOLD expiry (15 s margin), post-commit redelivery and concurrent cancel races', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });

    const holdExpiry = createScheduledAction({
      tenantId: TENANT_A,
      kind: 'booking.hold-expiry.v1',
      targetId: TARGET,
      generation: 'hold-v1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });

    const scheduled = await runner.runInTenant(TENANT_A, (scope) =>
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
      tenantId: TENANT_A,
      kind: 'booking.hold-expiry.v1',
      targetId: OTHER_TARGET,
      generation: 'hold-v1',
      dueAt: '2026-12-07T18:20:15.000Z',
    });
    const racingScheduled = await runner.runInTenant(TENANT_A, (scope) =>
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
        await runner.runInTenant(TENANT_A, async (scope) => {
          racingStatus = 'CONFIRMED';
          await scheduler.cancel(scope, {
            tenantId: TENANT_A,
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
      tenantId: TENANT_A,
      kind: 'booking.hold-expiry.v1',
      targetId: TARGET,
      generation: 'hold-1',
      dueAt: '2026-12-07T18:10:15.000Z',
    });
    const scheduled = await runner.runInTenant(TENANT_A, (scope) =>
      scheduler.enqueue(scope, action),
    );
    if (scheduled.kind !== 'scheduled') return;

    await expect(
      runner.runInTenant(TENANT_A, async (scope) => {
        await scheduler.cancel(scope, {
          tenantId: TENANT_A,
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

  it('rejects a mismatched scope and leaves foreign, missing and unowned jobs untouched', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({ initialNow, runner });

    const action = createScheduledAction({
      tenantId: TENANT_A,
      kind: 'booking.hold-expiry.v1',
      targetId: TARGET,
      generation: 'hold-1',
      dueAt: initialNow,
    });
    const scheduled = await runner.runInTenant(TENANT_A, (scope) =>
      scheduler.enqueue(scope, action),
    );
    if (scheduled.kind !== 'scheduled') throw new Error('Expected a job');

    const rawId = scheduler.injectRawJob(action.kind, {});
    await runner.runInTenant(TENANT_B, async (scope) => {
      const ref = {
        tenantId: TENANT_A,
        kind: action.kind,
        jobId: scheduled.jobId,
      };
      await expect(scheduler.enqueue(scope, action)).rejects.toThrow(
        'another tenant',
      );
      await expect(scheduler.cancel(scope, ref)).rejects.toThrow(
        'another tenant',
      );
      const ownRef = { ...ref, tenantId: TENANT_B };
      await expect(scheduler.cancel(scope, ownRef)).resolves.toBeUndefined();
      await expect(
        scheduler.cancel(scope, { ...ownRef, jobId: OTHER_TARGET }),
      ).resolves.toBeUndefined();
      await expect(
        scheduler.cancel(scope, { ...ownRef, jobId: rawId }),
      ).resolves.toBeUndefined();
    });
    expect(scheduler.listJobs().map((job) => job.state)).toEqual([
      'created',
      'created',
    ]);

    // Missing handler throws without leaving the job stuck in `active` or incremented attempts.
    await expect(scheduler.runDue({})).rejects.toThrow(/No handler registered/);
    const [job] = scheduler.listJobs('booking.hold-expiry.v1');
    expect(job?.state).toBe('created');
    expect(job?.attempts).toBe(0);
  });

  it('applies bounded retries, disables blind retries for external sends, and exposes terminal failures', async () => {
    const runner = new RecordingTransactionRunner();
    const scheduler = new DeterministicSchedulerDouble({
      initialNow,
      runner,
      policies: {
        'booking.hold-expiry.v1': {
          ...SAFE_DB_RETRY_POLICY,
          retryLimit: 2,
        },
        'notification.dispatch.v1': EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
      },
    });

    const dbAction = createScheduledAction({
      tenantId: TENANT_A,
      kind: 'booking.hold-expiry.v1',
      targetId: TARGET,
      generation: 'hold-1',
      dueAt: initialNow,
    });
    const sendAction = createScheduledAction({
      tenantId: TENANT_A,
      kind: 'notification.dispatch.v1',
      targetId: OTHER_TARGET,
      generation: 'attempt-1',
      dueAt: initialNow,
    });

    await runner.runInTenant(TENANT_A, async (scope) => {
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
    expect(sendStats.failedDelta).toBe(0);
    scheduler.injectRawJob(sendAction.kind, { ...sendAction, version: 99 });
    await scheduler.runDue({});
    expect(await scheduler.getQueueStats(sendAction.kind)).toMatchObject({
      failedCount: 2,
      failedDelta: 1,
    });
    expect((await scheduler.getQueueStats(sendAction.kind)).failedDelta).toBe(
      0,
    );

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
