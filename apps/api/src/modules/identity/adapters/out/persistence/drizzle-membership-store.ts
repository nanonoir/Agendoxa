import {
  roles,
  tenantMemberships,
  users,
  type DatabaseConnection,
  type DatabaseTransaction,
} from '@agendoxa/database';
import { and, eq, sql } from 'drizzle-orm';
import {
  AuditRejectedError,
  AuditStoreError,
  DrizzleTenantAuditTrail,
  type TenantAuditTrail,
} from '../../../../../platform/audit/index.js';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import {
  DrizzleTransactionRunner,
  LOCK_TIMEOUT_MS,
  tenantTransactionOf,
} from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TenantGuard } from '../../../../../platform/transactions/tenant-guard.js';
import {
  type TransactionScope,
  TenantNotFoundError,
} from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ActorRefusal,
  AttachOutcome,
  DeactivateOutcome,
  MembershipStore,
  ReassignOutcome,
} from '../../../application/membership-commands.js';
import { otherEligibleAdminExists } from './eligible-admins.js';
import { storeFailure } from './session-store-error.js';

type Transaction = DatabaseTransaction;

/**
 * Membership writes. Lock order in every command: the tenant guard (through the
 * transaction runner), then the participating users in ascending ID order,
 * then the target membership row. Global user deactivation takes the same
 * order (tenants, then the user), so the two never invert.
 *
 * Authority and the last-Admin rule are judged after those locks. The SQL
 * trigger `tenant_last_active_admin` stays as the immutable backstop: if it
 * still fires at COMMIT the outcome is `last_admin` and nothing is written.
 */
export class DrizzleMembershipStore implements MembershipStore {
  private readonly runner: DrizzleTransactionRunner;

  constructor(
    pool: DatabaseConnection['pool'],
    tenantGuard: TenantGuard,
    lockTimeoutMs: number = LOCK_TIMEOUT_MS,
    private readonly audit: TenantAuditTrail = new DrizzleTenantAuditTrail(),
  ) {
    this.runner = new DrizzleTransactionRunner(
      pool,
      tenantGuard,
      lockTimeoutMs,
    );
  }

  attach({
    operator,
    tenantId,
    userId,
    roleId,
  }: Parameters<MembershipStore['attach']>[0]): Promise<AttachOutcome> {
    return this.run<AttachOutcome>(tenantId, async (scope, transaction) => {
      const locked = await lockUsers(transaction, [userId]);
      if (locked.get(userId) !== 'ACTIVE') return { kind: 'user_unavailable' };
      if (!(await roleOf(transaction, tenantId, roleId))) {
        return { kind: 'role_unavailable' };
      }
      const [membership] = await transaction
        .insert(tenantMemberships)
        .values({ tenantId, userId, roleId })
        .onConflictDoNothing()
        .returning({ id: tenantMemberships.id });
      // Any prior membership, even a deactivated one: no reactivation here.
      if (!membership) return { kind: 'already_member' };
      await this.audit.append(scope, {
        tenantId,
        action: 'membership.created',
        actor: { kind: 'OPERATOR', operator },
        target: { type: 'TENANT_MEMBERSHIP', id: membership.id },
      });
      return { kind: 'attached', membershipId: membership.id };
    });
  }

  reassignRole({
    context,
    membershipId,
    roleId,
  }: Parameters<MembershipStore['reassignRole']>[0]): Promise<ReassignOutcome> {
    return this.admin<ReassignOutcome>(
      context,
      membershipId,
      async (scope, transaction, target) => {
        const role = await roleOf(transaction, target.tenantId, roleId);
        if (target.status !== 'ACTIVE') return { kind: 'membership_inactive' };
        if (!role) return { kind: 'role_unavailable' };
        if (target.roleId === roleId) return { kind: 'unchanged' };
        if (
          target.eligibleAdmin &&
          role.systemKey !== 'ADMIN' &&
          !(await otherEligibleAdminExists(
            transaction,
            target.tenantId,
            target.id,
          ))
        ) {
          return { kind: 'last_admin' };
        }
        await transaction
          .update(tenantMemberships)
          .set({ roleId, updatedAt: sql`now()` })
          .where(membershipWhere(target.tenantId, target.id));
        await this.audit.append(scope, {
          tenantId: target.tenantId,
          action: 'membership.role_changed',
          actor: { kind: 'MEMBER', membershipId: context.actor.membershipId },
          target: { type: 'TENANT_MEMBERSHIP', id: target.id },
        });
        return { kind: 'reassigned', membershipId: target.id, roleId };
      },
    );
  }

  deactivate({
    context,
    membershipId,
  }: Parameters<MembershipStore['deactivate']>[0]): Promise<DeactivateOutcome> {
    return this.admin<DeactivateOutcome>(
      context,
      membershipId,
      async (scope, transaction, target) => {
        if (target.status !== 'ACTIVE') return { kind: 'already_inactive' };
        if (
          target.eligibleAdmin &&
          !(await otherEligibleAdminExists(
            transaction,
            target.tenantId,
            target.id,
          ))
        ) {
          return { kind: 'last_admin' };
        }
        await transaction
          .update(tenantMemberships)
          .set({
            status: 'DEACTIVATED',
            deactivatedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(membershipWhere(target.tenantId, target.id));
        await this.audit.append(scope, {
          tenantId: target.tenantId,
          action: 'membership.deactivated',
          actor: { kind: 'MEMBER', membershipId: context.actor.membershipId },
          target: { type: 'TENANT_MEMBERSHIP', id: target.id },
        });
        return { kind: 'deactivated', membershipId: target.id };
      },
    );
  }

  /**
   * The Admin-authorized shape shared by both commands: learn the target's user
   * without a lock, lock actor and target users in stable order, recheck the
   * actor's ADMIN authority, then lock and read the target membership.
   */
  private admin<T extends { kind: string }>(
    context: TenantContext,
    membershipId: string,
    work: (
      scope: TransactionScope,
      transaction: Transaction,
      target: Target,
    ) => Promise<T>,
  ): Promise<
    | T
    | ActorRefusal
    | { kind: 'membership_not_found' }
    | { kind: 'tenant_not_found' }
  > {
    const tenantId = context.tenantId.toLowerCase();
    return this.run(tenantId, async (scope, transaction) => {
      const [hint] = await transaction
        .select({ userId: tenantMemberships.userId })
        .from(tenantMemberships)
        .where(membershipWhere(tenantId, membershipId));
      await lockUsers(transaction, [context.actor.userId, hint?.userId]);

      const refusal = await actorRefusal(transaction, tenantId, context);
      if (refusal) return refusal;

      const target = await targetOf(transaction, tenantId, membershipId);
      // The membership's user never changes: a mismatch means it was not locked.
      if (!target || target.userId !== hint?.userId) {
        return { kind: 'membership_not_found' } as const;
      }
      return work(scope, transaction, target);
    });
  }

  private async run<T extends { kind: string }>(
    tenantId: string,
    work: (scope: TransactionScope, transaction: Transaction) => Promise<T>,
  ): Promise<T | { kind: 'tenant_not_found' }> {
    try {
      return await this.runner.runInTenant(tenantId, (scope) =>
        work(scope, tenantTransactionOf(scope, tenantId)),
      );
    } catch (error) {
      if (error instanceof TenantNotFoundError) {
        return { kind: 'tenant_not_found' };
      }
      if (isLastAdminViolation(error)) {
        return { kind: 'last_admin' } as unknown as T;
      }
      if (
        error instanceof AuditStoreError ||
        error instanceof AuditRejectedError
      ) {
        throw error;
      }
      throw storeFailure(error);
    }
  }
}

interface Target {
  id: string;
  tenantId: string;
  userId: string;
  roleId: string;
  status: 'ACTIVE' | 'DEACTIVATED';
  /** ACTIVE membership of the ADMIN system role held by an ACTIVE user. */
  eligibleAdmin: boolean;
}

function membershipWhere(tenantId: string, membershipId: string) {
  return and(
    eq(tenantMemberships.tenantId, tenantId),
    eq(tenantMemberships.id, membershipId),
  );
}

/** Ascending ID order, one `FOR NO KEY UPDATE` each; missing users are absent. */
async function lockUsers(
  transaction: Transaction,
  userIds: readonly (string | undefined)[],
): Promise<Map<string, 'ACTIVE' | 'DISABLED'>> {
  const locked = new Map<string, 'ACTIVE' | 'DISABLED'>();
  const ids = [...new Set(userIds.filter((v) => v !== undefined))].sort();
  for (const userId of ids) {
    const [row] = await transaction
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, userId))
      .for('no key update');
    if (row) locked.set(userId, row.status);
  }
  return locked;
}

/** An active role of this tenant: another tenant's role never matches. */
async function roleOf(
  transaction: Transaction,
  tenantId: string,
  roleId: string,
): Promise<{ systemKey: 'ADMIN' | 'STAFF' | null } | null> {
  const [row] = await transaction
    .select({ systemKey: roles.systemKey })
    .from(roles)
    .where(
      and(
        eq(roles.tenantId, tenantId),
        eq(roles.id, roleId),
        eq(roles.isActive, true),
      ),
    );
  return row ?? null;
}

/**
 * ADMIN is the role whose `system_key` says so, never its name. The actor must
 * still hold an active membership of this tenant with an active user and role.
 */
async function actorRefusal(
  transaction: Transaction,
  tenantId: string,
  context: TenantContext,
): Promise<ActorRefusal | null> {
  const [row] = await transaction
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
        eq(tenantMemberships.tenantId, tenantId),
        eq(tenantMemberships.userId, context.actor.userId),
        eq(tenantMemberships.status, 'ACTIVE'),
        eq(users.status, 'ACTIVE'),
        eq(roles.isActive, true),
      ),
    );
  if (!row) return { kind: 'actor_inactive' };
  return row.systemKey === 'ADMIN' ? null : { kind: 'actor_not_admin' };
}

async function targetOf(
  transaction: Transaction,
  tenantId: string,
  membershipId: string,
): Promise<Target | null> {
  const [row] = await transaction
    .select({
      id: tenantMemberships.id,
      tenantId: tenantMemberships.tenantId,
      userId: tenantMemberships.userId,
      roleId: tenantMemberships.roleId,
      status: tenantMemberships.status,
      systemKey: roles.systemKey,
      userStatus: users.status,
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
    .where(membershipWhere(tenantId, membershipId))
    .for('no key update', { of: tenantMemberships });
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    roleId: row.roleId,
    status: row.status,
    eligibleAdmin:
      row.status === 'ACTIVE' &&
      row.systemKey === 'ADMIN' &&
      row.userStatus === 'ACTIVE',
  };
}

/** The deferred trigger raises at COMMIT, so it surfaces from the runner. */
function isLastAdminViolation(error: unknown): boolean {
  type Driver = { code?: unknown; constraint?: unknown; cause?: unknown };
  const surface = error as Driver | null;
  return [surface, surface?.cause as Driver | undefined].some(
    (value) =>
      value?.code === '23514' && value.constraint === 'tenant_last_active_admin',
  );
}
