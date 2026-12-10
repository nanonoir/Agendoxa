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
import {
  type RunInTenantOptions,
  TenantNotFoundError,
  type TransactionRunner,
  type TransactionScope,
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

// Declared in the plain contract; re-exported for existing imports.
export { TenantNotFoundError };

interface OpenTransaction {
  readonly transaction: DatabaseTransaction;
  tenantId: string | null;
}

const openTransactions = new WeakMap<TransactionScope, OpenTransaction>();

function openTransactionOf(scope: TransactionScope): OpenTransaction {
  const entry = openTransactions.get(scope);
  if (!entry) {
    throw new Error('The transaction scope is not open');
  }
  return entry;
}

/**
 * The transaction a scope stands for. Persistence adapters use it for every
 * statement of the operation instead of the pool. Fails once the transaction
 * has ended, so a leaked scope cannot fall back to autocommit work.
 */
export function transactionOf(scope: TransactionScope): DatabaseTransaction {
  return openTransactionOf(scope).transaction;
}

/** Adapter-only access that also enforces ownership by the locked tenant. */
export function tenantTransactionOf(
  scope: TransactionScope,
  tenantId: string,
): DatabaseTransaction {
  const entry = openTransactionOf(scope);
  if (entry.tenantId === null || entry.tenantId !== tenantId.toLowerCase()) {
    throw new Error(
      'The transaction scope does not protect the operation tenant',
    );
  }
  return entry.transaction;
}

/**
 * Takes several tenant guards, in ascending ID order, inside a transaction that
 * a persistence adapter opened itself for a global operation. Resolves `false`
 * at the first missing tenant. The scope handed to the guard ends here.
 */
export async function lockTenants(
  transaction: DatabaseTransaction,
  guard: TenantGuard,
  tenantIds: readonly string[],
): Promise<boolean> {
  const scope = Object.freeze({}) as unknown as TransactionScope;
  // No `tenantId`: the scope serves the guard and never authorizes tenant work.
  openTransactions.set(scope, { transaction, tenantId: null });
  try {
    // Default sort compares code units: the same order under any process locale.
    for (const tenantId of [...new Set(tenantIds)].sort()) {
      if (!(await guard.lock(scope, tenantId))) return false;
    }
    return true;
  } finally {
    openTransactions.delete(scope);
  }
}

/**
 * Bootstrap seam, for a tenant row that this same transaction inserted and no
 * other transaction can see or lock yet. The guard still runs, so the row must
 * be visible here, and `work` gets a scope that protects that tenant: tenant
 * audit appends then share the physical transaction of the first tenant row.
 * The scope ends when `work` does. Existing tenants use `runInTenant`.
 */
export async function withInsertedTenantScope<T>(
  transaction: DatabaseTransaction,
  guard: TenantGuard,
  tenantId: string,
  work: (scope: TransactionScope) => Promise<T>,
): Promise<T> {
  const scope = Object.freeze({}) as unknown as TransactionScope;
  const entry: OpenTransaction = { transaction, tenantId: null };
  openTransactions.set(scope, entry);
  try {
    if (!(await guard.lock(scope, tenantId))) {
      throw new TenantNotFoundError(tenantId);
    }
    entry.tenantId = tenantId.toLowerCase();
    return await work(scope);
  } finally {
    openTransactions.delete(scope);
  }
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
    options: RunInTenantOptions = {},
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
      const entry: OpenTransaction = { transaction, tenantId: null };
      openTransactions.set(scope, entry);
      try {
        return await this.current.run(scope, async () => {
          await options.admit?.(scope);
          if (!(await this.tenantGuard.lock(scope, tenantId))) {
            throw new TenantNotFoundError(tenantId);
          }
          entry.tenantId = tenantId.toLowerCase();
          return work(scope);
        });
      } finally {
        openTransactions.delete(scope);
      }
    });
  }
}
