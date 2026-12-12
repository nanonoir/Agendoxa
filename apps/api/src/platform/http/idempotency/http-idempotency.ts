// PLT-01 replay covers the result produced before commit. A controller that
// composes its HTTP response after commit may persist the owner result and
// use it for recovery. The composed body is read anew on each attempt.
import { createHash } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import {
  idempotencyKeySchema,
  STAFF_ACCESS_CONFLICT_REASONS,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../context/tenant-context.js';
import { ConflictReasonError } from '../../errors/conflict-reason.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../transactions/transaction-runner.js';
import {
  RequestValidationException,
  parseRequest,
  type ValidationIssue,
} from '../request-validation.js';
import { DomainProblemException } from '../domain-problem.js';
import { SessionProblemException } from '../session-problem.js';
import {
  DrizzleIdempotencyStore,
  type IdempotencyScope,
} from './drizzle-idempotency-store.js';
import { IdempotencyConflictException } from './idempotency-conflict.js';

export const HTTP_IDEMPOTENCY = Symbol('HTTP_IDEMPOTENCY');

/** What a command answers on success: a final status and a JSON body. */
export interface IdempotentResult {
  readonly status: number;
  readonly body: unknown;
}

export interface IdempotentCommand {
  readonly context: TenantContext;
  /** Stable identifier of the command, part of the replay scope. */
  readonly operation: string;
  /** The key and target, read after `authorize` (may defer `describeRequest`). */
  readonly request: RequestIdentity;
  /** The parsed JSON body as received, before any schema. */
  readonly payload: unknown;
  /** Authority check before a transaction opens. Runs on every attempt. */
  authorize(): Promise<void>;
  /** The same check inside the guarded transaction. Runs on every attempt. */
  authorizeInScope(scope: TransactionScope): Promise<void>;
  /**
   * The effect. It receives the open scope and must neither commit nor open a
   * transaction. Final client errors are recorded with their effects undone;
   * other errors roll everything back and are retryable.
   */
  run(scope: TransactionScope): Promise<IdempotentResult>;
}

export interface RequestIdentity {
  readonly key: string;
  /** Method, route and query: where the command was addressed. */
  readonly target: string;
}

/** Exactly one valid `Idempotency-Key`, and the target the key is bound to. */
export function describeRequest(request: Request): RequestIdentity {
  const copies = request.rawHeaders.filter(
    (name, index) =>
      index % 2 === 0 && name.toLowerCase() === 'idempotency-key',
  ).length;
  if (copies > 1) {
    throw new RequestValidationException([
      {
        path: '/Idempotency-Key',
        message: 'Send exactly one Idempotency-Key header',
      },
    ]);
  }
  const key = parseRequest(
    idempotencyKeySchema,
    request.header('idempotency-key'),
    '/Idempotency-Key',
  );
  const route = (request.route as { path?: unknown } | undefined)?.path;
  return {
    key,
    target: canonicalJson([
      request.method.toUpperCase(),
      typeof route === 'string' ? route : request.path,
      request.query,
    ]),
  };
}

/** Sorted keys, so equal JSON values always give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, item]) => `${JSON.stringify(name)}:${canonicalJson(item)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Binds the key to the tenant, the target and the payload; stores no payload. */
function fingerprintOf(
  command: IdempotentCommand,
  request: RequestIdentity,
): string {
  return createHash('sha256')
    .update(
      canonicalJson([
        command.context.tenantId,
        request.target,
        command.payload ?? null,
      ]),
    )
    .digest('hex');
}

const replayableConflictReasons = new Set<string>([
  STAFF_ACCESS_CONFLICT_REASONS.roleNameTaken,
  'calendar_has_exceptions',
  'opening_in_use',
  'phone_already_registered',
  'no_active_restriction',
]);

/**
 * A client error the command decided on. Only the status, validation issues
 * or an explicitly allowlisted reason are kept.
 */
function finalProblem(
  error: unknown,
): { status: number; body: unknown } | undefined {
  if (
    error instanceof ConflictReasonError &&
    replayableConflictReasons.has(error.reason)
  ) {
    return { status: 409, body: { reason: error.reason } };
  }
  if (
    error instanceof DomainProblemException &&
    error.getStatus() === 422 &&
    error.reason === 'phone_change_not_supported'
  ) {
    return { status: 422, body: { reason: error.reason } };
  }
  if (
    !(error instanceof HttpException) ||
    error instanceof SessionProblemException ||
    error instanceof IdempotencyConflictException
  ) {
    return undefined;
  }
  const status = error.getStatus();
  if (status < 400 || status >= 500 || status === 408) return undefined;
  return {
    status,
    body: error instanceof RequestValidationException ? error.issues : null,
  };
}

function replayProblem(status: number, body: unknown): Error {
  if (
    status === 409 &&
    typeof body === 'object' &&
    body !== null &&
    'reason' in body &&
    typeof body.reason === 'string' &&
    replayableConflictReasons.has(body.reason)
  ) {
    return new ConflictReasonError(body.reason);
  }
  if (
    status === 422 &&
    typeof body === 'object' &&
    body !== null &&
    'reason' in body &&
    body.reason === 'phone_change_not_supported'
  ) {
    return new DomainProblemException(422, body.reason);
  }
  if (Array.isArray(body)) {
    return new RequestValidationException(body as ValidationIssue[]);
  }
  return new HttpException('Stored problem', status);
}

type Outcome =
  | { kind: 'result'; result: IdempotentResult }
  | { kind: 'problem'; status: number; body: unknown };

const isJson = (value: unknown): boolean => {
  try {
    return JSON.stringify(value) !== undefined || value === undefined;
  } catch {
    return false;
  }
};

export class HttpIdempotency {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly store = new DrizzleIdempotencyStore(),
  ) {}

  /**
   * Runs `command` once per scope in one transaction with its record: a retry
   * with the same key and payload gets the recorded answer without running the
   * effect again. Replays still pass both authority checks.
   */
  async execute(command: IdempotentCommand): Promise<IdempotentResult> {
    await command.authorize();
    const { context, operation, request } = command;
    const scope: IdempotencyScope = {
      tenantId: context.tenantId,
      userId: context.actor.userId,
      operation,
      key: request.key,
    };
    const fingerprint = fingerprintOf(command, request);

    const outcome = await this.transactions.runInTenant(
      context.tenantId,
      async (transaction): Promise<Outcome> => {
        await command.authorizeInScope(transaction);
        const stored = await this.store.find(transaction, scope);
        if (stored && !stored.expired) {
          if (stored.fingerprint !== fingerprint) {
            throw new IdempotencyConflictException('idempotency_key_reused');
          }
          return stored.status < 400
            ? {
                kind: 'result',
                result: { status: stored.status, body: stored.body },
              }
            : { kind: 'problem', status: stored.status, body: stored.body };
        }
        if (stored) await this.store.remove(transaction, scope);

        const outcome = await this.attempt(command, transaction);
        const [status, body] =
          outcome.kind === 'result'
            ? [outcome.result.status, outcome.result.body ?? null]
            : [outcome.status, outcome.body];
        await this.store.save(transaction, scope, fingerprint, status, body);
        return outcome;
      },
      {
        admit: async (transaction) => {
          if (!(await this.store.tryClaim(transaction, scope))) {
            throw new IdempotencyConflictException(
              'idempotency_request_in_progress',
            );
          }
        },
      },
    );

    if (outcome.kind === 'problem') {
      throw replayProblem(outcome.status, outcome.body);
    }
    return outcome.result;
  }

  private async attempt(
    command: IdempotentCommand,
    transaction: TransactionScope,
  ): Promise<Outcome> {
    await this.store.mark(transaction);
    try {
      const result = await command.run(transaction);
      if (
        !Number.isInteger(result.status) ||
        result.status < 200 ||
        result.status > 299 ||
        !isJson(result.body)
      ) {
        throw new Error('An idempotent command must answer a 2xx JSON result');
      }
      await this.store.release(transaction);
      return { kind: 'result', result };
    } catch (error) {
      const problem = finalProblem(error);
      // Everything else (5xx, `resource_busy`, bugs) rolls the whole
      // transaction back, record included, so the client can retry.
      if (!problem) throw error;
      await this.store.undo(transaction);
      return {
        kind: 'problem',
        ...problem,
      };
    }
  }
}
