import { describe, expect, it } from 'vitest';
import type { TransactionScope } from '../../src/platform/transactions/transaction-runner.js';
import { RecordingTransactionRunner } from './transaction-runner.double.js';

// A minimal initiator and two participants, shaped like MOD-DM-08: only the
// initiator calls the runner; participants receive the scope explicitly.
function participant(runner: RecordingTransactionRunner, label: string) {
  return (scope: TransactionScope) => {
    runner.use(scope, label);
    return Promise.resolve();
  };
}

describe('RecordingTransactionRunner', () => {
  it('requests the tenant guard before dependent work and propagates the same scope', async () => {
    const runner = new RecordingTransactionRunner();
    const first = participant(runner, 'first-owner');
    const second = participant(runner, 'second-owner');

    const result = await runner.runInTenant('tenant-a', async (scope) => {
      await first(scope);
      await second(scope);
      return 'done';
    });

    expect(result).toBe('done');
    expect(runner.events.map((event) => event.type)).toEqual([
      'lockTenant',
      'use',
      'use',
      'commit',
    ]);
    expect(runner.events[0]).toMatchObject({ tenantId: 'tenant-a' });
    const [lockScope] = runner.events.map((event) => event.scope);
    for (const event of runner.events) expect(event.scope).toBe(lockScope);
  });

  it('records a rollback and rethrows when the work fails', async () => {
    const runner = new RecordingTransactionRunner();
    const failure = new Error('participant failed');

    await expect(
      runner.runInTenant('tenant-a', async (scope) => {
        runner.use(scope, 'first-owner');
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);
    expect(runner.events.map((event) => event.type)).toEqual([
      'lockTenant',
      'use',
      'rollback',
    ]);
  });

  it('rejects a participant that opens its own transaction', async () => {
    const runner = new RecordingTransactionRunner();

    await expect(
      runner.runInTenant('tenant-a', () =>
        runner.runInTenant('tenant-a', () => Promise.resolve()),
      ),
    ).rejects.toThrow(/already open/);
    expect(runner.events.map((event) => event.type)).toEqual([
      'lockTenant',
      'rollback',
    ]);
  });

  it('rejects a scope used after its transaction ended', async () => {
    const runner = new RecordingTransactionRunner();
    const leaked = await runner.runInTenant('tenant-a', (scope) =>
      Promise.resolve(scope),
    );

    expect(() => runner.use(leaked, 'late-owner')).toThrow(
      /outside an open transaction/,
    );
  });
});
