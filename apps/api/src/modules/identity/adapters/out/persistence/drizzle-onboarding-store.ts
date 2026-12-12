import {
  availabilityCalendars,
  roles,
  runTransaction,
  tenantMemberships,
  tenants,
  users,
  type DatabaseConnection,
  type DatabaseTransaction,
} from '@agendoxa/database';
import { eq, sql } from 'drizzle-orm';
import {
  AuditRejectedError,
  AuditStoreError,
  DrizzleInstanceAuditTrail,
  DrizzleTenantAuditTrail,
  type TenantAuditTrail,
} from '../../../../../platform/audit/index.js';
import {
  LOCK_TIMEOUT_MS,
  withInsertedTenantScope,
} from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TenantGuard } from '../../../../../platform/transactions/tenant-guard.js';
import type {
  BootstrapOutcome,
  CreateUserOutcome,
  OnboardingStore,
} from '../../../application/operator-onboarding.js';
import { storeFailure } from './session-store-error.js';

/** Thrown inside the transaction to roll back writes that came before it. */
class Refused extends Error {
  constructor(
    readonly outcome: {
      kind: 'email_taken' | 'slug_taken' | 'user_unavailable';
    },
  ) {
    super('Onboarding refused');
  }
}

/**
 * Operator onboarding writes. Uniqueness is decided by PostgreSQL (the
 * canonical email and `slug` unique indexes), never by a read before the write.
 * The business commits with its base calendar, Admin and audit records.
 * For an existing user the order is tenant, then user: the new tenant row is
 * invisible to others, so no guard can be taken on it first.
 */
export class DrizzleOnboardingStore implements OnboardingStore {
  constructor(
    private readonly pool: DatabaseConnection['pool'],
    private readonly tenantGuard: TenantGuard,
    private readonly lockTimeoutMs: number = LOCK_TIMEOUT_MS,
    private readonly tenantAudit: TenantAuditTrail = new DrizzleTenantAuditTrail(),
    private readonly instanceAudit = new DrizzleInstanceAuditTrail(),
  ) {
    if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs <= 0) {
      throw new Error('lockTimeoutMs must be a positive integer');
    }
  }

  createUser(
    input: Parameters<OnboardingStore['createUser']>[0],
  ): Promise<CreateUserOutcome> {
    return this.write<CreateUserOutcome>(async (transaction) => {
      const userId = await this.insertUser(transaction, input);
      if (userId === null) return { kind: 'email_taken' };
      await this.instanceAudit.append(transaction, {
        action: 'user.created',
        operator: input.operator,
        target: { type: 'USER', id: userId },
      });
      return { kind: 'created', userId };
    });
  }

  bootstrapBusiness({
    operator,
    business,
    admin,
  }: Parameters<
    OnboardingStore['bootstrapBusiness']
  >[0]): Promise<BootstrapOutcome> {
    return this.write<BootstrapOutcome>(async (transaction) => {
      const [tenant] = await transaction
        .insert(tenants)
        .values(business)
        .onConflictDoNothing()
        .returning({ id: tenants.id });
      if (!tenant) return { kind: 'slug_taken' };

      let userId: string;
      if (admin.kind === 'existing') {
        const [row] = await transaction
          .select({ id: users.id, status: users.status })
          .from(users)
          .where(eq(users.id, admin.userId))
          .for('no key update');
        if (row?.status !== 'ACTIVE') {
          throw new Refused({ kind: 'user_unavailable' });
        }
        userId = row.id;
      } else {
        const created = await this.insertUser(transaction, admin);
        if (created === null) throw new Refused({ kind: 'email_taken' });
        userId = created;
        await this.instanceAudit.append(transaction, {
          action: 'user.created',
          operator,
          target: { type: 'USER', id: userId },
        });
      }

      const [role] = await transaction
        .insert(roles)
        .values({
          tenantId: tenant.id,
          name: 'Admin',
          systemKey: 'ADMIN',
          isProtected: true,
        })
        .returning({ id: roles.id });
      const [membership] = await transaction
        .insert(tenantMemberships)
        .values({ tenantId: tenant.id, userId, roleId: role.id })
        .returning({ id: tenantMemberships.id });

      await withInsertedTenantScope(
        transaction,
        this.tenantGuard,
        tenant.id,
        async (scope) => {
          // The console can insert only these two columns.
          await transaction.execute(sql`
            INSERT INTO ${availabilityCalendars} ("tenant_id", "scope")
            VALUES (${tenant.id}, 'TENANT')
          `);
          const actor = { kind: 'OPERATOR', operator } as const;
          await this.tenantAudit.append(scope, {
            tenantId: tenant.id,
            action: 'tenant.created',
            actor,
            target: { type: 'TENANT', id: tenant.id },
          });
          await this.tenantAudit.append(scope, {
            tenantId: tenant.id,
            action: 'membership.created',
            actor,
            target: { type: 'TENANT_MEMBERSHIP', id: membership.id },
          });
        },
      );
      return {
        kind: 'created',
        tenantId: tenant.id,
        membershipId: membership.id,
        userId,
      };
    });
  }

  /** Null when the canonical email is taken, including by a legacy alias. */
  private async insertUser(
    transaction: DatabaseTransaction,
    input: { email: string; fullName: string; credentialRef: string },
  ): Promise<string | null> {
    const [row] = await transaction
      .insert(users)
      .values({
        email: input.email,
        fullName: input.fullName,
        credentialRef: input.credentialRef,
      })
      .onConflictDoNothing()
      .returning({ id: users.id });
    return row?.id ?? null;
  }

  private async write<T extends { kind: string }>(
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
      if (error instanceof Refused) return error.outcome as unknown as T;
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
