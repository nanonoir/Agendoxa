import {
  normalizeResourceScope,
  type AuthorityDenialReason,
  type AuthorityOperationKind,
  type CustomerAuthorityResolver,
} from './authority.port.js';
import type {
  AuthorizedToolContext,
  CustomerToolExecutor,
  EnabledToolName,
  OperationContext,
  Refusal,
  RefusalCode,
  ToolExecutionOutcome,
  ToolInputs,
  ToolOutputs,
  ToolResult,
  Uuid,
} from './contracts.js';
import type { CustomerToolPorts } from './ports.js';
import { projectToolOutput, sanitizeRefusal } from './projections.js';
import {
  isEnabledToolName,
  parseToolArguments,
  parseToolProposal,
  validateOperationContext,
} from './schemas.js';

const FALLBACK_REQUEST_ID = '00000000-0000-4000-8000-000000000000';

export interface CentralizedToolExecutorOptions {
  readonly authority: CustomerAuthorityResolver;
  readonly ports: CustomerToolPorts;
}

function refused<T>(
  code: RefusalCode,
  reason: string,
  requestId: Uuid,
): ToolResult<T> {
  return {
    kind: 'refused',
    error: { code, reason, requestId },
  };
}

function mapAuthorityDenial(
  reason: AuthorityDenialReason,
  requestId: Uuid,
): Refusal {
  switch (reason) {
    case 'unauthorized_connection':
    case 'requester_not_found':
      return { code: 'unauthorized', reason, requestId };
    case 'control_superseded':
    case 'takeover_active':
      return { code: 'conflict', reason, requestId };
    case 'connection_paused':
    case 'connection_retired':
    case 'ai_disabled':
      return { code: 'forbidden', reason, requestId };
  }
}

function operationKindOf(_tool: EnabledToolName): AuthorityOperationKind {
  return 'read';
}

/**
 * Centralized tool executor (D2A, C2A–C4A):
 * validates trusted context and strict allowlist arguments, resolves current
 * authority/scope on every call with no cache, dispatches to narrow outbound
 * ports, separates technical failures from business refusals, and projects
 * customer-safe outputs by allowlist.
 */
export class CentralizedCustomerToolExecutor implements CustomerToolExecutor {
  private readonly authority: CustomerAuthorityResolver;
  private readonly ports: CustomerToolPorts;

  constructor(options: CentralizedToolExecutorOptions) {
    this.authority = options.authority;
    this.ports = options.ports;
  }

  async execute<K extends EnabledToolName>(
    name: K,
    input: unknown,
    context: OperationContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<ToolOutputs[K]>> {
    const validatedContext = validateOperationContext(context);
    if (!validatedContext.ok) {
      return refused('unauthorized', 'invalid_context', FALLBACK_REQUEST_ID);
    }
    const { requestId } = validatedContext.context;

    if (!isEnabledToolName(name)) {
      return refused('validation', 'unknown_tool', requestId);
    }
    const parsedInput = parseToolArguments(name, input);
    if (!parsedInput.ok) {
      return refused('validation', 'invalid_arguments', requestId);
    }
    if (signal?.aborted) {
      return refused('external_dependency', 'tool_execution_failed', requestId);
    }

    const authorityCheck = await this.resolveAuthority(
      validatedContext.context,
      name,
      signal,
    );
    if (authorityCheck.kind === 'refused') {
      return authorityCheck;
    }

    return this.dispatch(name, parsedInput.value, authorityCheck.value, signal);
  }

  async executeProposal(
    proposal: unknown,
    context: OperationContext,
    signal?: AbortSignal,
  ): Promise<ToolExecutionOutcome> {
    const validatedContext = validateOperationContext(context);
    if (!validatedContext.ok) {
      return {
        kind: 'refused',
        error: {
          code: 'unauthorized',
          reason: 'invalid_context',
          requestId: FALLBACK_REQUEST_ID,
        },
      };
    }
    const { requestId } = validatedContext.context;
    const parsed = parseToolProposal(proposal);
    if (!parsed.ok) {
      return {
        kind: 'refused',
        ...(parsed.tool !== undefined ? { tool: parsed.tool } : {}),
        error: {
          code: 'validation',
          reason: parsed.reason,
          requestId,
        },
      };
    }

    const { name, arguments: args } = parsed.proposal;
    const result = await this.execute(
      name,
      args,
      validatedContext.context,
      signal,
    );
    if (result.kind === 'refused') {
      return {
        kind: 'refused',
        tool: name,
        error: result.error,
      };
    }
    return {
      kind: 'ok',
      tool: name,
      value: result.value,
    } as ToolExecutionOutcome;
  }

  private async resolveAuthority(
    context: OperationContext,
    tool: EnabledToolName,
    signal?: AbortSignal,
  ): Promise<ToolResult<AuthorizedToolContext>> {
    const { requestId } = context;
    try {
      const resolution = await this.authority.resolve(
        context.customer,
        { tool, kind: operationKindOf(tool) },
        signal,
      );
      if (resolution.kind === 'unavailable') {
        return refused(
          'external_dependency',
          'authority_unavailable',
          requestId,
        );
      }
      if (resolution.kind === 'denied') {
        return {
          kind: 'refused',
          error: mapAuthorityDenial(resolution.reason, requestId),
        };
      }
      const normalizedScope = normalizeResourceScope(resolution.scope);
      if (!normalizedScope) {
        return refused('internal', 'invalid_tool_output', requestId);
      }
      return {
        kind: 'ok',
        value: Object.freeze({
          customer: context.customer,
          scope: normalizedScope,
          requestId,
          ...(context.operationId !== undefined
            ? { operationId: context.operationId }
            : {}),
        }),
      };
    } catch {
      return refused('external_dependency', 'authority_unavailable', requestId);
    }
  }

  private async dispatch<K extends EnabledToolName>(
    tool: K,
    input: ToolInputs[K],
    authorized: AuthorizedToolContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<ToolOutputs[K]>> {
    const { requestId } = authorized;
    let rawResult: ToolResult<unknown>;
    try {
      switch (tool) {
        case 'getBusinessInformation': {
          const port = this.ports.businessInformation;
          if (!port) {
            return refused(
              'external_dependency',
              'tool_unavailable',
              requestId,
            );
          }
          rawResult = await port.getBusinessInformation(authorized, signal);
          break;
        }
        case 'listServices': {
          const port = this.ports.serviceCatalog;
          if (!port) {
            return refused(
              'external_dependency',
              'tool_unavailable',
              requestId,
            );
          }
          rawResult = await port.listServices(authorized, signal);
          break;
        }
        case 'findFreeSlots': {
          const port = this.ports.availability;
          if (!port) {
            return refused(
              'external_dependency',
              'tool_unavailable',
              requestId,
            );
          }
          rawResult = await port.findFreeSlots(
            authorized,
            input as ToolInputs['findFreeSlots'],
            signal,
          );
          break;
        }
        case 'listOwnBookings': {
          const port = this.ports.ownBookings;
          if (!port) {
            return refused(
              'external_dependency',
              'tool_unavailable',
              requestId,
            );
          }
          rawResult = await port.listOwnBookings(authorized, signal);
          break;
        }
      }
    } catch {
      return refused('external_dependency', 'tool_execution_failed', requestId);
    }

    if (rawResult.kind === 'refused') {
      return {
        kind: 'refused',
        error: sanitizeRefusal(rawResult.error, requestId),
      };
    }

    const projected = projectToolOutput(tool, rawResult.value);
    if (!projected) {
      return refused('internal', 'invalid_tool_output', requestId);
    }
    return { kind: 'ok', value: projected };
  }
}
