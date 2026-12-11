// Test double for `TransactionRunner`. Test code only: the API build excludes
// `test/`. It records what the code under test asks for; it simulates no
// PostgreSQL isolation, locking, data rollback or retries.
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  RunInTenantOptions,
  TransactionRunner,
  TransactionScope,
} from '../../src/platform/transactions/transaction-runner.js';

export type RunnerEvent =
  | { type: 'lockTenant'; tenantId: string; scope: TransactionScope }
  | { type: 'use'; label: string; scope: TransactionScope }
  | { type: 'commit'; scope: TransactionScope }
  | { type: 'rollback'; scope: TransactionScope };

export class RecordingTransactionRunner implements TransactionRunner {
  readonly events: RunnerEvent[] = [];
  private readonly current = new AsyncLocalStorage<TransactionScope>();
  private readonly open = new Map<
    TransactionScope,
    { tenantId: string; settled: Promise<void> }
  >();
  private nextId = 1;

  async runInTenant<T>(
    tenantId: string,
    work: (scope: TransactionScope) => Promise<T>,
    options: RunInTenantOptions = {},
  ): Promise<T> {
    if (this.current.getStore()) {
      throw new Error(
        'A transaction is already open: a participant must use the scope it received (MOD-DM-08)',
      );
    }
    const scope = Object.freeze({
      id: this.nextId++,
    }) as unknown as TransactionScope;
    let resolve!: () => void;
    const settled = new Promise<void>((finish) => {
      resolve = finish;
    });
    this.open.set(scope, { tenantId, settled });
    try {
      const result = await this.current.run(scope, async () => {
        await options.admit?.(scope);
        this.events.push({ type: 'lockTenant', tenantId, scope });
        return work(scope);
      });
      this.events.push({ type: 'commit', scope });
      return result;
    } catch (error) {
      this.events.push({ type: 'rollback', scope });
      throw error;
    } finally {
      this.open.delete(scope);
      resolve();
    }
  }

  /**
   * Lets a fake participant record that it used `scope` for `label`. Fails if
   * the scope does not belong to an open transaction of this runner.
   */
  use(scope: TransactionScope, label: string, expectedTenantId?: string): void {
    const transaction = this.open.get(scope);
    if (!transaction) {
      throw new Error(`${label} used a scope outside an open transaction`);
    }
    if (
      expectedTenantId !== undefined &&
      transaction.tenantId.toLowerCase() !== expectedTenantId
    ) {
      throw new Error(`${label} used a scope for another tenant`);
    }
    this.events.push({ type: 'use', label, scope });
  }

  /** Settles after the commit/rollback event is recorded and the scope closes. */
  settlementOf(scope: TransactionScope): Promise<void> {
    const transaction = this.open.get(scope);
    if (!transaction) throw new Error('Scope is outside an open transaction');
    return transaction.settled;
  }
}
