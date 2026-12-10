import type {
  TenantProfile,
  UpdateTenantProfileRequest,
} from '@agendoxa/shared';
import type { TenantAuditTrail } from '../../../platform/audit/audit-event.js';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../platform/context/tenant-context.js';
import type { TransactionRunner } from '../../../platform/transactions/transaction-runner.js';
import type { TenantProfileRepository } from './ports/tenant-profile-repository.js';

/** The context's tenant has no row: answered like a tenant nobody can see. */
export class TenantProfileNotFoundError extends Error {
  constructor() {
    super('Tenant profile not found');
    this.name = 'TenantProfileNotFoundError';
  }
}

/**
 * Private business profile (CON-02 A7.2). Reading needs `schedule.view`,
 * changing name or branding needs the delegable `tenant.manage`. Authority is
 * read fresh before the write and again once the tenant guard is held.
 */
export class TenantProfiles {
  constructor(
    private readonly repository: TenantProfileRepository,
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly audit: TenantAuditTrail,
  ) {}

  async get(context: TenantContext): Promise<TenantProfile> {
    await this.permissions.require(context, 'schedule.view');
    const profile = await this.repository.find(context.tenantId);
    if (!profile) throw new TenantProfileNotFoundError();
    return profile;
  }

  /** Checked first, so a caller without authority learns nothing of the body. */
  requireManage(context: TenantContext): Promise<void> {
    return this.permissions.require(context, 'tenant.manage');
  }

  async update(
    context: TenantContext,
    patch: UpdateTenantProfileRequest,
  ): Promise<TenantProfile> {
    return this.transactions.runInTenant(context.tenantId, async (scope) => {
      // Authority can change while the guard is awaited: read it again here.
      await this.permissions.requireInScope(scope, context, 'tenant.manage');
      const profile = await this.repository.update(
        scope,
        context.tenantId,
        patch,
      );
      if (!profile) throw new TenantProfileNotFoundError();
      // The event carries no field value; a failed append rolls the update back.
      await this.audit.append(scope, {
        tenantId: context.tenantId,
        action: 'tenant.profile_updated',
        actor: { kind: 'MEMBER', membershipId: context.actor.membershipId },
        target: { type: 'TENANT', id: context.tenantId },
        channel: 'CRM',
      });
      return profile;
    });
  }
}
