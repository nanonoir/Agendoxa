import {
  roles,
  runTransaction,
  tenantMemberships,
  users,
  userSessions,
  type DatabaseConnection,
  type DatabaseTransaction,
} from '@agendoxa/database';
import { canonicalizeEmail } from '@agendoxa/shared';
import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import type { OperatorCommandAudit } from '../../../../../platform/audit/audit-event.js';
import { DrizzleInstanceAuditTrail } from '../../../../../platform/audit/drizzle-audit-trail.js';
import {
  LOCK_TIMEOUT_MS,
  lockTenants,
} from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TenantGuard } from '../../../../../platform/transactions/tenant-guard.js';
import type {
  Account,
  Clock,
  CommitResult,
  DisableResult,
  OperatorSessionStore,
  SelfServiceRejection,
  SessionInsert,
  SessionLifecycleStore,
} from '../../../application/ports.js';
import {
  commitAllowsInitiator,
  commitAllowsIssue,
  selfServiceRejection,
} from '../../../application/session-lifecycle.js';
import { storeFailure } from './session-store-error.js';

/**
 * Global session writes. Each runs in one transaction that locks the user row
 * before writing sessions and retries nothing. Only `deactivate` also takes
 * tenant guards, always before the user.
 */
export class DrizzleSessionWriter
  implements Omit<SessionLifecycleStore, 'findByDigest'>, OperatorSessionStore
{
  constructor(
    private readonly pool: DatabaseConnection['pool'],
    private readonly tenantGuard: TenantGuard,
    private readonly lockTimeoutMs: number = LOCK_TIMEOUT_MS,
    private readonly instanceAudit = new DrizzleInstanceAuditTrail(),
  ) {
    if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs <= 0) {
      throw new Error('lockTimeoutMs must be a positive integer');
    }
  }

  issue({
    userId,
    verifiedSnapshot,
    session,
  }: Parameters<SessionLifecycleStore['issue']>[0]): Promise<CommitResult> {
    return this.write(async (transaction) => {
      const user = await lockUser(transaction, userId);
      if (!commitAllowsIssue(user, verifiedSnapshot)) return 'rejected';
      await insertSession(transaction, userId, session);
      return 'committed';
    });
  }

  /** The credential, every revocation and the replacement commit together. */
  changePassword(
    input: Parameters<SessionLifecycleStore['changePassword']>[0],
  ): Promise<CommitResult> {
    return this.write(async (transaction) => {
      const { at, rejection } = await judgeInitiator(transaction, input);
      if (rejection) return 'rejected';
      await transaction
        .update(users)
        .set({ credentialRef: input.replacementCredential, updatedAt: at })
        .where(eq(users.id, input.userId));
      await transaction
        .update(userSessions)
        .set({ revokedAt: at })
        .where(liveSessionsOf(input.userId));
      await insertSession(transaction, input.userId, input.replacement);
      return 'committed';
    });
  }

  /** The initiating row is not written: cookie, CSRF and expiry stay. */
  closeOthers(
    input: Parameters<SessionLifecycleStore['closeOthers']>[0],
  ): Promise<'committed' | SelfServiceRejection> {
    return this.write(async (transaction) => {
      const { at, rejection } = await judgeInitiator(transaction, input);
      if (rejection) return rejection;
      await transaction
        .update(userSessions)
        .set({ revokedAt: at })
        .where(
          and(
            liveSessionsOf(input.userId),
            ne(userSessions.tokenDigest, input.initiatingDigest),
          ),
        );
      return 'committed';
    });
  }

  /**
   * Operator reset: no session is issued. Any existing user is eligible, as
   * the status is not changed: a disabled user stays disabled.
   */
  resetCredential({
    userId,
    credentialRef,
    at,
    audit,
  }: Parameters<
    SessionLifecycleStore['resetCredential']
  >[0]): Promise<CommitResult> {
    return this.write(async (transaction) => {
      if (!(await lockUser(transaction, userId))) return 'rejected';
      await transaction
        .update(users)
        .set({ credentialRef, updatedAt: at })
        .where(eq(users.id, userId));
      await revokeLive(transaction, userId, at);
      await this.audited(transaction, userId, audit);
      return 'committed';
    });
  }

  /** The target is the command's own user; a failed append rolls everything back. */
  private async audited(
    transaction: DatabaseTransaction,
    userId: string,
    audit: OperatorCommandAudit | undefined,
  ): Promise<void> {
    if (!audit) return;
    await this.instanceAudit.append(transaction, {
      action: audit.action,
      operator: audit.operator,
      target: { type: 'USER', id: userId },
    });
  }

  /**
   * Disables the user and revokes every session, keeping an active Admin in
   * each business. The protection holds only against writers that take the
   * tenant guard and then count an Admin as eligible only if the user is
   * active: the SQL last-Admin trigger does not look at user status.
   */
  async deactivate(
    input: Parameters<SessionLifecycleStore['deactivate']>[0],
  ): Promise<CommitResult> {
    const result = await this.disableUser(input);
    return result === 'committed' ? 'committed' : 'rejected';
  }

  /** Operator command: the same transaction, with a mandatory audit record. */
  disable(
    input: Parameters<OperatorSessionStore['disable']>[0],
  ): Promise<DisableResult> {
    return this.disableUser(input);
  }

  /** Operator command: revoke without changing the credential or the status. */
  revokeSessions({
    userId,
    at,
    audit,
  }: Parameters<OperatorSessionStore['revokeSessions']>[0]): Promise<CommitResult> {
    return this.write(async (transaction) => {
      if (!(await lockUser(transaction, userId))) return 'rejected';
      await revokeLive(transaction, userId, at);
      await this.audited(transaction, userId, audit);
      return 'committed';
    });
  }

  private disableUser({
    userId,
    at,
    audit,
  }: {
    userId: string;
    at: Date;
    audit?: OperatorCommandAudit;
  }): Promise<DisableResult> {
    return this.write<DisableResult>(async (transaction) => {
      // Every membership, so a reactivation cannot slip past an unheld guard.
      const guarded = await businessesOf(transaction, userId);
      if (!(await lockTenants(transaction, this.tenantGuard, guarded))) {
        return 'membership_changed';
      }
      // `FOR UPDATE` also stops new memberships, through their foreign key.
      const user = await lockUser(transaction, userId, 'update');
      if (!user) return 'user_not_found';
      const affected = await businessesOf(transaction, user.userId);
      if (affected.some((tenantId) => !guarded.includes(tenantId))) {
        return 'membership_changed';
      }
      if (await takesLastAdmin(transaction, user.userId, affected)) {
        return 'last_admin';
      }
      await transaction
        .update(users)
        .set({ status: 'DISABLED', updatedAt: at })
        .where(eq(users.id, userId));
      await revokeLive(transaction, userId, at);
      await this.audited(transaction, userId, audit);
      return 'committed';
    });
  }

  revokePresented(tokenDigest: string, clock: Clock): Promise<boolean> {
    return this.write(async (transaction) => {
      const presented = eq(userSessions.tokenDigest, tokenDigest);
      // Unlocked read, only to learn which user row to lock.
      const [owner] = await transaction
        .select({ userId: userSessions.userId })
        .from(userSessions)
        .where(presented);
      if (!owner) return false;
      const user = await lockUser(transaction, owner.userId);
      if (!user?.active) return false;
      const [session] = await transaction
        .select()
        .from(userSessions)
        .where(presented);
      const at = clock.now();
      if (!commitAllowsInitiator(session ?? null, user.userId, at.getTime())) {
        return false;
      }
      await transaction
        .update(userSessions)
        .set({ revokedAt: at })
        .where(presented);
      return true;
    });
  }

  private async write<T>(
    work: (transaction: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    try {
      return await runTransaction(this.pool, async (transaction) => {
        await transaction.execute(
          `SET LOCAL lock_timeout = '${this.lockTimeoutMs}ms'`,
        );
        return work(transaction);
      });
    } catch (error) {
      throw storeFailure(error);
    }
  }
}

/** `FOR NO KEY UPDATE` serializes writers of one user, not foreign-key checks. */
async function lockUser(
  transaction: DatabaseTransaction,
  userId: string,
  strength: 'no key update' | 'update' = 'no key update',
): Promise<Account | null> {
  const [row] = await transaction
    .select({
      userId: users.id,
      email: users.email,
      status: users.status,
      credentialRef: users.credentialRef,
    })
    .from(users)
    .where(eq(users.id, userId))
    .for(strength);
  if (!row) return null;
  return {
    userId: row.userId,
    canonicalEmail: canonicalizeEmail(row.email),
    active: row.status === 'ACTIVE',
    credentialRef: row.credentialRef,
  };
}

async function businessesOf(
  transaction: DatabaseTransaction,
  userId: string,
): Promise<string[]> {
  const rows = await transaction
    .select({ tenantId: tenantMemberships.tenantId })
    .from(tenantMemberships)
    .where(eq(tenantMemberships.userId, userId));
  return rows.map((row) => row.tenantId);
}

/** Whether a business where the user is an Admin has no other active one. */
async function takesLastAdmin(
  transaction: DatabaseTransaction,
  userId: string,
  tenantIds: string[],
): Promise<boolean> {
  const admins = await transaction
    .select({
      tenantId: tenantMemberships.tenantId,
      userId: tenantMemberships.userId,
    })
    .from(tenantMemberships)
    .innerJoin(
      roles,
      and(
        eq(roles.tenantId, tenantMemberships.tenantId),
        eq(roles.id, tenantMemberships.roleId),
      ),
    )
    .innerJoin(users, eq(users.id, tenantMemberships.userId))
    .where(
      and(
        inArray(tenantMemberships.tenantId, tenantIds),
        eq(tenantMemberships.status, 'ACTIVE'),
        eq(roles.systemKey, 'ADMIN'),
        or(eq(users.id, userId), eq(users.status, 'ACTIVE')),
      ),
    );
  const covered = new Set(
    admins.filter((row) => row.userId !== userId).map((row) => row.tenantId),
  );
  return admins.some(
    (row) => row.userId === userId && !covered.has(row.tenantId),
  );
}

/** Locks the user, then reads the initiator and the clock under that lock. */
async function judgeInitiator(
  transaction: DatabaseTransaction,
  input: Parameters<SessionLifecycleStore['closeOthers']>[0],
) {
  const user = await lockUser(transaction, input.userId);
  const [initiator] = await transaction
    .select()
    .from(userSessions)
    .where(eq(userSessions.tokenDigest, input.initiatingDigest));
  const at = input.clock.now();
  const rejection = selfServiceRejection(
    user,
    initiator ?? null,
    input.verifiedSnapshot,
    at.getTime(),
  );
  return { at, rejection };
}

/** Earlier revocation instants are left as they were. */
function liveSessionsOf(userId: string) {
  return and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt));
}

/** The one revocation primitive of the operator paths. Issues nothing. */
async function revokeLive(
  transaction: DatabaseTransaction,
  userId: string,
  at: Date,
): Promise<void> {
  await transaction
    .update(userSessions)
    .set({ revokedAt: at })
    .where(liveSessionsOf(userId));
}

async function insertSession(
  transaction: DatabaseTransaction,
  userId: string,
  session: SessionInsert,
): Promise<void> {
  await transaction.insert(userSessions).values({
    tokenDigest: session.tokenDigest,
    csrfToken: session.csrfToken,
    userId,
    issuedAt: session.issuedAt,
    expiresAt: session.expiresAt,
  });
}
