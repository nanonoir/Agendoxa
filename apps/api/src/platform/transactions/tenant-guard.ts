// Port the PostgreSQL runner uses to take the tenant guard (MOD-DM-08). The
// `tenants` module implements it in its own persistence adapter, because only
// that module reads the `tenants` table (MOD-DM-02). Plain TypeScript.
import type { TransactionScope } from './transaction-runner.js';

/** Bound by `tenants`; global operations lock several tenants with it. */
export const TENANT_GUARD = Symbol('TENANT_GUARD');

export interface TenantGuard {
  /**
   * Locks the tenant row inside `scope` with a lock that still lets foreign
   * keys reference it (`FOR NO KEY UPDATE`). Resolves `false` when no tenant
   * has that ID, without locking anything.
   */
  lock(scope: TransactionScope, tenantId: string): Promise<boolean>;
}
