import type {
  CustomerToolExecutor,
  EnabledToolName,
  OperationContext,
  ToolExecutionOutcome,
  ToolResult,
} from '../../../src/modules/agent/tools/index.js';

const MUTATING = new Set([
  'createHold',
  'confirmHoldWithoutDeposit',
  'cancelOwnBooking',
  'rescheduleOwnBooking',
]);

export interface RecordedToolCall {
  readonly tool: string;
  readonly kind: 'ok' | 'refused' | 'threw';
  readonly value?: unknown;
  readonly code?: string;
  readonly reason?: string;
}

/**
 * Wraps the real executor to observe every tool the model reaches: nothing
 * here changes a result. Injected faults live in `failTools` and `afterTool`.
 */
export class RecordingToolExecutor implements CustomerToolExecutor {
  readonly calls: RecordedToolCall[] = [];
  failTools = false;
  /** Runs once after the next tool call, to model a mid-run control change. */
  afterTool: (() => Promise<void>) | null = null;
  private inner: (() => CustomerToolExecutor) | null = null;
  private resolved: CustomerToolExecutor | null = null;

  bind(factory: () => CustomerToolExecutor): void {
    this.inner = factory;
  }

  reset(): void {
    this.calls.length = 0;
    this.failTools = false;
    this.afterTool = null;
  }

  private get target(): CustomerToolExecutor {
    if (!this.inner) throw new Error('Executor is not bound');
    return (this.resolved ??= this.inner());
  }

  private async finish(): Promise<void> {
    const hook = this.afterTool;
    this.afterTool = null;
    await hook?.();
  }

  private record(tool: string, result: ToolResult<unknown>): void {
    this.calls.push(
      result.kind === 'ok'
        ? { tool, kind: 'ok', value: result.value }
        : {
            tool,
            kind: 'refused',
            code: result.error.code,
            ...(result.error.reason ? { reason: result.error.reason } : {}),
          },
    );
  }

  async execute<K extends EnabledToolName>(
    name: K,
    input: unknown,
    context: OperationContext,
    signal?: AbortSignal,
  ) {
    if (this.failTools) {
      const refused = {
        kind: 'refused' as const,
        error: {
          code: 'external_dependency' as const,
          reason: 'tool_unavailable',
          requestId: context.requestId,
        },
      };
      this.record(name, refused);
      return refused;
    }
    const result = await this.target.execute(name, input, context, signal);
    this.record(name, result);
    await this.finish();
    return result;
  }

  async executeProposal(
    proposal: unknown,
    context: OperationContext,
    signal?: AbortSignal,
  ): Promise<ToolExecutionOutcome> {
    const name = (proposal as { name?: string } | null)?.name ?? 'unknown';
    if (this.failTools) {
      const outcome: ToolExecutionOutcome = {
        kind: 'refused',
        error: {
          code: 'external_dependency',
          reason: 'tool_unavailable',
          requestId: context.requestId,
        },
      };
      this.calls.push({
        tool: name,
        kind: 'refused',
        code: outcome.error.code,
        reason: outcome.error.reason,
      });
      return outcome;
    }
    const outcome = await this.target.executeProposal(
      proposal,
      context,
      signal,
    );
    this.calls.push(
      outcome.kind === 'ok'
        ? { tool: outcome.tool, kind: 'ok', value: outcome.value }
        : {
            tool: outcome.tool ?? name,
            kind: 'refused',
            code: outcome.error.code,
            ...(outcome.error.reason ? { reason: outcome.error.reason } : {}),
          },
    );
    await this.finish();
    return outcome;
  }

  effectCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const call of this.calls)
      if (call.kind === 'ok' && MUTATING.has(call.tool))
        counts[call.tool] = (counts[call.tool] ?? 0) + 1;
    return counts;
  }
}
