import {
  permissions,
  rolePermissions,
  roles,
  tenantMemberships,
  users,
  type DatabaseConnection,
} from '@agendoxa/database';
import type { TenantContextView } from '@agendoxa/shared';
import { and, eq, or, sql } from 'drizzle-orm';
import {
  AdminOnlyError,
  MembershipNotActiveError,
  PermissionDeniedError,
  verifiedTenantContext,
  type PermissionChecker,
  type PermissionKey,
  type TenantContext,
} from '../../../../../platform/context/tenant-context.js';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  TenantContextReader,
  TenantMembershipReader,
} from '../../../application/ports.js';
import { storeFailure } from './session-store-error.js';

type Reader = Pick<DatabaseConnection['db'], 'select'>;

/**
 * Reads authority fresh on every call: active user, active membership of this
 * tenant and active role, then the role's permissions. Nothing is cached, so a
 * revocation that committed is seen by the next request (API-DM-07).
 */
export class DrizzleTenantAuthority
  implements PermissionChecker, TenantMembershipReader, TenantContextReader
{
  constructor(
    private readonly db: DatabaseConnection['db'],
    private readonly report: (
      operation: string,
      sqlState: string | null,
    ) => void,
  ) {}

  async findActive(
    tenantId: string,
    userId: string,
  ): Promise<TenantContext | null> {
    const rows = await this.read('findActiveMembership', false, () =>
      this.db
        .select({ membershipId: tenantMemberships.id })
        .from(tenantMemberships)
        .innerJoin(users, eq(users.id, tenantMemberships.userId))
        .innerJoin(
          roles,
          and(
            eq(roles.tenantId, tenantMemberships.tenantId),
            eq(roles.id, tenantMemberships.roleId),
          ),
        )
        .where(
          and(
            eq(tenantMemberships.tenantId, tenantId),
            eq(tenantMemberships.userId, userId),
            eq(tenantMemberships.status, 'ACTIVE'),
            eq(users.status, 'ACTIVE'),
            eq(roles.isActive, true),
          ),
        ),
    );
    return rows[0]
      ? verifiedTenantContext({
          tenantId,
          actor: {
            kind: 'member',
            userId,
            membershipId: rows[0].membershipId,
          },
        })
      : null;
  }

  /**
   * One statement, one snapshot. ADMIN holds every catalog key; any other role
   * holds only its granted, delegable ones, as `check` decides. The same
   * active-user, active-membership and active-role predicate applies.
   */
  async describe(context: TenantContext): Promise<TenantContextView | null> {
    const rows = await this.read('describeTenantContext', false, () =>
      this.db
        .select({
          roleId: roles.id,
          roleName: roles.name,
          systemKey: roles.systemKey,
          permissionKey: permissions.key,
        })
        .from(tenantMemberships)
        .innerJoin(users, eq(users.id, tenantMemberships.userId))
        .innerJoin(
          roles,
          and(
            eq(roles.tenantId, tenantMemberships.tenantId),
            eq(roles.id, tenantMemberships.roleId),
          ),
        )
        .leftJoin(
          rolePermissions,
          and(
            eq(rolePermissions.tenantId, roles.tenantId),
            eq(rolePermissions.roleId, roles.id),
            // Custom roles have no system key: a plain `<>` would drop them.
            sql`${roles.systemKey} IS DISTINCT FROM 'ADMIN'`,
          ),
        )
        .leftJoin(
          permissions,
          or(
            eq(roles.systemKey, 'ADMIN'),
            and(
              eq(permissions.id, rolePermissions.permissionId),
              eq(permissions.isDelegable, true),
            ),
          ),
        )
        .where(
          and(
            eq(tenantMemberships.id, context.actor.membershipId),
            eq(tenantMemberships.tenantId, context.tenantId),
            eq(tenantMemberships.userId, context.actor.userId),
            eq(tenantMemberships.status, 'ACTIVE'),
            eq(users.status, 'ACTIVE'),
            eq(roles.isActive, true),
          ),
        ),
    );
    const [first] = rows;
    if (!first) return null;
    const keys = new Set<string>();
    for (const { permissionKey } of rows) {
      if (permissionKey !== null) keys.add(permissionKey);
    }
    return {
      tenantId: context.tenantId,
      membershipId: context.actor.membershipId,
      role: {
        id: first.roleId,
        name: first.roleName,
        systemKey: first.systemKey,
      },
      permissions: [...keys].sort(),
    };
  }

  require(context: TenantContext, permission: PermissionKey): Promise<void> {
    return this.check(this.db, context, permission);
  }

  requireInScope(
    scope: TransactionScope,
    context: TenantContext,
    permission: PermissionKey,
  ): Promise<void> {
    return this.check(
      tenantTransactionOf(scope, context.tenantId),
      context,
      permission,
      true,
    );
  }

  /**
   * The non-delegable Admin check (BR-IAM-04, G-5): the actor's role must be
   * the one whose `system_key` is ADMIN, never its name, and no permission key
   * stands in for it. Same active user, membership and role predicate.
   */
  requireAdmin(context: TenantContext): Promise<void> {
    return this.checkAdmin(this.db, context);
  }

  requireAdminInScope(
    scope: TransactionScope,
    context: TenantContext,
  ): Promise<void> {
    return this.checkAdmin(
      tenantTransactionOf(scope, context.tenantId),
      context,
      true,
    );
  }

  private async checkAdmin(
    reader: Reader,
    context: TenantContext,
    inTenantTransaction = false,
  ): Promise<void> {
    const [row] = await this.read('checkAdmin', inTenantTransaction, () =>
      reader
        .select({ systemKey: roles.systemKey })
        .from(tenantMemberships)
        .innerJoin(users, eq(users.id, tenantMemberships.userId))
        .innerJoin(
          roles,
          and(
            eq(roles.tenantId, tenantMemberships.tenantId),
            eq(roles.id, tenantMemberships.roleId),
          ),
        )
        .where(
          and(
            eq(tenantMemberships.id, context.actor.membershipId),
            eq(tenantMemberships.tenantId, context.tenantId),
            eq(tenantMemberships.userId, context.actor.userId),
            eq(tenantMemberships.status, 'ACTIVE'),
            eq(users.status, 'ACTIVE'),
            eq(roles.isActive, true),
          ),
        ),
    );
    if (!row) throw new MembershipNotActiveError();
    if (row.systemKey !== 'ADMIN') throw new AdminOnlyError('admin');
  }

  private async read<T>(
    operation: string,
    inTenantTransaction: boolean,
    query: () => PromiseLike<T>,
  ): Promise<T> {
    try {
      return await query();
    } catch (error) {
      const failure = storeFailure(error);
      this.report(operation, failure.sqlState);
      // INF-01 maps the original PostgreSQL cause in a tenant write to 409.
      if (inTenantTransaction && failure.sqlState === '55P03') throw error;
      throw failure;
    }
  }

  /**
   * One row per call. ADMIN is the role whose `system_key` says so, never its
   * name. A key missing from the catalog is held by nobody, and a non-delegable
   * one only by ADMIN, even if a stray `role_permissions` row names it.
   */
  private async check(
    reader: Reader,
    context: TenantContext,
    permission: PermissionKey,
    inTenantTransaction = false,
  ): Promise<void> {
    const [row] = await this.read('checkPermission', inTenantTransaction, () =>
      reader
        .select({
          systemKey: roles.systemKey,
          permissionId: permissions.id,
          isDelegable: permissions.isDelegable,
          granted: rolePermissions.permissionId,
        })
        .from(tenantMemberships)
        .innerJoin(users, eq(users.id, tenantMemberships.userId))
        .innerJoin(
          roles,
          and(
            eq(roles.tenantId, tenantMemberships.tenantId),
            eq(roles.id, tenantMemberships.roleId),
          ),
        )
        .leftJoin(permissions, eq(permissions.key, permission))
        .leftJoin(
          rolePermissions,
          and(
            eq(rolePermissions.tenantId, roles.tenantId),
            eq(rolePermissions.roleId, roles.id),
            eq(rolePermissions.permissionId, permissions.id),
          ),
        )
        .where(
          and(
            eq(tenantMemberships.id, context.actor.membershipId),
            eq(tenantMemberships.tenantId, context.tenantId),
            eq(tenantMemberships.userId, context.actor.userId),
            eq(tenantMemberships.status, 'ACTIVE'),
            eq(users.status, 'ACTIVE'),
            eq(roles.isActive, true),
          ),
        ),
    );
    if (!row) throw new MembershipNotActiveError();
    if (row.permissionId === null) throw new PermissionDeniedError(permission);
    if (row.systemKey === 'ADMIN') return;
    if (row.isDelegable === false) throw new AdminOnlyError(permission);
    if (row.granted === null) throw new PermissionDeniedError(permission);
  }
}
