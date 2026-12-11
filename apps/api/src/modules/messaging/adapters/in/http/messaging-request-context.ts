// HTTP request-context and RBAC boundary for messaging private endpoints.
// Follows the `CatalogRequestContext` pattern until IAM-02 (#81) wires a
// platform-wide guard, and supplies a real PostgreSQL-backed implementation
// reading `user_sessions`, `tenant_memberships`, `roles`, `role_permissions`,
// and `permissions`.

import { createHash, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import {
  permissions,
  rolePermissions,
  roles,
  tenantMemberships,
  users,
  userSessions,
  type DatabaseConnection,
} from '@agendoxa/database';
import { SESSION_COOKIE_PROFILES, uuidSchema } from '@agendoxa/shared';
import type { Request } from 'express';
import {
  PermissionDeniedError,
  verifiedTenantContext,
  type PermissionChecker,
  type PermissionKey,
  type TenantContext,
} from '../../../../../platform/context/tenant-context.js';
import { DomainProblemException } from '../../../../../platform/http/domain-problem.js';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import { MessagingDomainError } from '../../../domain/messaging-errors.js';

export const MESSAGING_REQUEST_CONTEXT = Symbol('MESSAGING_REQUEST_CONTEXT');

export interface MessagingRequestContext {
  /** Resolves an active membership from the session, enforcing Origin/CSRF on writes. */
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function parseCookieHeader(
  header: string | undefined,
  cookieName: string,
): string | undefined {
  if (!header) {
    return undefined;
  }
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = trimmed.slice(0, eqIndex).trim();
    if (name === cookieName) {
      return trimmed.slice(eqIndex + 1).trim();
    }
  }
  return undefined;
}

function sessionTokenDigest(token: string): string | null {
  const raw = Buffer.from(token, 'base64url');
  if (raw.length !== 32 || raw.toString('base64url') !== token) return null;
  return createHash('sha256').update(raw).digest('hex');
}

function timingSafeEqualsUtf8(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a, 'utf8').digest();
  const digestB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(digestA, digestB);
}

function isLocalDevOrTestEnv(): boolean {
  return (
    process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test'
  );
}

export interface DrizzleSessionContextConfig {
  readonly cookieName?: string;
  readonly allowedOrigin?: string;
  readonly now?: () => Date;
}

/**
 * Real PostgreSQL-backed session & tenant membership resolver reading IAM-03
 * `user_sessions` + `users` + `tenant_memberships` + `roles` (EJ-01: foreign
 * or inactive tenant membership returns 404 not_found).
 */
export class DrizzleSessionMessagingRequestContext implements MessagingRequestContext {
  private readonly cookieName: string;
  private readonly allowedOrigin: string | undefined;
  private readonly now: () => Date;

  constructor(
    private readonly db: DatabaseConnection['db'],
    config: DrizzleSessionContextConfig = {},
  ) {
    this.cookieName = config.cookieName ?? SESSION_COOKIE_PROFILES.http.name;
    this.allowedOrigin = config.allowedOrigin;
    this.now = config.now ?? (() => new Date());
  }

  async resolve(request: Request, tenantId: string): Promise<TenantContext> {
    if (!uuidSchema.safeParse(tenantId).success) {
      throw new DomainProblemException(404);
    }

    const token = parseCookieHeader(request.header('cookie'), this.cookieName);
    if (token === undefined) {
      throw new DomainProblemException(401, 'session_missing');
    }

    const tokenDigest = sessionTokenDigest(token);
    if (!tokenDigest) {
      throw new DomainProblemException(401, 'session_invalid');
    }
    const now = this.now();
    const sessionRows = await this.db
      .select({
        userId: userSessions.userId,
        csrfToken: userSessions.csrfToken,
        userStatus: users.status,
      })
      .from(userSessions)
      .innerJoin(users, eq(users.id, userSessions.userId))
      .where(
        and(
          eq(userSessions.tokenDigest, tokenDigest),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, now),
        ),
      )
      .limit(1);

    const session = sessionRows[0];
    if (!session || session.userStatus !== 'ACTIVE') {
      throw new DomainProblemException(401, 'session_invalid');
    }

    if (MUTATION_METHODS.has(request.method.toUpperCase())) {
      const origin = request.header('origin');
      if (this.allowedOrigin) {
        if (origin !== this.allowedOrigin) {
          throw new DomainProblemException(403, 'origin_not_allowed');
        }
      } else if (!isLocalDevOrTestEnv()) {
        // Fail closed outside explicit development/test when CRM_ALLOWED_ORIGIN is unset.
        throw new DomainProblemException(403, 'origin_not_allowed');
      }
      const csrfHeader = request.header('x-csrf-token');
      if (!csrfHeader || !timingSafeEqualsUtf8(csrfHeader, session.csrfToken)) {
        throw new DomainProblemException(403, 'csrf_token_invalid');
      }
    }

    const membershipRows = await this.db
      .select({
        membershipId: tenantMemberships.id,
        roleActive: roles.isActive,
      })
      .from(tenantMemberships)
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
          eq(tenantMemberships.userId, session.userId),
          eq(tenantMemberships.status, 'ACTIVE'),
        ),
      )
      .limit(1);

    const membership = membershipRows[0];
    if (!membership || !membership.roleActive) {
      // Cross-tenant or missing membership is 404 (EJ-01).
      throw new DomainProblemException(404);
    }

    return verifiedTenantContext({
      tenantId,
      actor: {
        kind: 'member',
        userId: session.userId,
        membershipId: membership.membershipId,
      },
    });
  }
}

/**
 * Real PostgreSQL-backed `PermissionChecker` revalidating current membership
 * and role on every call (API-DM-07: never cached in TenantContext).
 */
export class DrizzleMessagingPermissionChecker implements PermissionChecker {
  constructor(private readonly db: DatabaseConnection['db']) {}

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
    );
  }

  private async check(
    reader: Pick<DatabaseConnection['db'], 'select'>,
    context: TenantContext,
    permission: PermissionKey,
  ): Promise<void> {
    const rows = await reader
      .select({
        roleId: roles.id,
        systemKey: roles.systemKey,
        roleActive: roles.isActive,
      })
      .from(tenantMemberships)
      .innerJoin(
        roles,
        and(
          eq(roles.tenantId, tenantMemberships.tenantId),
          eq(roles.id, tenantMemberships.roleId),
        ),
      )
      .where(
        and(
          eq(tenantMemberships.tenantId, context.tenantId),
          eq(tenantMemberships.id, context.actor.membershipId),
          eq(tenantMemberships.userId, context.actor.userId),
          eq(tenantMemberships.status, 'ACTIVE'),
        ),
      )
      .limit(1);

    const membership = rows[0];
    if (!membership || !membership.roleActive) {
      throw new PermissionDeniedError(permission);
    }

    // Active ADMIN system role holds all tenant permissions.
    if (membership.systemKey === 'ADMIN') {
      return;
    }

    const granted = await reader
      .select({ key: permissions.key })
      .from(rolePermissions)
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
      .where(
        and(
          eq(rolePermissions.tenantId, context.tenantId),
          eq(rolePermissions.roleId, membership.roleId),
          eq(permissions.key, permission),
        ),
      )
      .limit(1);

    if (!granted[0]) {
      throw new PermissionDeniedError(permission);
    }
  }
}

export function rethrowAsHttpProblem(error: unknown): never {
  if (error instanceof MessagingDomainError) {
    throw new DomainProblemException(error.status, error.reason);
  }
  throw error;
}
