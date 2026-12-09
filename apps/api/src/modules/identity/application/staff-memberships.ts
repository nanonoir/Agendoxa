import {
  STAFF_ACCESS_CONFLICT_REASONS,
  type StaffMembership,
  type StaffMembershipList,
  type UpdateStaffMembershipRequest,
} from '@agendoxa/shared';
import {
  AdminOnlyError,
  MembershipNotActiveError,
  type TenantContext,
} from '../../../platform/context/tenant-context.js';
import { ConflictReasonError } from '../../../platform/errors/conflict-reason.js';
import type { AdminAuthority } from './staff-roles.js';
import type { MembershipCommands } from './membership-commands.js';

/** The membership or the target role is not visible in the actor's business: `404`. */
export class StaffMembershipNotFoundError extends Error {
  constructor() {
    super('Membership not found');
    this.name = 'StaffMembershipNotFoundError';
  }
}

/** Every predicate names the tenant: another business's rows never match. */
export interface StaffMembershipReader {
  list(tenantId: string): Promise<StaffMembershipList>;
  find(tenantId: string, membershipId: string): Promise<StaffMembership | null>;
}

/**
 * Admin-only membership administration (IAM-04). It adds no write: every
 * change is a `MembershipCommands` transaction, which rechecks the actor's
 * ADMIN authority and the last-Admin rule under its locks and appends the audit
 * record with the change. The answer is read back by tenant and ID after it.
 */
export class StaffMemberships {
  constructor(
    private readonly reader: StaffMembershipReader,
    private readonly authority: AdminAuthority,
    private readonly commands: MembershipCommands,
  ) {}

  /** HTTP mutations check before validating command inputs. */
  requireAdmin(context: TenantContext): Promise<void> {
    return this.authority.requireAdmin(context);
  }

  async list(context: TenantContext): Promise<StaffMembershipList> {
    await this.authority.requireAdmin(context);
    return this.reader.list(context.tenantId);
  }

  /** Callers have run `requireAdmin` and validated `membershipId`/`request`. */
  async update(
    context: TenantContext,
    membershipId: string,
    request: UpdateStaffMembershipRequest,
  ): Promise<StaffMembership> {
    const outcome =
      'roleId' in request
        ? await this.commands.reassignRole(context, {
            membershipId,
            roleId: request.roleId,
          })
        : await this.commands.deactivate(context, { membershipId });
    refuse(outcome);
    const view = await this.reader.find(context.tenantId, membershipId);
    if (!view) throw new StaffMembershipNotFoundError();
    return view;
  }
}

/** Success and the two idempotent no-ops pass; every refusal becomes an error. */
function refuse(outcome: { kind: string }): void {
  switch (outcome.kind) {
    case 'reassigned':
    case 'deactivated':
    case 'unchanged':
    case 'already_inactive':
      return;
    case 'actor_inactive':
    case 'tenant_not_found':
      // Same answer as a caller without an active membership.
      throw new MembershipNotActiveError();
    case 'actor_not_admin':
      throw new AdminOnlyError('admin');
    case 'membership_not_found':
    case 'role_unavailable':
      throw new StaffMembershipNotFoundError();
    case 'membership_inactive':
      throw new ConflictReasonError(
        STAFF_ACCESS_CONFLICT_REASONS.membershipInactive,
      );
    case 'last_admin':
      throw new ConflictReasonError(
        STAFF_ACCESS_CONFLICT_REASONS.lastActiveAdmin,
      );
    default:
      // `invalid` cannot happen after contract validation; fail closed.
      throw new Error('Unexpected membership outcome');
  }
}
