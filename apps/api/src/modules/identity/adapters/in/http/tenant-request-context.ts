import { NotFoundException } from '@nestjs/common';
import { SESSION_UNAUTHORIZED_REASONS } from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { SessionProblemException } from '../../../../../platform/http/session-problem.js';
import type { TenantMembershipReader } from '../../../application/ports.js';
import type { SessionLifecycle } from '../../../application/session-lifecycle.js';
import type { SessionHttp } from './session-http.js';

export const TENANT_REQUEST_CONTEXT = Symbol('TENANT_REQUEST_CONTEXT');

// Requests that cannot change state need neither Origin nor CSRF (API-DM-06).
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Turns a cookie session and a path tenant into a `TenantContext` for the
 * private CRM routes of any module (API-DM-06/07). The path tenant selects; it
 * never authorizes. Nothing from the session or the body crosses into the
 * context except the user ID that the store confirmed.
 */
export class TenantRequestContext {
  constructor(
    private readonly sessions: SessionLifecycle,
    private readonly http: SessionHttp,
    private readonly memberships: TenantMembershipReader,
  ) {}

  async resolve(request: Request, tenantId: string): Promise<TenantContext> {
    const mutation = !SAFE_METHODS.has(request.method.toUpperCase());
    // Refused before the session store is read, as in `DELETE /session`.
    if (mutation) this.http.assertOrigin(request);
    const token = this.http.readToken(request);
    if (token === null) throw sessionRequired();
    const session = await this.sessions.resolve(token);
    if (session.kind === 'invalid') throw sessionRequired();
    if (session.kind === 'unavailable') {
      throw new SessionProblemException({ status: 503 });
    }
    if (mutation) this.http.assertCsrf(request, session.csrfToken);
    // A failed read is a `DependencyUnavailableError`: 503, never 401 or 404.
    const context = await this.memberships.findActive(tenantId, session.userId);
    // No membership, a deactivated one and an unknown tenant look the same.
    if (!context) throw new NotFoundException();
    return context;
  }
}

const sessionRequired = () =>
  new SessionProblemException({
    status: 401,
    reason: SESSION_UNAUTHORIZED_REASONS.sessionRequired,
  });
