import {
  END,
  START,
  StateGraph,
  type BaseCheckpointSaver,
} from '@langchain/langgraph';
import type {
  ConversationBatch,
  RuntimeOutcome,
} from '../contracts/conversation-runtime.js';
import type { ConversationBatchExecutor } from '../conversation-runtime.facade.js';
import { acceptDemoProposal, demoSum } from './demo-tool.js';
import { resolveAgentProfile, type ResolvedProfile } from './model-profile.js';
import { ScriptedModel } from './scripted-model.js';
import {
  ConversationState,
  batchFingerprint,
  conversationThreadKey,
  type ConversationUpdate,
} from './runtime-state.js';

export interface ArtifactProducer {
  prepareDraft(
    batch: ConversationBatch,
    calculation: { sum: number } | null,
  ): string | null;
  prepareSummary(
    batch: ConversationBatch,
    cause: 'invalid_response',
  ): string | null;
}

export interface GraphRuntimeOptions {
  checkpointer: BaseCheckpointSaver;
  profile: unknown;
  model?: ScriptedModel;
  artifacts?: ArtifactProducer | null;
  control?: (revision: string) => boolean;
  budgetMs?: number;
  now?: () => number;
  /** Test-only pause after a valid proposal and before the demo tool. */
  interruptBeforeTool?: boolean;
}

const timeout = { route: 'failed', failureCode: 'timeout' } as const;
const fallback = { route: 'handoff', failureCode: 'invalid_response' } as const;

export function compileConversationGraph(
  checkpointer: BaseCheckpointSaver,
  model: ScriptedModel,
  profile: ResolvedProfile,
  now = Date.now,
  control = (_revision: string) => true,
) {
  const stop = (
    state: typeof ConversationState.State,
    signal: unknown,
  ): ConversationUpdate | undefined => {
    try {
      if (!control(state.controlRevision)) return { route: 'superseded' };
    } catch {
      return { route: 'failed', failureCode: 'unavailable' };
    }
    if (!(signal instanceof AbortSignal))
      return { route: 'failed', failureCode: 'unavailable' };
    if (signal.aborted || now() >= state.deadlineMs) return timeout;
  };

  return new StateGraph(ConversationState)
    .addNode('interpret', async (state, runtime) => {
      const signal = runtime.context?.cancel;
      const stopped = stop(state, signal);
      if (stopped) return stopped;
      if (!(signal instanceof AbortSignal))
        return { route: 'failed', failureCode: 'unavailable' };
      try {
        const turn = await model.interpret(profile, signal);
        const late = stop(state, signal);
        if (late) return late;
        if (turn.kind === 'reply') return { route: 'reply' };
        const args = acceptDemoProposal(turn.proposal);
        return args
          ? { route: 'tool', operands: [args.left, args.right] }
          : fallback;
      } catch (error: unknown) {
        if (error instanceof Error && error.name === 'AbortError')
          return timeout;
        return stop(state, signal) ?? fallback;
      }
    })
    .addNode('tool', (state, runtime) => {
      const stopped = stop(state, runtime.context?.cancel);
      if (stopped) return stopped;
      if (!state.operands)
        return { route: 'failed', failureCode: 'unavailable' };
      const sum = demoSum(...state.operands);
      const toolCalls = state.toolCalls + 1;
      return Number.isFinite(sum)
        ? { route: 'reply', toolSum: sum, toolCalls }
        : { ...fallback, toolCalls };
    })
    .addEdge(START, 'interpret')
    .addConditionalEdges('interpret', (state) =>
      state.route === 'tool' ? 'tool' : END,
    )
    .addEdge('tool', END)
    .compile({ checkpointer });
}

export function threadRunConfig(threadId: string, cancel: AbortSignal) {
  // Do not abort the graph runner: let the cooperative node write a terminal
  // timeout before returning. The model receives the linked signal explicitly.
  return {
    configurable: { thread_id: threadId },
    durability: 'sync' as const,
    context: { cancel },
  };
}

export function initialConversationState(
  batch: ConversationBatch,
  deadlineMs: number,
): ConversationUpdate {
  return {
    version: 1,
    batchId: batch.batchId,
    fingerprint: batchFingerprint(batch),
    controlRevision: batch.context.controlRevision,
    deadlineMs,
    route: 'run',
    failureCode: '',
    operands: null,
    toolSum: null,
    toolCalls: 0,
  };
}

function failed(
  code: 'timeout' | 'unavailable' | 'invalid_response',
): RuntimeOutcome {
  return { kind: 'failed', failure: { code } };
}

export class GraphConversationRuntime implements ConversationBatchExecutor {
  private readonly graph: ReturnType<typeof compileConversationGraph>;
  private readonly now: () => number;
  private readonly control: (revision: string) => boolean;
  private readonly active = new Set<string>();

  constructor(private readonly options: GraphRuntimeOptions) {
    this.now = options.now ?? Date.now;
    this.control = options.control ?? (() => true);
    this.graph = compileConversationGraph(
      options.checkpointer,
      options.model ?? new ScriptedModel(),
      resolveAgentProfile(options.profile),
      this.now,
      this.control,
    );
  }

  execute(
    batch: ConversationBatch,
    signal?: AbortSignal,
  ): Promise<RuntimeOutcome> {
    return this.run(batch, 'new', signal);
  }

  /**
   * Internal I3 seam. Hold the durable claim across the read and run; use the
   * persisted effective deadline, never a refreshed local budget on recovery.
   */
  resume(
    batch: ConversationBatch,
    signal?: AbortSignal,
  ): Promise<RuntimeOutcome> {
    return this.run(batch, 'resume', signal);
  }

  readThread(tenantId: string, conversationId: string) {
    return this.graph.getState({
      configurable: {
        thread_id: conversationThreadKey(tenantId, conversationId),
      },
    });
  }

  /**
   * An empty `next` is not terminal: writes saved before a failed checkpoint
   * leave completed tasks that `invoke(null)` still has to commit. An input
   * checkpoint keeps its batch in `__start__`, while the other channels may
   * still describe the previous one.
   */
  async inspectThread(tenantId: string, conversationId: string) {
    const tuple = await this.options.checkpointer.getTuple({
      configurable: {
        thread_id: conversationThreadKey(tenantId, conversationId),
      },
    });
    const snapshot = await this.readThread(tenantId, conversationId);
    const input =
      tuple?.metadata?.source === 'input'
        ? tuple.checkpoint.channel_values['__start__']
        : undefined;
    const values = (input ?? snapshot.values) as Partial<
      typeof ConversationState.State
    >;
    // The durable saver marks the batch that wrote each checkpoint.
    const owner = (tuple?.metadata as { agentBatchId?: string } | undefined)
      ?.agentBatchId;
    return {
      values,
      batchId: (owner ?? values.batchId)?.toLowerCase(),
      unfinished: snapshot.next.length > 0 || snapshot.tasks.length > 0,
    };
  }

  /**
   * Ends scheduled work without running any node. The caller holds the claim
   * and the write scope of the retired batch.
   */
  async retireThread(tenantId: string, conversationId: string): Promise<void> {
    const config = {
      configurable: {
        thread_id: conversationThreadKey(tenantId, conversationId),
      },
    };
    // Committing saved writes can schedule one successor: allow a second pass.
    for (let pass = 0; pass < 2; pass += 1) {
      await this.graph.updateState(config, null, END);
      const thread = await this.inspectThread(tenantId, conversationId);
      if (!thread.unfinished) return;
    }
    throw new Error('Checkpoint retirement incomplete');
  }

  private async run(
    batch: ConversationBatch,
    mode: 'new' | 'resume',
    signal?: AbortSignal,
  ): Promise<RuntimeOutcome> {
    const { tenantId, conversationId, controlRevision } = batch.context;
    const threadId = conversationThreadKey(tenantId, conversationId);
    if (this.active.has(threadId)) return failed('unavailable');
    this.active.add(threadId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const thread = await this.inspectThread(tenantId, conversationId);
      let deadlineMs = Math.min(
        Date.parse(batch.deadlineAt),
        this.now() + (this.options.budgetMs ?? 30_000),
      );
      if (mode === 'resume') {
        const persisted = thread.values;
        if (
          persisted.version !== 1 ||
          persisted.batchId?.toLowerCase() !== batch.batchId.toLowerCase() ||
          persisted.fingerprint !== batchFingerprint(batch) ||
          persisted.controlRevision !== controlRevision ||
          typeof persisted.deadlineMs !== 'number' ||
          !Number.isFinite(persisted.deadlineMs)
        )
          return failed('unavailable');
        deadlineMs = persisted.deadlineMs;
        if (persisted.failureCode === 'timeout') return failed('timeout');
        if (!this.control(controlRevision)) return { kind: 'superseded' };
        if (this.now() >= deadlineMs) return failed('timeout');
        if (!thread.unfinished) return failed('unavailable');
      } else if (thread.unfinished) return failed('unavailable');

      const controller = new AbortController();
      const cancel = signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal;
      const remaining = deadlineMs - this.now();
      if (remaining <= 0) {
        if (mode === 'resume') return failed('timeout');
        controller.abort();
      } else timer = setTimeout(() => controller.abort(), remaining);
      const state = await this.graph.invoke(
        mode === 'new' ? initialConversationState(batch, deadlineMs) : null,
        {
          ...threadRunConfig(threadId, cancel),
          ...(mode === 'new' && this.options.interruptBeforeTool
            ? { interruptBefore: ['tool'] }
            : {}),
        },
      );
      if (state.route === 'superseded' || !this.control(controlRevision))
        return { kind: 'superseded' };
      if (cancel.aborted || this.now() >= deadlineMs) return failed('timeout');
      if (state.route === 'failed')
        return failed(state.failureCode || 'unavailable');
      if (state.route === 'reply') {
        const calculation =
          state.toolSum === null ? null : { sum: state.toolSum };
        const draftId = this.options.artifacts?.prepareDraft(
          batch,
          calculation,
        );
        if (draftId)
          return {
            kind: 'reply_prepared',
            draftId,
            sourceMessageIds: [...batch.context.sourceMessageIds],
          };
      }
      if (state.route === 'handoff') {
        const summaryId = this.options.artifacts?.prepareSummary(
          batch,
          fallback.failureCode,
        );
        if (summaryId) return { kind: 'handed_off', summaryId };
      }
      return failed('unavailable');
    } catch {
      return failed('unavailable');
    } finally {
      clearTimeout(timer);
      this.active.delete(threadId);
    }
  }
}
