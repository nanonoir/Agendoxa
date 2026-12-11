import { randomUUID } from 'node:crypto';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Problem, ProblemCode } from '@agendoxa/shared';
import type { Request, Response } from 'express';
import {
  AdminOnlyError,
  MembershipNotActiveError,
  PermissionDeniedError,
} from '../context/tenant-context.js';
import { ConflictReasonError } from '../errors/conflict-reason.js';
import { DependencyUnavailableError } from '../errors/dependency-unavailable.js';
import { TenantNotFoundError } from '../transactions/transaction-runner.js';
import { DomainProblemException } from './domain-problem.js';
import { IdempotencyConflictException } from './idempotency/idempotency-conflict.js';
import { RequestValidationException } from './request-validation.js';
import { SessionProblemException } from './session-problem.js';

interface Category {
  code: ProblemCode;
  title: string;
  reason?: string;
}

// Statuses with a CON-02 category of their own (API-DM-09 table).
const categories: Record<number, Category> = {
  400: { code: 'validation', title: 'The request does not match the contract' },
  401: { code: 'unauthorized', title: 'Authentication required' },
  403: { code: 'forbidden', title: 'The operation is not allowed' },
  404: { code: 'not_found', title: 'Not found' },
  409: { code: 'conflict', title: 'The current state prevents the operation' },
  422: { code: 'rule_violation', title: 'A business rule rejects the request' },
  503: {
    code: 'external_dependency',
    title: 'A required external service failed',
  },
};

// Framework 4xx statuses with a place in API-DM-09 but outside the usual one
// of their category. The HTTP status is always kept. `file_too_large` is not
// used here: it is reserved for uploaded files the application identifies.
const frameworkCategories: Record<number, Category> = {
  413: {
    code: 'validation',
    title: 'The request body is too large',
    reason: 'payload_too_large',
  },
  415: {
    code: 'validation',
    title: 'The media type is not supported',
    reason: 'unsupported_media_type',
  },
  429: { code: 'rate_limited', title: 'Too many requests' },
};

// Platform errors any module can raise, mapped by type rather than by an HTTP
// status (API-DM-09). They come from `platform/`, never from a business module.
interface PlatformMapping {
  status: number;
  category: Category;
}
const tenantNotFound: PlatformMapping = {
  status: 404,
  category: categories[404],
};
// Same answer, but not a caller defect: it is not logged like `tenantNotFound`.
const notVisible: PlatformMapping = { status: 404, category: categories[404] };
const permissionDenied: PlatformMapping = {
  status: 403,
  category: {
    code: 'forbidden',
    title: 'The operation is not allowed',
    reason: 'missing_permission',
  },
};
const adminOnly: PlatformMapping = {
  status: 403,
  category: { ...permissionDenied.category, reason: 'admin_only' },
};
const resourceBusy: PlatformMapping = {
  status: 409,
  category: {
    code: 'conflict',
    title: 'A resource is busy',
    reason: 'resource_busy',
  },
};

/** PostgreSQL `lock_not_available`, raised when `lock_timeout` expires. */
const LOCK_NOT_AVAILABLE = '55P03';
const maxCauseDepth = 10;

/**
 * Whether the error or any error in its `cause` chain carries `sqlState`.
 * Drizzle wraps the driver error, so the code is often not on the surface.
 */
function hasSqlState(exception: unknown, sqlState: string): boolean {
  const seen = new Set<unknown>();
  let current: unknown = exception;
  for (let depth = 0; depth < maxCauseDepth; depth++) {
    if (typeof current !== 'object' || current === null || seen.has(current)) {
      return false;
    }
    seen.add(current);
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (code === sqlState) return true;
    current = cause;
  }
  return false;
}

const unavailable: PlatformMapping = { status: 503, category: categories[503] };

const sqlStatePattern = /^[0-9A-Z]{5}$/;
// Node codes of a dependency that cannot be reached or dropped the connection.
const transportCodes = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
]);

/**
 * Driver and Drizzle errors quote SQL and parameter values in their message,
 * which opens the stack. A message can span lines that look like frames, so the
 * whole stack is withheld and only a category is logged: an SQLSTATE from a
 * PostgreSQL error (the one with `severity`) or an allowlisted transport code.
 */
function logDetail(exception: unknown): string | undefined {
  if (!(exception instanceof Error)) return String(exception);
  let withheld = false;
  let category: string | undefined;
  let current: unknown = exception;
  for (let depth = 0; depth < maxCauseDepth; depth++) {
    if (typeof current !== 'object' || current === null) break;
    const { code, severity, cause } = current as {
      code?: unknown;
      severity?: unknown;
      cause?: unknown;
    };
    withheld ||= 'params' in current || 'severity' in current;
    if (typeof code === 'string') {
      if (typeof severity === 'string' && sqlStatePattern.test(code)) {
        category ??= `SQLSTATE ${code}`;
      } else if (transportCodes.has(code)) {
        category ??= `transport ${code}`;
      }
    }
    current = cause;
  }
  if (!withheld && !category) return exception.stack;
  return `${exception.name}: ${category ?? 'unclassified'}, detail withheld`;
}

function platformMapping(exception: unknown): PlatformMapping | undefined {
  if (exception instanceof TenantNotFoundError) return tenantNotFound;
  if (exception instanceof ConflictReasonError) {
    return {
      status: 409,
      category: { ...categories[409], reason: exception.reason },
    };
  }
  if (exception instanceof DependencyUnavailableError) return unavailable;
  if (exception instanceof AdminOnlyError) return adminOnly;
  if (exception instanceof PermissionDeniedError) return permissionDenied;
  if (exception instanceof MembershipNotActiveError) return notVisible;
  if (hasSqlState(exception, LOCK_NOT_AVAILABLE)) return resourceBusy;
  return undefined;
}

const otherClientError: Category = {
  code: 'validation',
  title: 'The request cannot be processed',
};
const internal: Category = { code: 'internal', title: 'Unexpected error' };
const requestIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The request ID every problem carries: a well-formed incoming `X-Request-Id` is
 * echoed, anything else is replaced by a fresh UUID. Shared with the HTTP
 * middleware that answers before Nest routing (webhook raw-body capture).
 */
export function resolveRequestId(incoming: unknown): string {
  return typeof incoming === 'string' && requestIdPattern.test(incoming)
    ? incoming
    : randomUUID();
}

/**
 * Writes every error as RFC 9457 problem details (API-DM-09). It never exposes
 * stack traces, SQL or another tenant's data: unexpected errors become a
 * generic `internal` problem and are only logged.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const requestId = resolveRequestId(request.header('x-request-id'));

    const platform =
      exception instanceof HttpException
        ? undefined
        : platformMapping(exception);
    const httpStatus =
      platform?.status ??
      (exception instanceof HttpException ? exception.getStatus() : 500);
    const category =
      platform?.category ??
      categories[httpStatus] ??
      frameworkCategories[httpStatus] ??
      (httpStatus >= 400 && httpStatus < 500 ? otherClientError : internal);
    // Unlisted 5xx and other non-HTTP errors are reported as a generic 500.
    const status = category === internal ? 500 : httpStatus;
    if (category === internal) {
      this.logger.error(
        `Unhandled error for ${request.method} ${request.path} (${requestId})`,
        logDetail(exception),
      );
    } else if (platform === tenantNotFound) {
      // A defect of the caller's context, not a client mistake. Only the
      // request ID is logged: the path, the message and the exception can
      // carry the tenant ID.
      this.logger.warn(
        `No tenant to guard for a transaction (request ${requestId})`,
      );
    }

    const session =
      exception instanceof SessionProblemException
        ? exception.problem
        : undefined;
    const domain =
      exception instanceof DomainProblemException ? exception : undefined;
    const reason =
      (session && 'reason' in session ? session.reason : undefined) ??
      (exception instanceof RequestValidationException ||
      exception instanceof IdempotencyConflictException
        ? exception.reason
        : undefined) ??
      domain?.reason ??
      category.reason;
    if (session?.status === 429) {
      response.setHeader('Retry-After', session.retryAfterSeconds);
    }

    // Titles are fixed per status: an exception message is never copied, since
    // a problem carries no stack traces, SQL or secrets (API-DM-09).
    const problem: Problem = {
      type: `urn:agendoxa:problem:${category.code.replaceAll('_', '-')}`,
      title: category.title,
      status,
      code: category.code,
      ...(reason ? { reason } : {}),
      requestId,
      ...(domain?.reason === 'late_change_requires_acceptance' &&
      domain.lateChange
        ? { lateChange: domain.lateChange }
        : {}),
      ...(exception instanceof RequestValidationException
        ? { errors: exception.issues }
        : {}),
    };

    // Overrides any cache header a handler set before failing: errors are
    // never cached by shared caches. Other headers, such as an optional
    // `Retry-After` set by a rate limiter, are left untouched.
    response
      .status(problem.status)
      .setHeader('Cache-Control', 'no-store')
      .setHeader('X-Request-Id', requestId)
      .type('application/problem+json')
      .send(JSON.stringify(problem));
  }
}
