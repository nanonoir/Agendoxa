import type { OperatorIdentity } from '../../../platform/audit/audit-event.js';
import type { TenantContext } from '../../../platform/context/tenant-context.js';

/** The tenant of the command does not exist: a defect of the caller's context. */
export type TenantMissing = { kind: 'tenant_not_found' };

/** The acting member lost, or never had, the authority the command needs. */
export type ActorRefusal =
  { kind: 'actor_inactive' } | { kind: 'actor_not_admin' };

export type AttachOutcome =
  | { kind: 'attached'; membershipId: string }
  | {
      kind:
        | 'user_unavailable'
        | 'role_unavailable'
        | 'already_member'
        | 'tenant_not_found';
    };

export type ReassignOutcome =
  | { kind: 'reassigned'; membershipId: string; roleId: string }
  | {
      kind:
        | 'unchanged'
        | 'membership_not_found'
        | 'membership_inactive'
        | 'role_unavailable'
        | 'last_admin';
    }
  | ActorRefusal
  | TenantMissing;

export type DeactivateOutcome =
  | { kind: 'deactivated'; membershipId: string }
  | { kind: 'already_inactive' | 'membership_not_found' | 'last_admin' }
  | ActorRefusal
  | TenantMissing;

/**
 * Each method is one transaction: tenant guard first, then the participating
 * users in ascending ID order, then the rows. Authority and the last-Admin rule
 * are judged inside it, and the audit record commits with the change. A
 * refusal or a no-op writes nothing; a failed append rolls everything back.
 * Failed reads and writes throw.
 */
export interface MembershipStore {
  attach(input: {
    operator: OperatorIdentity;
    tenantId: string;
    userId: string;
    roleId: string;
  }): Promise<AttachOutcome>;
  reassignRole(input: {
    context: TenantContext;
    membershipId: string;
    roleId: string;
  }): Promise<ReassignOutcome>;
  deactivate(input: {
    context: TenantContext;
    membershipId: string;
  }): Promise<DeactivateOutcome>;
}

export type MembershipField = 'tenantId' | 'userId' | 'roleId' | 'membershipId';

export type MembershipResult<T> =
  T | { kind: 'invalid'; field: MembershipField };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function id(value: string): string | null {
  return UUID.test(value) ? value.toLowerCase() : null;
}

/**
 * Protected membership operations. Existing accounts and roles are named by
 * explicit IDs: there is no invitation, no linking by email, no role grant
 * outside a membership, no reactivation and no hard delete, so a membership
 * keeps its ID and every record that names it.
 *
 * `attach` is operator-only (the caller has verified the operator identity).
 * The other two take the `TenantContext` of the real, session-derived actor;
 * the actor's ADMIN authority is rechecked in the transaction by role system
 * key, never by a name or a client-supplied value.
 */
export class MembershipCommands {
  constructor(private readonly store: MembershipStore) {}

  attach(
    operator: OperatorIdentity,
    input: { tenantId: string; userId: string; roleId: string },
  ): Promise<MembershipResult<AttachOutcome>> {
    const tenantId = id(input.tenantId);
    if (!tenantId) return invalid('tenantId');
    const userId = id(input.userId);
    if (!userId) return invalid('userId');
    const roleId = id(input.roleId);
    if (!roleId) return invalid('roleId');
    return this.store.attach({ operator, tenantId, userId, roleId });
  }

  reassignRole(
    context: TenantContext,
    input: { membershipId: string; roleId: string },
  ): Promise<MembershipResult<ReassignOutcome>> {
    const membershipId = id(input.membershipId);
    if (!membershipId) return invalid('membershipId');
    const roleId = id(input.roleId);
    if (!roleId) return invalid('roleId');
    return this.store.reassignRole({ context, membershipId, roleId });
  }

  deactivate(
    context: TenantContext,
    input: { membershipId: string },
  ): Promise<MembershipResult<DeactivateOutcome>> {
    const membershipId = id(input.membershipId);
    if (!membershipId) return invalid('membershipId');
    return this.store.deactivate({ context, membershipId });
  }
}

function invalid(field: MembershipField): Promise<{
  kind: 'invalid';
  field: MembershipField;
}> {
  return Promise.resolve({ kind: 'invalid', field });
}
