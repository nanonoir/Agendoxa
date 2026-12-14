import { createHash } from 'node:crypto';
import {
  normalizeResourceScope,
  type AuthorityDenialReason,
  type AuthorityOperationKind,
  type CustomerAuthorityResolver,
} from './authority.port.js';
import type {
  AuthorizedToolContext,
  CustomerContext,
  CustomerToolExecutor,
  EnabledToolName,
  MutatingToolName,
  OperationAdmissionIdentity,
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

const MUTATING_TOOLS = new Set<MutatingToolName>([
  'createHold',
  'confirmHoldWithoutDeposit',
  'cancelOwnBooking',
  'rescheduleOwnBooking',
]);

const RECOVERY_ELIGIBLE_DENIALS = new Set<AuthorityDenialReason>([
  'takeover_active',
  'control_superseded',
  'connection_paused',
  'ai_disabled',
]);

export interface CentralizedToolExecutorOptions {
  readonly authority: CustomerAuthorityResolver;
  readonly ports: CustomerToolPorts;
}

function refused<T>(
  code: RefusalCode,
  reason: string,
  requestId: Uuid,
): ToolResult<T> {
  return { kind: 'refused', error: { code, reason, requestId } };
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

function isMutatingTool(tool: EnabledToolName): tool is MutatingToolName {
  return MUTATING_TOOLS.has(tool as MutatingToolName);
}

function operationKindOf(tool: EnabledToolName): AuthorityOperationKind {
  if (tool === 'prepareCustomerAction') return 'prepare';
  return isMutatingTool(tool) ? 'mutation' : 'read';
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object' && value !== null) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry);
      }
    }
    return sorted;
  }
  return value;
}

/** Stable SHA-256 fingerprint for D3A operation identity conflict checks. */
export function computeOperationFingerprint(
  customer: CustomerContext,
  tool: MutatingToolName,
  input: unknown,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        customer.tenantId.toLowerCase(),
        customer.connectionId.toLowerCase(),
        customer.requesterId.toLowerCase(),
        tool,
        canonicalize(input),
      ]),
    )
    .digest('hex');
}

/**
 * Centralized tool executor (D2A, D3A, C2A–C4A):
 * validates trusted context and strict allowlist arguments, resolves current
 * authority/scope on every call with no cache, recovers previously admitted
 * operations by stable operationId before blocking on takeover, dispatches to
 * narrow outbound ports, and projects customer-safe outputs by allowlist.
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
    const opContext = validatedContext.context;
    const { requestId } = opContext;

    if (!isEnabledToolName(name)) {
      return refused('validation', 'unknown_tool', requestId);
    }
    const parsedInput = parseToolArguments(name, input);
    if (!parsedInput.ok) {
      return refused('validation', 'invalid_arguments', requestId);
    }
    if (isMutatingTool(name) && !opContext.operationId) {
      return refused('unauthorized', 'invalid_context', requestId);
    }
    if (signal?.aborted) {
      return refused('external_dependency', 'tool_execution_failed', requestId);
    }

    const kind = operationKindOf(name);
    let resolution;
    try {
      resolution = await this.authority.resolve(
        opContext.customer,
        { tool: name, kind },
        signal,
      );
    } catch {
      return refused('external_dependency', 'authority_unavailable', requestId);
    }

    if (resolution.kind === 'unavailable') {
      return refused('external_dependency', 'authority_unavailable', requestId);
    }

    if (isMutatingTool(name)) {
      const operationId = opContext.operationId as Uuid;
      const inputFingerprint = computeOperationFingerprint(
        opContext.customer,
        name,
        parsedInput.value,
      );

      if (
        resolution.kind === 'denied' &&
        !RECOVERY_ELIGIBLE_DENIALS.has(resolution.reason)
      ) {
        return {
          kind: 'refused',
          error: mapAuthorityDenial(resolution.reason, requestId),
        };
      }

      const recovered = await this.tryRecoverOperation(
        opContext,
        name,
        { operationId, inputFingerprint },
        signal,
      );
      if (recovered !== null) {
        return recovered as ToolResult<ToolOutputs[K]>;
      }

      if (resolution.kind === 'denied') {
        return {
          kind: 'refused',
          error: mapAuthorityDenial(resolution.reason, requestId),
        };
      }
      if (!resolution.canAdmitNewMutations) {
        return refused('conflict', 'takeover_active', requestId);
      }
      if (opContext.recoveryOnly) {
        return refused('conflict', 'customer_evidence_required', requestId);
      }
      const scope = normalizeResourceScope(resolution.scope);
      if (!scope) {
        return refused('internal', 'invalid_tool_output', requestId);
      }
      const authorized: AuthorizedToolContext = Object.freeze({
        customer: opContext.customer,
        ...(opContext.batchId !== undefined
          ? { batchId: opContext.batchId }
          : {}),
        scope,
        requestId,
        operationId,
      });
      return this.dispatchMutation(
        name,
        parsedInput.value,
        authorized,
        { operationId, inputFingerprint },
        signal,
      ) as Promise<ToolResult<ToolOutputs[K]>>;
    }

    if (resolution.kind === 'denied') {
      return {
        kind: 'refused',
        error: mapAuthorityDenial(resolution.reason, requestId),
      };
    }
    if (kind === 'prepare' && !resolution.canAdmitNewMutations) {
      return refused('conflict', 'takeover_active', requestId);
    }
    const scope = normalizeResourceScope(resolution.scope);
    if (!scope) {
      return refused('internal', 'invalid_tool_output', requestId);
    }
    const authorized: AuthorizedToolContext = Object.freeze({
      customer: opContext.customer,
      // Preparation records what was asked against the batch that asked.
      ...(opContext.batchId !== undefined
        ? { batchId: opContext.batchId }
        : {}),
      scope,
      requestId,
      ...(opContext.operationId !== undefined
        ? { operationId: opContext.operationId }
        : {}),
    });
    return this.dispatchReadOrPrepare(
      name,
      parsedInput.value,
      authorized,
      signal,
    );
  }

  recoverMutation<K extends MutatingToolName>(
    name: K,
    input: unknown,
    context: OperationContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<ToolOutputs[K]>> {
    return this.execute(
      name,
      input,
      { ...context, recoveryOnly: true },
      signal,
    );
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
        error: { code: 'validation', reason: parsed.reason, requestId },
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
      return { kind: 'refused', tool: name, error: result.error };
    }
    return {
      kind: 'ok',
      tool: name,
      value: result.value,
    } as ToolExecutionOutcome;
  }

  private async tryRecoverOperation<K extends MutatingToolName>(
    context: OperationContext,
    tool: K,
    identity: OperationAdmissionIdentity,
    signal?: AbortSignal,
  ): Promise<ToolResult<ToolOutputs[K]> | null> {
    const recovery = this.ports.operationRecovery;
    const { requestId } = context;
    if (!recovery)
      return refused('external_dependency', 'tool_unavailable', requestId);

    try {
      const lookup = await recovery.lookup(
        context,
        tool,
        identity.operationId,
        signal,
      );
      if (lookup.kind === 'none') return null;
      if (lookup.kind === 'operation_id_conflict')
        return refused('conflict', lookup.kind, requestId);
      if (lookup.kind === 'retention_expired') {
        return refused('conflict', 'reconciliation_required', requestId);
      }
      if (lookup.inputFingerprint !== identity.inputFingerprint) {
        return refused('conflict', 'operation_id_conflict', requestId);
      }
      if (lookup.kind === 'recorded') {
        return this.finalizeResult(tool, lookup.result, requestId);
      }
      const reconciled = await recovery.reconcile(
        context,
        tool,
        identity.operationId,
        identity.inputFingerprint,
        signal,
      );
      if (reconciled.kind === 'resolved') {
        return this.finalizeResult(tool, reconciled.result, requestId);
      }
      return refused('conflict', 'reconciliation_required', requestId);
    } catch {
      return refused('external_dependency', 'tool_execution_failed', requestId);
    }
  }

  private async dispatchReadOrPrepare<K extends EnabledToolName>(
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
        case 'prepareCustomerAction': {
          const port = this.ports.actionPreparation;
          if (!port) {
            return refused(
              'external_dependency',
              'tool_unavailable',
              requestId,
            );
          }
          rawResult = await port.prepareCustomerAction(
            authorized,
            input as ToolInputs['prepareCustomerAction'],
            signal,
          );
          break;
        }
        default:
          return refused('internal', 'invalid_tool_output', requestId);
      }
    } catch {
      return refused('external_dependency', 'tool_execution_failed', requestId);
    }
    return this.finalizeResult(tool, rawResult, requestId);
  }

  private async dispatchMutation(
    tool: MutatingToolName,
    input: unknown,
    authorized: AuthorizedToolContext,
    identity: OperationAdmissionIdentity,
    signal?: AbortSignal,
  ): Promise<ToolResult<ToolOutputs[MutatingToolName]>> {
    const { requestId } = authorized;
    const mutations = this.ports.bookingMutations;
    let rawResult: ToolResult<unknown>;
    try {
      switch (tool) {
        case 'createHold': {
          if (!mutations?.createHold) {
            return refused(
              'external_dependency',
              'tool_unavailable',
              requestId,
            );
          }
          rawResult = await mutations.createHold(
            authorized,
            input as ToolInputs['createHold'],
            identity,
            signal,
          );
          break;
        }
        case 'confirmHoldWithoutDeposit': {
          if (!mutations?.confirmHoldWithoutDeposit) {
            return refused(
              'external_dependency',
              'tool_unavailable',
              requestId,
            );
          }
          rawResult = await mutations.confirmHoldWithoutDeposit(
            authorized,
            input as ToolInputs['confirmHoldWithoutDeposit'],
            identity,
            signal,
          );
          break;
        }
        case 'cancelOwnBooking': {
          if (!mutations?.cancelOwnBooking) {
            return refused(
              'external_dependency',
              'tool_unavailable',
              requestId,
            );
          }
          rawResult = await mutations.cancelOwnBooking(
            authorized,
            input as ToolInputs['cancelOwnBooking'],
            identity,
            signal,
          );
          break;
        }
        case 'rescheduleOwnBooking': {
          if (!mutations?.rescheduleOwnBooking) {
            return refused(
              'external_dependency',
              'tool_unavailable',
              requestId,
            );
          }
          rawResult = await mutations.rescheduleOwnBooking(
            authorized,
            input as ToolInputs['rescheduleOwnBooking'],
            identity,
            signal,
          );
          break;
        }
      }
    } catch {
      return refused('external_dependency', 'tool_execution_failed', requestId);
    }
    return this.finalizeResult(tool, rawResult, requestId);
  }

  private finalizeResult<K extends EnabledToolName>(
    tool: K,
    rawResult: ToolResult<unknown>,
    requestId: Uuid,
  ): ToolResult<ToolOutputs[K]> {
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
