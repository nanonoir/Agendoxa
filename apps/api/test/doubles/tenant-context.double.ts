// Test doubles for the tenant context and permission check. Test code only:
// the API build excludes `test/`.
import {
  PermissionDeniedError,
  verifiedTenantContext,
  type PermissionChecker,
  type PermissionKey,
  type TenantContext,
} from '../../src/platform/context/tenant-context.js';
import type { TransactionScope } from '../../src/platform/transactions/transaction-runner.js';

/** A validated context of a CRM member, with stable test IDs by default. */
export function memberContext(
  overrides: { tenantId?: string; userId?: string; membershipId?: string } = {},
): TenantContext {
  return verifiedTenantContext({
    tenantId: overrides.tenantId ?? '00000000-0000-4000-8000-0000000000a1',
    actor: {
      kind: 'member',
      userId: overrides.userId ?? '00000000-0000-4000-8000-0000000000b1',
      membershipId:
        overrides.membershipId ?? '00000000-0000-4000-8000-0000000000c1',
    },
  });
}

export interface PermissionCheck {
  tenantId: string;
  membershipId: string;
  permission: PermissionKey;
  allowed: boolean;
}

/**
 * Grants exactly the given keys to every actor and records each check. It
 * models no roles, memberships or revocation.
 */
export class FakePermissionChecker implements PermissionChecker {
  readonly checks: PermissionCheck[] = [];
  private readonly granted: ReadonlySet<PermissionKey>;

  constructor(granted: Iterable<PermissionKey> = []) {
    this.granted = new Set(granted);
  }

  requireInScope(
    _scope: TransactionScope,
    context: TenantContext,
    permission: PermissionKey,
  ): Promise<void> {
    return this.require(context, permission);
  }

  require(context: TenantContext, permission: PermissionKey): Promise<void> {
    const allowed = this.granted.has(permission);
    this.checks.push({
      tenantId: context.tenantId,
      membershipId: context.actor.membershipId,
      permission,
      allowed,
    });
    return allowed
      ? Promise.resolve()
      : Promise.reject(new PermissionDeniedError(permission));
  }
}
