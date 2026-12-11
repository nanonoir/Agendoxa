import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  acceptConversationBatch,
  type ConversationBatch,
  type RuntimeOutcome,
} from '../contracts/conversation-runtime.js';
import type { ConversationBatchExecutor } from '../conversation-runtime.facade.js';
import {
  openCheckpointResources,
  type CheckpointResources,
} from '../infrastructure/checkpoints/checkpoint-resources.js';
import { ExecutionCheckpointSaver } from '../infrastructure/checkpoints/execution-checkpoint-saver.js';
import {
  GraphConversationRuntime,
  askControl,
  conversationControlScope,
  deadlineClockTick,
  type GraphRuntimeOptions,
} from './conversation-graph.js';
import {
  CONVERSATION_STATE_VERSION,
  batchFingerprint,
  conversationThreadKey,
  isUpgradableState,
} from './runtime-state.js';

export const DURABLE_RUNTIME_OPTIONS = Symbol('DURABLE_RUNTIME_OPTIONS');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const failed = (code: 'unavailable' | 'timeout'): RuntimeOutcome => ({
  kind: 'failed',
  failure: { code },
});

export class CheckpointPurgeError extends Error {
  constructor(readonly reason: 'unauthorized' | 'invalid_context' | 'busy') {
    super(`Checkpoint purge ${reason}`);
  }
}

type PurgeContext = Pick<
  ConversationBatch['context'],
  'tenantId' | 'conversationId'
>;

export type DurableRuntimeOptions = Omit<
  GraphRuntimeOptions,
  'checkpointer' | 'control'
> & {
  connectionString?: string;
  maxConnections?: number;
  resources?: CheckpointResources;
  control: NonNullable<GraphRuntimeOptions['control']>;
  /** The batch owner may supply the original trusted batch for pending retirement. */
  resolvePendingBatch?: (
    scope: Readonly<PurgeContext & { batchId: string }>,
  ) => ConversationBatch | undefined;
  /** Provided by the owner after authorizing conversation retirement. */
  authorizePurge?: (scope: Readonly<PurgeContext>) => boolean;
};

@Injectable()
export class DurableConversationRuntime
  implements ConversationBatchExecutor, OnModuleDestroy
{
  private readonly resources: CheckpointResources;
  private readonly saver: ExecutionCheckpointSaver;
  private readonly graph: GraphConversationRuntime;
  private readonly active = new Map<string, Promise<unknown>>();
  private readonly aborts = new Set<AbortController>();
  private closing?: Promise<void>;

  constructor(
    @Inject(DURABLE_RUNTIME_OPTIONS)
    private readonly options: DurableRuntimeOptions,
  ) {
    this.resources =
      options.resources ??
      openCheckpointResources(
        options.connectionString ?? '',
        options.maxConnections,
      );
    this.saver = new ExecutionCheckpointSaver(this.resources.saver);
    this.graph = new GraphConversationRuntime({
      ...options,
      checkpointer: this.saver,
    });
  }

  execute(batch: ConversationBatch, signal?: AbortSignal) {
    return this.run(batch, false, signal);
  }

  /** Resumption never creates a new thread, including after a purge. */
  resume(batch: ConversationBatch, signal?: AbortSignal) {
    return this.run(batch, true, signal);
  }

  readThread(tenantId: string, conversationId: string) {
    return this.graph.readThread(tenantId, conversationId);
  }

  async purge(context: PurgeContext): Promise<void> {
    if (!UUID.test(context?.tenantId) || !UUID.test(context?.conversationId))
      throw new CheckpointPurgeError('invalid_context');
    const scope = {
      tenantId: context.tenantId.toLowerCase(),
      conversationId: context.conversationId.toLowerCase(),
    };
    if (this.options.authorizePurge?.(scope) !== true)
      throw new CheckpointPurgeError('unauthorized');
    const thread = conversationThreadKey(scope.tenantId, scope.conversationId);
    const work = this.acquire(thread, () =>
      this.resources.saver.deleteThread(thread),
    );
    if (!work) throw new CheckpointPurgeError('busy');
    await work;
  }

  onModuleDestroy() {
    return this.shutdown();
  }

  shutdown() {
    this.closing ??= Promise.resolve().then(async () => {
      for (const active of this.aborts) active.abort();
      await Promise.allSettled(this.active.values());
      await this.resources.close();
    });
    return this.closing;
  }

  /** Pending work that can never be resumed. Unknown state stays blocked. */
  private async isAbandoned(
    state: Awaited<
      ReturnType<GraphConversationRuntime['inspectThread']>
    >['values'],
    scope: PurgeContext,
    batchId: string,
    now: number,
    signal: AbortSignal,
    remainingMs: number,
  ): Promise<boolean> {
    const { version, deadlineMs, controlRevision, failureCode } = state;
    if (
      version !== CONVERSATION_STATE_VERSION ||
      typeof deadlineMs !== 'number' ||
      !Number.isFinite(deadlineMs) ||
      typeof controlRevision !== 'string'
    )
      return false;
    const pending = acceptConversationBatch(
      this.options.resolvePendingBatch?.({ ...scope, batchId }),
    );
    if (
      !pending.ok ||
      pending.batch.batchId.toLowerCase() !== batchId ||
      conversationThreadKey(
        pending.batch.context.tenantId,
        pending.batch.context.conversationId,
      ) !== conversationThreadKey(scope.tenantId, scope.conversationId) ||
      pending.batch.context.controlRevision !== controlRevision ||
      batchFingerprint(pending.batch) !== state.fingerprint
    )
      return false;
    if (failureCode === 'timeout' || now >= deadlineMs) return true;
    const control = await askControl(
      () => this.options.control(conversationControlScope(pending.batch)),
      signal,
      remainingMs,
    );
    return control === 'disabled';
  }

  private acquire<T>(thread: string, body: () => Promise<T>) {
    if (this.closing || this.active.has(thread)) return undefined;
    const work = Promise.resolve()
      .then(body)
      .finally(() => this.active.delete(thread));
    this.active.set(thread, work);
    return work;
  }

  private async run(
    input: ConversationBatch,
    resumeOnly: boolean,
    signal?: AbortSignal,
  ): Promise<RuntimeOutcome> {
    const now = this.options.now ?? Date.now;
    const startedAt = now();
    const accepted = acceptConversationBatch(input);
    if (!accepted.ok) return accepted.outcome;
    const batch = accepted.batch;
    const scope = conversationControlScope(batch);
    const { tenantId, conversationId } = scope;
    const deadlineMs = Math.min(
      deadlineClockTick(batch.deadlineAt) ?? startedAt,
      startedAt + Math.min(this.options.budgetMs ?? 30_000, 30_000),
    );
    const thread = conversationThreadKey(tenantId, conversationId);
    const id = batch.batchId.toLowerCase();
    const abort = new AbortController();
    const linked = signal
      ? AbortSignal.any([signal, abort.signal])
      : abort.signal;
    const exhausted = () => linked.aborted || now() >= deadlineMs;
    const work = this.acquire<RuntimeOutcome>(thread, async () => {
      this.aborts.add(abort);
      const timer = setTimeout(
        () => abort.abort(),
        Math.max(0, Math.ceil(deadlineMs - now())),
      );
      try {
        if (this.closing) abort.abort();
        return await this.saver.run(thread, id, async () => {
          if (exhausted()) return failed('timeout');
          const stored = await this.graph.inspectThread(
            tenantId,
            conversationId,
          );
          const state = stored.values;
          if (exhausted()) return failed('timeout');
          if (
            stored.exists &&
            state.version !== CONVERSATION_STATE_VERSION &&
            !isUpgradableState(stored)
          )
            return failed('unavailable');
          if (
            stored.exists &&
            (!stored.batchId ||
              !UUID.test(stored.batchId) ||
              (!stored.retired &&
                (typeof state.batchId !== 'string' ||
                  state.batchId.toLowerCase() !== stored.batchId)))
          )
            return failed('unavailable');
          const control = await askControl(
            () => this.options.control(scope),
            linked,
            deadlineMs - now(),
          );
          if (control === 'disabled') return { kind: 'superseded' };
          if (control === 'expired' || exhausted()) return failed('timeout');
          if (stored.batchId === id) {
            if (stored.retired) return { kind: 'superseded' };
            if (
              state.batchId?.toLowerCase() !== id ||
              state.fingerprint !== batchFingerprint(batch) ||
              typeof state.deadlineMs !== 'number' ||
              !Number.isFinite(state.deadlineMs)
            )
              return failed('unavailable');
            if (state.failureCode === 'timeout' || now() >= state.deadlineMs)
              return failed('timeout');
            if (stored.unfinished)
              return this.graph.resume(batch, linked, startedAt);
            // A finished checkpoint doesn't prove an artifact exists. Fail
            // without creating one; messaging owns the pending reconciliation.
            return state.route === 'superseded'
              ? { kind: 'superseded' }
              : failed('unavailable');
          }
          if (resumeOnly) return failed('unavailable');
          const alreadySeen = await this.saver.hasBatch(thread, id);
          if (exhausted()) return failed('timeout');
          if (stored.unfinished) {
            if (
              !stored.batchId ||
              !(await this.isAbandoned(
                state,
                { tenantId, conversationId },
                stored.batchId,
                now(),
                linked,
                deadlineMs - now(),
              ))
            )
              return failed('unavailable');
          }
          if (alreadySeen) return { kind: 'superseded' };
          if (exhausted()) return failed('timeout');
          if (stored.unfinished && stored.batchId) {
            // Written under the old batch so the new one isn't marked as seen.
            await this.saver.run(
              thread,
              stored.batchId,
              () => this.graph.retireThread(tenantId, conversationId),
              true,
            );
            if (exhausted()) return failed('timeout');
          }
          return this.graph.execute(batch, linked, startedAt);
        });
      } catch {
        return failed('unavailable');
      } finally {
        clearTimeout(timer);
        this.aborts.delete(abort);
      }
    });
    return work ?? failed('unavailable');
  }
}
