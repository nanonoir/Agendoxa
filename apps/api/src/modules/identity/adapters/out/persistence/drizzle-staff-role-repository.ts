import {
  permissions,
  rolePermissions,
  roles,
  type DatabaseConnection,
  type DatabaseTransaction,
} from '@agendoxa/database';
import {
  STAFF_ACCESS_CONFLICT_REASONS,
  type StaffPermissionList,
  type StaffRole,
  type StaffRoleList,
} from '@agendoxa/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  DrizzleTenantAuditTrail,
  type TenantAuditTrail,
} from '../../../../../platform/audit/index.js';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { ConflictReasonError } from '../../../../../platform/errors/conflict-reason.js';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import {
  StaffPermissionKeysError,
  StaffRoleNotFoundError,
  type StaffRoleRepository,
} from '../../../application/staff-roles.js';

type Reader = Pick<DatabaseConnection['db'], 'select'>;

const roleNameTaken = () =>
  new ConflictReasonError(STAFF_ACCESS_CONFLICT_REASONS.roleNameTaken);

/**
 * Role writes. Each runs on the scope of a transaction that already holds the
 * tenant guard (`FOR NO KEY UPDATE`, which serializes every writer of the
 * business) and has passed the Admin check, so the name check below cannot race
 * another writer. The exact-name `UNIQUE` stays as the backstop. The audit
 * record is appended on the same scope: a failed append rolls the write back.
 */
export class DrizzleStaffRoleRepository implements StaffRoleRepository {
  constructor(
    private readonly connection: DatabaseConnection,
    private readonly audit: TenantAuditTrail = new DrizzleTenantAuditTrail(),
  ) {}

  async listPermissions(): Promise<StaffPermissionList> {
    const rows = await this.connection.db
      .select({ key: permissions.key, label: permissions.description })
      .from(permissions)
      // What an Admin can grant. A non-delegable key is held by ADMIN only.
      .where(eq(permissions.isDelegable, true))
      .orderBy(asc(permissions.key));
    return { items: rows };
  }

  async listRoles(tenantId: string): Promise<StaffRoleList> {
    return { items: await loadRoles(this.connection.db, tenantId) };
  }

  async create(
    scope: TransactionScope,
    context: TenantContext,
    name: string,
  ): Promise<StaffRole> {
    const { tenantId } = context;
    const transaction = tenantTransactionOf(scope, tenantId);
    await assertNameFree(transaction, tenantId, name, null);
    const [created] = await guardedName(() =>
      transaction
        .insert(roles)
        .values({ tenantId, name })
        .returning({ id: roles.id }),
    );
    await this.append(scope, context, 'role.created', created.id);
    return (await loadRole(transaction, tenantId, created.id))!;
  }

  async rename(
    scope: TransactionScope,
    context: TenantContext,
    roleId: string,
    name: string,
  ): Promise<StaffRole> {
    const { tenantId } = context;
    const transaction = tenantTransactionOf(scope, tenantId);
    const role = await editableRole(transaction, tenantId, roleId);
    if (role.name !== name) {
      await assertNameFree(transaction, tenantId, name, role.id);
      await guardedName(() =>
        transaction
          .update(roles)
          .set({ name, updatedAt: sql`now()` })
          .where(and(eq(roles.tenantId, tenantId), eq(roles.id, role.id))),
      );
      await this.append(scope, context, 'role.renamed', role.id);
    }
    return (await loadRole(transaction, tenantId, role.id))!;
  }

  async replacePermissions(
    scope: TransactionScope,
    context: TenantContext,
    roleId: string,
    keys: readonly string[],
  ): Promise<StaffRole> {
    const { tenantId } = context;
    const transaction = tenantTransactionOf(scope, tenantId);
    const role = await editableRole(transaction, tenantId, roleId);

    const wanted = await resolveKeys(transaction, keys);
    const current = new Set(
      (
        await transaction
          .select({ permissionId: rolePermissions.permissionId })
          .from(rolePermissions)
          .where(
            and(
              eq(rolePermissions.tenantId, tenantId),
              eq(rolePermissions.roleId, role.id),
            ),
          )
      ).map((row) => row.permissionId),
    );
    const add = [...wanted].filter((id) => !current.has(id));
    const remove = [...current].filter((id) => !wanted.has(id));

    if (add.length > 0 || remove.length > 0) {
      if (remove.length > 0) {
        await transaction
          .delete(rolePermissions)
          .where(
            and(
              eq(rolePermissions.tenantId, tenantId),
              eq(rolePermissions.roleId, role.id),
              inArray(rolePermissions.permissionId, remove),
            ),
          );
      }
      if (add.length > 0) {
        await transaction.insert(rolePermissions).values(
          add.map((permissionId) => ({
            tenantId,
            roleId: role.id,
            permissionId,
          })),
        );
      }
      await transaction
        .update(roles)
        .set({ updatedAt: sql`now()` })
        .where(and(eq(roles.tenantId, tenantId), eq(roles.id, role.id)));
      await this.append(scope, context, 'role.permissions_changed', role.id);
    }
    return (await loadRole(transaction, tenantId, role.id))!;
  }

  private append(
    scope: TransactionScope,
    context: TenantContext,
    action: string,
    roleId: string,
  ): Promise<void> {
    return this.audit.append(scope, {
      tenantId: context.tenantId,
      action,
      actor: { kind: 'MEMBER', membershipId: context.actor.membershipId },
      target: { type: 'ROLE', id: roleId },
      channel: 'CRM',
    });
  }
}

/** An active role of this business that is not the protected one. */
async function editableRole(
  transaction: DatabaseTransaction,
  tenantId: string,
  roleId: string,
): Promise<{ id: string; name: string }> {
  const [role] = await transaction
    .select({
      id: roles.id,
      name: roles.name,
      systemKey: roles.systemKey,
      isProtected: roles.isProtected,
    })
    .from(roles)
    .where(
      and(
        eq(roles.tenantId, tenantId),
        eq(roles.id, roleId),
        eq(roles.isActive, true),
      ),
    );
  // Another business's role never matches the tenant predicate.
  if (!role) throw new StaffRoleNotFoundError();
  if (role.isProtected || role.systemKey === 'ADMIN') {
    throw new ConflictReasonError(STAFF_ACCESS_CONFLICT_REASONS.protectedRole);
  }
  return role;
}

/**
 * The same comparison as the CFG-05 mock: trimmed (by the contract) and equal
 * under Spanish case folding. Inactive roles count: the `UNIQUE` spans them.
 */
async function assertNameFree(
  transaction: DatabaseTransaction,
  tenantId: string,
  name: string,
  exceptRoleId: string | null,
): Promise<void> {
  const folded = name.toLocaleLowerCase('es');
  const rows = await transaction
    .select({ id: roles.id, name: roles.name })
    .from(roles)
    .where(eq(roles.tenantId, tenantId));
  if (
    rows.some(
      (row) =>
        row.id !== exceptRoleId && row.name.toLocaleLowerCase('es') === folded,
    )
  ) {
    throw roleNameTaken();
  }
}

/** Catalog keys the role may hold, or the positions of the ones it may not. */
async function resolveKeys(
  transaction: DatabaseTransaction,
  keys: readonly string[],
): Promise<Set<string>> {
  const known =
    keys.length === 0
      ? []
      : await transaction
          .select({
            id: permissions.id,
            key: permissions.key,
            isDelegable: permissions.isDelegable,
          })
          .from(permissions)
          .where(inArray(permissions.key, [...keys]));
  const byKey = new Map(known.map((row) => [row.key, row]));
  const rejected = keys.flatMap((key, index) =>
    byKey.get(key)?.isDelegable === true ? [] : [index],
  );
  if (rejected.length > 0) throw new StaffPermissionKeysError(rejected);
  return new Set(known.map((row) => row.id));
}

async function loadRole(
  reader: Reader,
  tenantId: string,
  roleId: string,
): Promise<StaffRole | undefined> {
  return (await loadRoles(reader, tenantId, roleId))[0];
}

/**
 * ADMIN holds every catalog key; any other role only its granted, delegable
 * ones: the rule of the permission checker and of `GET /me`.
 */
async function loadRoles(
  reader: Reader,
  tenantId: string,
  roleId?: string,
): Promise<StaffRole[]> {
  const rows = await reader
    .select({
      id: roles.id,
      name: roles.name,
      systemKey: roles.systemKey,
      isProtected: roles.isProtected,
    })
    .from(roles)
    .where(
      and(
        eq(roles.tenantId, tenantId),
        eq(roles.isActive, true),
        roleId === undefined ? undefined : eq(roles.id, roleId),
      ),
    )
    .orderBy(asc(roles.name), asc(roles.id));
  const grants = await reader
    .select({ roleId: rolePermissions.roleId, key: permissions.key })
    .from(rolePermissions)
    .innerJoin(
      permissions,
      and(
        eq(permissions.id, rolePermissions.permissionId),
        eq(permissions.isDelegable, true),
      ),
    )
    .where(
      and(
        eq(rolePermissions.tenantId, tenantId),
        roleId === undefined ? undefined : eq(rolePermissions.roleId, roleId),
      ),
    );
  const catalog = rows.some((row) => row.systemKey === 'ADMIN')
    ? (await reader.select({ key: permissions.key }).from(permissions)).map(
        (row) => row.key,
      )
    : [];
  return rows.map((row) => ({
    ...row,
    permissions: (row.systemKey === 'ADMIN'
      ? catalog
      : grants.filter((grant) => grant.roleId === row.id).map((g) => g.key)
    ).sort(),
  }));
}

/** The exact-name `UNIQUE` as a conflict, whatever wraps the driver error. */
async function guardedName<T>(write: () => PromiseLike<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    type Driver = { code?: unknown; constraint?: unknown; cause?: unknown };
    const surface = error as Driver | null;
    if (
      [surface, surface?.cause as Driver | undefined].some(
        (value) =>
          value?.code === '23505' && value.constraint === 'roles_tenant_name_key',
      )
    ) {
      throw roleNameTaken();
    }
    throw error;
  }
}
