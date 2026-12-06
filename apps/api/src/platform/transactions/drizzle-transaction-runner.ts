// PostgreSQL implementation of `TransactionRunner` (MOD-DM-08). Application
// code never imports this file: it depends on the plain contract and receives
// an opaque scope. Only persistence adapters call `transactionOf(scope)`.
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  runTransaction,
  type DatabaseConnection,
  type DatabaseTransaction,
} from '@agendoxa/database';
import type { TenantGuard } from './tenant-guard.js';
import type {
  TransactionRunner,
  TransactionScope,
} from './transaction-runner.js';

/** The Drizzle transaction behind a scope, for persistence adapters only. */
export type { DatabaseTransaction };

/**
 * Upper bound for every lock wait inside one runner transaction, starting with
 * the tenant guard (`SET LOCAL lock_timeout`). It is not the pool's
 * connection-acquisition timeout (`connectionTimeoutMillis` in
 * `@agendoxa/database`). A timeout rolls the transaction back and the error
 * propagates; the runner never retries business work.
 */
export const LOCK_TIMEOUT_MS = 5_000;

/** The tenant to guard does not exist: a defect of the caller's context. */
export class TenantNotFoundError extends Error {
  constructor(readonly tenantId: string) {
    super('The tenant to lock does not exist');
    this.name = 'TenantNotFoundError';
  }
}

const openTransactions = new WeakMap<TransactionScope, DatabaseTransaction>();

/**
 * The transaction a scope stands for. Persistence adapters use it for every
 * statement of the operation instead of the pool. Fails once the transaction
 * has ended, so a leaked scope cannot fall back to autocommit work.
 */
export function transactionOf(scope: TransactionScope): DatabaseTransaction {
  const transaction = openTransactions.get(scope);
  if (!transaction) {
    throw new Error('The transaction scope is not open');
  }
  return transaction;
}

export class DrizzleTransactionRunner implements TransactionRunner {
  private readonly current = new AsyncLocalStorage<TransactionScope>();

  constructor(
    private readonly pool: DatabaseConnection['pool'],
    private readonly tenantGuard: TenantGuard,
    private readonly lockTimeoutMs: number = LOCK_TIMEOUT_MS,
  ) {
    if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs <= 0) {
      throw new Error('lockTimeoutMs must be a positive integer');
    }
  }

  async runInTenant<T>(
    tenantId: string,
    work: (scope: TransactionScope) => Promise<T>,
  ): Promise<T> {
    if (this.current.getStore()) {
      throw new Error(
        'A transaction is already open: a participant must use the scope it received (MOD-DM-08)',
      );
    }
    // One pooled connection for the whole callback: commit when it resolves,
    // rollback when it rejects, rethrowing its error. `runTransaction` also
    // returns or discards the connection when BEGIN or ROLLBACK fails.
    return runTransaction(this.pool, async (transaction) => {
      await transaction.execute(
        `SET LOCAL lock_timeout = '${this.lockTimeoutMs}ms'`,
      );
      const scope = Object.freeze({}) as unknown as TransactionScope;
      openTransactions.set(scope, transaction);
      try {
        return await this.current.run(scope, async () => {
          if (!(await this.tenantGuard.lock(scope, tenantId))) {
            throw new TenantNotFoundError(tenantId);
          }
          return work(scope);
        });
      } finally {
        openTransactions.delete(scope);
      }
    });
  }
}
