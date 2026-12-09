import { createHash, timingSafeEqual } from 'node:crypto';
import {
  selectSessionCookie,
  SESSION_ABSOLUTE_LIFETIME_SECONDS,
  SESSION_COOKIE_PROFILES,
  SESSION_FORBIDDEN_REASONS,
  type SessionCookieProfile,
} from '@agendoxa/shared';
import type { Request } from 'express';
import { RequestValidationException } from '../../../../../platform/http/request-validation.js';
import { SessionProblemException } from '../../../../../platform/http/session-problem.js';
import type { Clock } from '../../../application/ports.js';

/** Deployment settings of the session routes. There is no default. */
export interface SessionHttpConfig {
  /** Exact public origin of the installation, such as `https://host`. */
  publicOrigin: string;
  cookieProfile: SessionCookieProfile;
}

/** The part of a shared Zod schema that session bodies rely on. */
interface BodySchema<T> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: {
          issues: readonly {
            code: string;
            path: readonly PropertyKey[];
            message: string;
          }[];
        };
      };
}

/**
 * Validates a JSON body without echoing what the client sent: Zod names the
 * unknown keys in its message, and a key can be a pasted secret.
 */
export function parseSessionBody<T>(
  schema: BodySchema<T>,
  request: Request,
): T {
  if (!request.is('application/json')) {
    throw new RequestValidationException([
      { path: '', message: 'Expected a JSON body' },
    ]);
  }
  const result = schema.safeParse(request.body);
  if (result.success) return result.data;
  throw new RequestValidationException(
    result.error.issues.map(({ code, path, message }) => ({
      path: ['', ...path.map(String)].join('/'),
      message:
        code === 'unrecognized_keys'
          ? 'Unknown fields are not allowed'
          : message,
    })),
  );
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Cookie, Origin and CSRF rules of one installation (API-DM-06). */
export class SessionHttp {
  constructor(
    private readonly config: SessionHttpConfig,
    private readonly clock: Clock,
  ) {
    const { publicOrigin, cookieProfile } = config;
    if (!Object.hasOwn(SESSION_COOKIE_PROFILES, cookieProfile)) {
      throw new RangeError('identity http.cookieProfile is unknown');
    }
    if (
      !URL.canParse(publicOrigin) ||
      new URL(publicOrigin).origin !== publicOrigin ||
      new URL(publicOrigin).protocol !== `${cookieProfile}:`
    ) {
      throw new RangeError(
        'identity http.publicOrigin must be an exact origin of the cookie profile',
      );
    }
  }

  /** Forwarded headers never take part in this comparison. */
  assertOrigin(request: Request): void {
    if (request.headers.origin !== this.config.publicOrigin) {
      throw new SessionProblemException({
        status: 403,
        reason: SESSION_FORBIDDEN_REASONS.originNotAllowed,
      });
    }
  }

  /** Both sides are hashed so the comparison has no early exit. */
  assertCsrf(request: Request, expected: string): void {
    const presented = request.headers['x-csrf-token'];
    const matches = timingSafeEqual(
      digest(typeof presented === 'string' ? presented : ''),
      digest(expected),
    );
    if (!matches) {
      throw new SessionProblemException({
        status: 403,
        reason: SESSION_FORBIDDEN_REASONS.csrfTokenInvalid,
      });
    }
  }

  /** Only the selected name, and only when it arrives exactly once. */
  readToken(request: Request): string | null {
    const prefix = `${SESSION_COOKIE_PROFILES[this.config.cookieProfile].name}=`;
    const found = (request.headers.cookie ?? '')
      .split(';')
      .map((pair) => pair.trim())
      .filter((pair) => pair.startsWith(prefix));
    return found.length === 1 ? found[0].slice(prefix.length) : null;
  }

  isExpired(expiresAt: Date): boolean {
    return expiresAt.getTime() <= this.clock.now().getTime();
  }

  /** Whole seconds left, from zero to the absolute lifetime. */
  maxAgeUntil(expiresAt: Date): number {
    const left = expiresAt.getTime() - this.clock.now().getTime();
    const seconds = Math.max(Math.floor(left / 1000), 0);
    return Math.min(seconds, SESSION_ABSOLUTE_LIFETIME_SECONDS);
  }

  /** `maxAgeSeconds` 0 with an empty token clears the cookie. */
  cookie(token: string, maxAgeSeconds: number): string {
    const cookie = selectSessionCookie(
      this.config.cookieProfile,
      maxAgeSeconds,
    );
    return [
      `${cookie.name}=${token}`,
      'HttpOnly',
      ...(cookie.secure ? ['Secure'] : []),
      `SameSite=${cookie.sameSite}`,
      `Path=${cookie.path}`,
      `Max-Age=${cookie.maxAgeSeconds}`,
    ].join('; ');
  }
}
