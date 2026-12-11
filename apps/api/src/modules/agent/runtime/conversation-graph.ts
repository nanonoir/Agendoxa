import { createHash, randomUUID } from 'node:crypto';
import {
  END,
  START,
  StateGraph,
  type BaseCheckpointSaver,
} from '@langchain/langgraph';
import {
  instantMicros,
  type ConversationBatch,
  type RuntimeOutcome,
} from '../contracts/conversation-runtime.js';
import type { ConversationBatchExecutor } from '../conversation-runtime.facade.js';
import {
  parseToolProposal,
  type CustomerToolExecutor,
  type DraftToolOutcome,
} from '../tools/index.js';
import { resolveAgentProfile, type ResolvedProfile } from './model-profile.js';
import { ScriptedModel } from './scripted-model.js';
import {
  CONVERSATION_STATE_VERSION,
  ConversationState,
  batchFingerprint,
  conversationThreadKey,
  type ConversationUpdate,
} from './runtime-state.js';

/**
 * The owner of drafts and summaries. An id is returned only after its content
 * is confirmed stored; a replayed step must get the same id back.
 */
export interface ArtifactProducer {
  prepareDraft(
    batch: ConversationBatch,
    toolOutcome: DraftToolOutcome | null,
  ): string | null | Promise<string | null>;
  prepareSummary(
    batch: ConversationBatch,
    cause: 'invalid_response',
  ): string | null | Promise<string | null>;
}

export type ConversationControlScope = Readonly<
  Pick<
    ConversationBatch['context'],
    'tenantId' | 'connectionId' | 'conversationId' | 'controlRevision'
  >
>;

export function conversationControlScope(
  batch: ConversationBatch,
): ConversationControlScope {
  const { tenantId, connectionId, conversationId, controlRevision } =
    batch.context;
  return Object.freeze({
    tenantId,
    connectionId,
    conversationId,
    controlRevision,
  });
}

export interface GraphRuntimeOptions {
  checkpointer: BaseCheckpointSaver;
  profile: unknown;
  model?: ScriptedModel;
  tools?: CustomerToolExecutor;
  artifacts?: ArtifactProducer | null;
  control?: (scope: ConversationControlScope) => boolean;
  budgetMs?: number;
  now?: () => number;
  /** Test-only pause after a valid proposal and before tool execution. */
  interruptBeforeTool?: boolean;
}

const timeout = { route: 'failed', failureCode: 'timeout' } as const;
const fallback = { route: 'handoff', failureCode: 'invalid_response' } as const;

/** Deterministic backend operationId across replays of the same batch/step (D3A). */
export function deriveBatchOperationId(
  batch: ConversationBatch,
  step: number,
): string {
  const bytes = createHash('sha256')
    .update(
      `${batch.context.tenantId.toLowerCase()}:${batch.context.conversationId.toLowerCase()}:${batch.batchId.toLowerCase()}:${step}`,
    )
    .digest();
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** First millisecond clock tick at or after the exact contractual deadline. */
export function deadlineClockTick(deadlineAt: string): number | undefined {
  const micros = instantMicros(deadlineAt);
  if (micros === undefined) return undefined;
  return Number(micros / 1000n) + (micros % 1000n > 0n ? 1 : 0);
}

export function compileConversationGraph(
  checkpointer: BaseCheckpointSaver,
  model: ScriptedModel,
  profile: ResolvedProfile,
  now = Date.now,
) {
  const stop = (
    state: typeof ConversationState.State,
    context: Record<string, unknown> | undefined,
  ): ConversationUpdate | undefined => {
    const { cancel: signal, checkControl, deadlineMs } = context ?? {};
    if (!(signal instanceof AbortSignal))
      return { route: 'failed', failureCode: 'unavailable' };
    if (
      signal.aborted ||
      now() >=
        Math.min(
          state.deadlineMs,
          typeof deadlineMs === 'number' ? deadlineMs : Infinity,
        )
    )
      return timeout;
    try {
      if (typeof checkControl === 'function' && checkControl() !== true)
        return { route: 'superseded' };
    } catch {
      return { route: 'failed', failureCode: 'unavailable' };
    }
  };

  // Runs inside the node that decides a reply or handoff, so a checkpoint never
  // records that route before the owner confirmed the artifact write.
  const materialize = async (
    state: typeof ConversationState.State,
    context: Record<string, unknown> | undefined,
    update: ConversationUpdate,
  ): Promise<ConversationUpdate> => {
    const { artifacts, batch } = (context ?? {}) as {
      artifacts?: ArtifactProducer | null;
      batch?: ConversationBatch;
    };
    if (!artifacts || !batch) return update;
    const stopped = stop(state, context);
    if (stopped) return { ...update, ...stopped };
    try {
      const artifactId =
        update.route === 'handoff'
          ? await artifacts.prepareSummary(batch, fallback.failureCode)
          : await artifacts.prepareDraft(batch, update.toolOutcome ?? null);
      if (artifactId) return { ...update, artifactId };
    } catch {
      // Same safe route as a producer that cannot confirm the write.
    }
    return { ...update, route: 'failed', failureCode: 'unavailable' };
  };

  return new StateGraph(ConversationState)
    .addNode('interpret', async (state, runtime) => {
      const signal = runtime.context?.cancel;
      const stopped = stop(state, runtime.context);
      if (stopped) return stopped;
      if (!(signal instanceof AbortSignal))
        return { route: 'failed', failureCode: 'unavailable' };
      try {
        const turn = await model.interpret(profile, signal);
        const late = stop(state, runtime.context);
        if (late) return late;
        if (turn.kind === 'reply')
          return materialize(state, runtime.context, { route: 'reply' });
        const parsed = parseToolProposal(turn.proposal);
        return parsed.ok
          ? { route: 'tool', pendingTool: parsed.proposal }
          : materialize(state, runtime.context, fallback);
      } catch (error: unknown) {
        if (error instanceof Error && error.name === 'AbortError')
          return timeout;
        return (
          stop(state, runtime.context) ??
          materialize(state, runtime.context, fallback)
        );
      }
    })
    .addNode('tool', async (state, runtime) => {
      const stopped = stop(state, runtime.context);
      if (stopped) return stopped;
      const proposal = state.pendingTool;
      const context = runtime.context as
        | {
            cancel?: unknown;
            batch?: ConversationBatch;
            tools?: CustomerToolExecutor;
            requestId?: unknown;
          }
        | undefined;
      const signal = context?.cancel;
      const batch = context?.batch;
      const tools = context?.tools;
      const requestId = context?.requestId;
      if (
        !proposal ||
        !(signal instanceof AbortSignal) ||
        !batch ||
        !tools ||
        typeof requestId !== 'string'
      ) {
        return {
          route: 'failed',
          failureCode: 'unavailable',
          pendingTool: null,
        };
      }

      const toolCalls = state.toolCalls + 1;
      const operationId = deriveBatchOperationId(batch, state.toolCalls);
      try {
        const result = await tools.execute(
          proposal.name,
          proposal.arguments,
          { customer: batch.context, requestId, operationId },
          signal,
        );
        const late = stop(state, runtime.context);
        if (late) return { ...late, pendingTool: null };
        if (result.kind === 'ok') {
          return materialize(state, runtime.context, {
            route: 'reply',
            pendingTool: null,
            toolOutcome: {
              kind: 'ok',
              tool: proposal.name,
              value: result.value,
            } as DraftToolOutcome,
            toolCalls,
          });
        }
        if (
          result.error.reason === 'control_superseded' ||
          result.error.reason === 'takeover_active' ||
          result.error.reason === 'connection_paused' ||
          result.error.reason === 'connection_retired' ||
          result.error.reason === 'ai_disabled'
        ) {
          return { route: 'superseded', pendingTool: null, toolCalls };
        }
        if (
          result.error.code === 'external_dependency' ||
          result.error.code === 'internal' ||
          result.error.code === 'unauthorized' ||
          result.error.code === 'forbidden'
        ) {
          return {
            route: 'failed',
            failureCode: 'unavailable',
            pendingTool: null,
            toolCalls,
          };
        }
        return materialize(state, runtime.context, {
          route: 'reply',
          pendingTool: null,
          toolOutcome: {
            kind: 'refused',
            tool: proposal.name,
            code: result.error.code,
            ...(result.error.reason !== undefined
              ? { reason: result.error.reason }
              : {}),
          },
          toolCalls,
        });
      } catch (error: unknown) {
        if (error instanceof Error && error.name === 'AbortError') {
          return { ...timeout, pendingTool: null };
        }
        return (
          stop(state, runtime.context) ?? {
            route: 'failed',
            failureCode: 'unavailable',
            pendingTool: null,
            toolCalls,
          }
        );
      }
    })
    .addEdge(START, 'interpret')
    .addConditionalEdges('interpret', (state) =>
      state.route === 'tool' ? 'tool' : END,
    )
    .addEdge('tool', END)
    .compile({ checkpointer });
}

export function threadRunConfig(
  threadId: string,
  cancel: AbortSignal,
  execution?: {
    deadlineMs?: number;
    checkControl?: () => boolean;
    batch?: ConversationBatch;
    tools?: CustomerToolExecutor;
    requestId?: string;
    artifacts?: ArtifactProducer | null;
  },
) {
  // Do not abort the graph runner: let the cooperative node write a terminal
  // timeout before returning. The model and tools receive the linked signal.
  return {
    configurable: { thread_id: threadId },
    durability: 'sync' as const,
    context: { cancel, ...execution },
  };
}

export function initialConversationState(
  batch: ConversationBatch,
  deadlineMs: number,
): ConversationUpdate {
  return {
    version: CONVERSATION_STATE_VERSION,
    batchId: batch.batchId,
    fingerprint: batchFingerprint(batch),
    controlRevision: batch.context.controlRevision,
    deadlineMs,
    route: 'run',
    failureCode: '',
    pendingTool: null,
    toolOutcome: null,
    toolCalls: 0,
    artifactId: '',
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
  private readonly control: NonNullable<GraphRuntimeOptions['control']>;
  private readonly active = new Set<string>();

  constructor(private readonly options: GraphRuntimeOptions) {
    this.now = options.now ?? Date.now;
    this.control = options.control ?? (() => true);
    this.graph = compileConversationGraph(
      options.checkpointer,
      options.model ?? new ScriptedModel(),
      resolveAgentProfile(options.profile),
      this.now,
    );
  }

  execute(
    batch: ConversationBatch,
    signal?: AbortSignal,
    startedAt = this.now(),
  ): Promise<RuntimeOutcome> {
    return this.run(batch, 'new', startedAt, signal);
  }

  /**
   * Internal I3 seam. Hold the durable claim across the read and run; use the
   * persisted effective deadline, never a refreshed local budget on recovery.
   */
  resume(
    batch: ConversationBatch,
    signal?: AbortSignal,
    startedAt = this.now(),
  ): Promise<RuntimeOutcome> {
    return this.run(batch, 'resume', startedAt, signal);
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
    const metadata = tuple?.metadata as
      | (NonNullable<typeof tuple>['metadata'] & {
          agentBatchId?: unknown;
          agentRetiredBatchId?: unknown;
        })
      | undefined;
    const owner = metadata?.agentBatchId;
    const unfinished = snapshot.next.length > 0 || snapshot.tasks.length > 0;
    return {
      values,
      batchId: typeof owner === 'string' ? owner.toLowerCase() : undefined,
      exists: tuple !== undefined,
      unfinished,
      retired:
        !unfinished &&
        metadata?.source === 'update' &&
        typeof owner === 'string' &&
        metadata.agentRetiredBatchId === owner,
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
    startedAt: number,
    signal?: AbortSignal,
  ): Promise<RuntimeOutcome> {
    const deadline = deadlineClockTick(batch.deadlineAt);
    if (deadline === undefined) return failed('invalid_response');
    let deadlineMs = Math.min(
      deadline,
      startedAt + (this.options.budgetMs ?? 30_000),
    );
    const { tenantId, conversationId, controlRevision } = batch.context;
    const scope = conversationControlScope(batch);
    const checkControl = () => this.control(scope);
    const threadId = conversationThreadKey(tenantId, conversationId);
    if (this.active.has(threadId)) return failed('unavailable');
    this.active.add(threadId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const thread = await this.inspectThread(tenantId, conversationId);
      if (this.now() >= deadlineMs) return failed('timeout');
      if (thread.exists && thread.values.version !== CONVERSATION_STATE_VERSION)
        return failed('unavailable');
      if (mode === 'resume') {
        const persisted = thread.values;
        if (
          !thread.exists ||
          persisted.batchId?.toLowerCase() !== batch.batchId.toLowerCase() ||
          persisted.fingerprint !== batchFingerprint(batch) ||
          persisted.controlRevision !== controlRevision ||
          typeof persisted.deadlineMs !== 'number' ||
          !Number.isFinite(persisted.deadlineMs)
        )
          return failed('unavailable');
        deadlineMs = Math.min(deadlineMs, persisted.deadlineMs);
        if (persisted.failureCode === 'timeout') return failed('timeout');
        if (!checkControl()) return { kind: 'superseded' };
        if (this.now() >= deadlineMs) return failed('timeout');
        if (!thread.unfinished) return failed('unavailable');
      } else if (thread.unfinished) return failed('unavailable');

      const controller = new AbortController();
      const cancel = signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal;
      const remaining = deadlineMs - this.now();
      if (remaining <= 0) return failed('timeout');
      timer = setTimeout(() => controller.abort(), Math.ceil(remaining));
      const state = await this.graph.invoke(
        mode === 'new' ? initialConversationState(batch, deadlineMs) : null,
        {
          ...threadRunConfig(threadId, cancel, {
            deadlineMs,
            checkControl,
            batch,
            tools: this.options.tools,
            requestId: randomUUID(),
            artifacts: this.options.artifacts,
          }),
          ...(mode === 'new' && this.options.interruptBeforeTool
            ? { interruptBefore: ['tool'] }
            : {}),
        },
      );
      if (state.route === 'superseded' || !checkControl())
        return { kind: 'superseded' };
      if (cancel.aborted || this.now() >= deadlineMs) return failed('timeout');
      if (state.route === 'failed')
        return failed(state.failureCode || 'unavailable');
      if (state.route === 'reply' && state.artifactId)
        return {
          kind: 'reply_prepared',
          draftId: state.artifactId,
          sourceMessageIds: [...batch.context.sourceMessageIds],
        };
      if (state.route === 'handoff' && state.artifactId)
        return { kind: 'handed_off', summaryId: state.artifactId };
      return failed('unavailable');
    } catch {
      return failed('unavailable');
    } finally {
      clearTimeout(timer);
      this.active.delete(threadId);
    }
  }
}
