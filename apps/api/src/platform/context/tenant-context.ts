// Tenant and actor context (CON-01 platform code; TEN-DM-07, API-DM-07/08).
// Plain TypeScript: use cases and module contracts may import it. It loads no
// Nest, HTTP or Drizzle code, and carries no session, role or permission list.
import type { TransactionScope } from '../transactions/transaction-runner.js';

/**
 * Type-only brand: a `TenantContext` exists only after an entry point has
 * validated the tenant. It has no runtime value.
 */
export declare const VERIFIED_TENANT_CONTEXT: unique symbol;

/** A person acting through an active membership of the context's tenant. */
export interface MemberActor {
  readonly kind: 'member';
  readonly userId: string;
  /** Attribution for history and authorship (bookings, events, audit). */
  readonly membershipId: string;
}

/**
 * Who acts. Only CRM members exist today; other entry points (a WhatsApp
 * conversation, a job) add their own variant when they are built.
 */
export type Actor = MemberActor;

/**
 * The tenant and actor of one operation, resolved and validated once by the
 * entry point and passed explicitly to use cases and from them to other
 * modules. Persistence adapters scope every read and write by `tenantId`.
 */
export interface TenantContext {
  readonly tenantId: string;
  readonly actor: Actor;
  readonly [VERIFIED_TENANT_CONTEXT]: true;
}

/**
 * Builds a `TenantContext`. Only code that has just validated the tenant calls
 * it: the `identity` resolution of the active membership (#30) and test
 * doubles. Never call it with a tenant taken from a request, a client or an
 * LLM without that validation.
 */
export function verifiedTenantContext(input: {
  tenantId: string;
  actor: Actor;
}): TenantContext {
  const { tenantId, actor } = input;
  if (!tenantId.trim() || !actor.userId.trim() || !actor.membershipId.trim()) {
    throw new Error('A verified tenant context needs a tenant and an actor');
  }
  return Object.freeze({
    tenantId,
    actor: Object.freeze({ ...actor }),
  }) as TenantContext;
}

/**
 * A permission key of the `identity` catalog. The catalog is not closed: the
 * keys in CON-02 API-DM-08 are placeholders.
 */
export type PermissionKey = string;

/**
 * Effective-permission check. `identity` owns the rule and implements it
 * (#30); consumers depend only on this interface. Each call revalidates the
 * current membership and role (API-DM-07): nothing is cached in the context.
 */
export interface PermissionChecker {
  /**
   * Resolves when the context's actor currently holds `permission` in the
   * context's tenant; rejects with `PermissionDeniedError` otherwise, or with
   * `MembershipNotActiveError` when the membership no longer counts.
   */
  require(context: TenantContext, permission: PermissionKey): Promise<void>;

  /**
   * The same rule, read inside a transaction whose tenant guard is held, so a
   * revocation that committed before the guard was released is seen. Writes
   * call it again after `runInTenant` opened the scope.
   */
  requireInScope(
    scope: TransactionScope,
    context: TenantContext,
    permission: PermissionKey,
  ): Promise<void>;
}

/** The actor lacks the permission an operation requires (API-DM-08). */
export class PermissionDeniedError extends Error {
  constructor(readonly permission: PermissionKey) {
    super(`Missing permission: ${permission}`);
    this.name = 'PermissionDeniedError';
  }
}

/**
 * The permission is not delegable and the actor's role is not the protected
 * Admin role (BR-IAM-04). Answered as `403 admin_only`.
 */
export class AdminOnlyError extends PermissionDeniedError {
  constructor(permission: PermissionKey) {
    super(permission);
    this.name = 'AdminOnlyError';
  }
}

/**
 * The actor's membership, role or user stopped being active after the context
 * was built (API-DM-07). Answered like any tenant the actor cannot see: `404`.
 */
export class MembershipNotActiveError extends Error {
  constructor() {
    super('The membership is not active');
    this.name = 'MembershipNotActiveError';
  }
}

export const PERMISSION_CHECKER = Symbol('PERMISSION_CHECKER');
