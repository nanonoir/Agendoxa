import type {
  StaffPermissionList,
  StaffRole,
  StaffRoleList,
} from '@agendoxa/shared';
import type { TenantContext } from '../../../platform/context/tenant-context.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../platform/transactions/transaction-runner.js';

/** The role does not exist in the actor's business (or is not active): `404`. */
export class StaffRoleNotFoundError extends Error {
  constructor() {
    super('Role not found');
    this.name = 'StaffRoleNotFoundError';
  }
}

/**
 * Some requested keys are not in the catalog or cannot be delegated. Only the
 * positions survive: a request value is never repeated.
 */
export class StaffPermissionKeysError extends Error {
  constructor(readonly indexes: readonly number[]) {
    super('Unknown or non-delegable permission keys');
    this.name = 'StaffPermissionKeysError';
  }
}

export const ADMIN_AUTHORITY = Symbol('ADMIN_AUTHORITY');

/** The non-delegable Admin check (G-5), read fresh and by system key. */
export interface AdminAuthority {
  requireAdmin(context: TenantContext): Promise<void>;
  requireAdminInScope(
    scope: TransactionScope,
    context: TenantContext,
  ): Promise<void>;
}

/**
 * Role persistence of one business. Every write takes the scope of a guarded
 * transaction whose Admin check already ran, and appends its audit event on
 * that same scope. Failed reads and writes throw; a no-op writes nothing and
 * appends nothing.
 */
export interface StaffRoleRepository {
  listPermissions(): Promise<StaffPermissionList>;
  listRoles(tenantId: string): Promise<StaffRoleList>;
  create(
    scope: TransactionScope,
    context: TenantContext,
    name: string,
  ): Promise<StaffRole>;
  rename(
    scope: TransactionScope,
    context: TenantContext,
    roleId: string,
    name: string,
  ): Promise<StaffRole>;
  replacePermissions(
    scope: TransactionScope,
    context: TenantContext,
    roleId: string,
    keys: readonly string[],
  ): Promise<StaffRole>;
}

/**
 * Admin-only role administration (IAM-04). Reads recheck the Admin authority;
 * every write rechecks it again inside the guarded transaction, after the
 * tenant guard, so a revocation or demotion that committed first is seen.
 * `create` joins the transaction of its idempotent HTTP command instead of
 * opening one.
 */
export class StaffRoles {
  constructor(
    private readonly repository: StaffRoleRepository,
    private readonly authority: AdminAuthority,
    private readonly transactions: TransactionRunner,
  ) {}

  /** HTTP mutations check before validating command inputs. */
  requireAdmin(context: TenantContext): Promise<void> {
    return this.authority.requireAdmin(context);
  }

  requireAdminInScope(
    scope: TransactionScope,
    context: TenantContext,
  ): Promise<void> {
    return this.authority.requireAdminInScope(scope, context);
  }

  async listPermissions(context: TenantContext): Promise<StaffPermissionList> {
    await this.authority.requireAdmin(context);
    return this.repository.listPermissions();
  }

  async listRoles(context: TenantContext): Promise<StaffRoleList> {
    await this.authority.requireAdmin(context);
    return this.repository.listRoles(context.tenantId);
  }

  /** Assumes `requireAdminInScope` already ran on this scope. */
  createInScope(
    scope: TransactionScope,
    context: TenantContext,
    name: string,
  ): Promise<StaffRole> {
    return this.repository.create(scope, context, name);
  }

  rename(
    context: TenantContext,
    roleId: string,
    name: string,
  ): Promise<StaffRole> {
    return this.write(context, (scope) =>
      this.repository.rename(scope, context, roleId, name),
    );
  }

  replacePermissions(
    context: TenantContext,
    roleId: string,
    keys: readonly string[],
  ): Promise<StaffRole> {
    return this.write(context, (scope) =>
      this.repository.replacePermissions(scope, context, roleId, keys),
    );
  }

  private async write<T>(
    context: TenantContext,
    work: (scope: TransactionScope) => Promise<T>,
  ): Promise<T> {
    // The in-scope check stays authoritative even after a caller's precheck.
    return this.transactions.runInTenant(context.tenantId, async (scope) => {
      await this.authority.requireAdminInScope(scope, context);
      return work(scope);
    });
  }
}
