// Transaction runner contract (CON-01 MOD-DM-08). Plain TypeScript and
// ORM-neutral: no Drizzle transaction type or connection crosses it.

/** Type-only brand of `TransactionScope`. It has no runtime value. */
export declare const TRANSACTION_SCOPE: unique symbol;

/**
 * Opaque handle to one open transaction whose tenant guard is already held.
 * Only a `TransactionRunner` implementation creates one. Participants receive
 * it explicitly and hand it to their persistence adapters; they never commit,
 * roll back, open another transaction or fall back to the pool.
 */
export interface TransactionScope {
  readonly [TRANSACTION_SCOPE]: true;
}

export interface RunInTenantOptions {
  /**
   * Runs on the transaction's own connection before the tenant guard, so a
   * platform feature can claim an operation without waiting. It must take no
   * lock that waits (for example a `try` lock) and touches no business row:
   * the tenant guard stays the first lock among business locks. Rejecting rolls
   * the transaction back.
   */
  readonly admit?: (scope: TransactionScope) => Promise<void>;
}

/**
 * Runs the work of one initiating use case in one transaction. Only the
 * initiator (an owner's command or a `workflows` coordinator) calls it.
 */
export interface TransactionRunner {
  /**
   * Opens a transaction, acquires the guard of `tenantId` before anything
   * else (MOD-DM-08 tenant-first baseline) and runs `work` with its scope.
   * Commits when `work` resolves; rolls back and rethrows when it rejects.
   *
   * Not part of this contract: the lock order after the tenant guard, which
   * each operation documents (#31), and whether a conflict is retried. `work`
   * must keep every effect inside the scope.
   */
  runInTenant<T>(
    tenantId: string,
    work: (scope: TransactionScope) => Promise<T>,
    options?: RunInTenantOptions,
  ): Promise<T>;
}

export const TRANSACTION_RUNNER = Symbol('TRANSACTION_RUNNER');

/**
 * `runInTenant` found no tenant to guard: a defect of the caller's context.
 * Part of the plain contract so that callers and the HTTP error mapping can
 * recognize it without loading a runner implementation.
 */
export class TenantNotFoundError extends Error {
  constructor(readonly tenantId: string) {
    super('The tenant to lock does not exist');
    this.name = 'TenantNotFoundError';
  }
}
