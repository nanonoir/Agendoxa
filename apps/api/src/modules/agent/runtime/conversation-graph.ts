import { createHash, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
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
  type SlotSelection,
  type ToolProposal,
} from '../tools/index.js';
import { sanitizeRefusal } from '../tools/projections.js';
import type { BudgetedHistory } from './history-budget.js';
import type { PreparedChange } from './booking-change-dialogue.js';
import {
  ModelNotCalled,
  type Clarification,
  type ComposeRequest,
  type HandoffRequest,
  type ModelPort,
} from './model-port.js';
import { resolveAgentProfile, type ResolvedProfile } from './model-profile.js';
import { ScriptedModel } from './scripted-model.js';
import {
  CONVERSATION_STATE_VERSION,
  ConversationState,
  MAX_CANDIDATE_SLOTS,
  MAX_TOOL_CALLS,
  applyToolOutcome,
  batchFingerprint,
  conversationThreadKey,
  discardBookingChoices,
  emptyBookingMemory,
  expireBookingMemory,
  groundingRefusal,
  isMutation,
  isUpgradableState,
  projectSlots,
  recordOperationIntent,
  slotKey,
  type BookingMemory,
  type ConversationUpdate,
} from './runtime-state.js';
import type { ReaskNotice } from './runtime-state.js';

const decisions = new Logger('AgentDecisions');

/** Reads of the tenant's catalog: they offer nothing and change no state. */
const CATALOG_READS: ReadonlySet<string> = new Set([
  'getBusinessInformation',
  'listServices',
]);

export type SummaryCause =
  | 'invalid_response'
  | 'context_unusable'
  | 'tool_failure'
  | 'booking_changes_disabled'
  | HandoffRequest;

/**
 * Seam for authorized, budgeted history. The result goes to the model and is
 * never checkpointed.
 */
export type HistoryLoader = (
  batch: ConversationBatch,
  signal: AbortSignal,
) => Promise<BudgetedHistory>;

/** Model wording plus the authorized context the backend renders it with. */
export interface ReplyDraft {
  /** Ephemeral: never included in graph state or artifact storage. */
  readonly wording?: (request: ComposeRequest) => Promise<string>;
  readonly confirmedSlot?: SlotSelection;
  readonly text?: string;
  readonly offer?: readonly SlotSelection[];
  /** `text` already names every offered slot; send it as written. */
  readonly complete?: boolean;
  /** Verified content of `text`, for the model to word instead. */
  readonly clarify?: Clarification;
  readonly notice?: 'clarify' | ReaskNotice;
  readonly context?: Extract<BudgetedHistory, { kind: 'ready' }>;
}

/**
 * The owner of drafts and summaries. An id is returned only after its content
 * is confirmed stored; a replayed step must get the same id back.
 */
export interface ArtifactProducer {
  prepareDraft(
    batch: ConversationBatch,
    toolOutcome: DraftToolOutcome | null,
    reply?: ReplyDraft,
  ): PreparedDraft | null | Promise<PreparedDraft | null>;
  prepareSummary(
    batch: ConversationBatch,
    cause: SummaryCause,
  ): string | null | Promise<string | null>;
}

type PreparedDraft =
  string | { id: string; offeredSlots: readonly SlotSelection[] };

/** True only for owner-verified persisted evidence from the current inbound
 * batch, bound to the same requester/scope and an earlier delivered offer or
 * unexpired challenge. A model proposal or draft alone is not evidence.
 * `unclear` admits nothing either: the same terms are presented again.
 * `expired` is told apart so the customer can ask for it again. */
export type BookingEvidence = (
  batch: ConversationBatch,
  action:
    | {
        kind: 'selection';
        slot: SlotSelection;
        offer: NonNullable<BookingMemory['offer']>;
      }
    | { kind: 'confirmation'; hold: NonNullable<BookingMemory['hold']> }
    | { kind: 'booking_change'; change: PreparedChange },
  signal: AbortSignal,
) => EvidenceVerdict | Promise<EvidenceVerdict>;

export type EvidenceVerdict = boolean | 'unclear' | 'expired';

export type ConversationControlScope = Readonly<
  Pick<
    ConversationBatch['context'],
    | 'tenantId'
    | 'connectionId'
    | 'conversationId'
    | 'requesterId'
    | 'controlRevision'
  >
>;

export function conversationControlScope(
  batch: ConversationBatch,
): ConversationControlScope {
  const {
    tenantId,
    connectionId,
    conversationId,
    requesterId,
    controlRevision,
  } = batch.context;
  return Object.freeze({
    tenantId,
    connectionId,
    conversationId,
    requesterId,
    controlRevision,
  });
}

/**
 * Fail-closed control check inside the run budget: only `true` enables, and a
 * throw or rejection propagates. `expired` is not a denial. A check still
 * pending at the deadline is abandoned, not cancelled.
 */
export async function askControl(
  check: () => boolean | Promise<boolean>,
  signal: AbortSignal | undefined,
  remainingMs: number,
): Promise<'enabled' | 'disabled' | 'expired'> {
  if (remainingMs <= 0 || signal?.aborted) return 'expired';
  try {
    const limit = AbortSignal.timeout(Math.ceil(remainingMs));
    const value = await bounded(
      signal ? AbortSignal.any([signal, limit]) : limit,
      check,
    );
    return value === true ? 'enabled' : 'disabled';
  } catch (error) {
    if (error === expiredWait) return 'expired';
    throw error;
  }
}

const expiredWait = Symbol('expired wait');

export async function bounded<T>(
  signal: AbortSignal,
  run: () => T | Promise<T>,
): Promise<T> {
  if (signal.aborted) throw expiredWait;
  let abort!: () => void;
  const expiry = new Promise<never>((_, reject) => {
    abort = () => reject(expiredWait);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([
      expiry,
      Promise.resolve().then(() => {
        if (signal.aborted) throw expiredWait;
        return run();
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export interface GraphRuntimeOptions {
  checkpointer: BaseCheckpointSaver;
  profile: unknown;
  model?: ModelPort;
  /** One instance per execution, for retry, budget and tenant policies. */
  modelForRun?: (batch: ConversationBatch) => ModelPort;
  /** May only lower the contractual maximum. */
  maxToolCalls?: number;
  history?: HistoryLoader;
  tools?: CustomerToolExecutor;
  artifacts?: ArtifactProducer | null;
  bookingEvidence?: BookingEvidence;
  /** Reject on technical failure; `false` means the control was withdrawn. */
  control?: (scope: ConversationControlScope) => boolean | Promise<boolean>;
  budgetMs?: number;
  now?: () => number;
  /** Test-only pause after a valid proposal and before tool execution. */
  interruptBeforeTool?: boolean;
}

const timeout = {
  route: 'failed',
  failureCode: 'timeout',
  pendingTool: null,
} as const;
const fallback = {
  route: 'handoff',
  handoffCause: 'invalid_response',
  pendingTool: null,
} as const;
const unavailable = { route: 'failed', failureCode: 'unavailable' } as const;
const SUPERSEDING_REASONS = new Set([
  'control_superseded',
  'takeover_active',
  'connection_paused',
  'connection_retired',
  'ai_disabled',
]);
const requiresBookingEvidence = isMutation;

interface RunContext {
  cancel?: unknown;
  batch?: ConversationBatch;
  tools?: CustomerToolExecutor;
  requestId?: unknown;
  artifacts?: ArtifactProducer | null;
  history?: HistoryLoader;
  bookingEvidence?: BookingEvidence;
  model?: ModelPort;
  scratch?: {
    outcome?: DraftToolOutcome;
    reply?: Omit<ReplyDraft, 'context'>;
    loaded?: Extract<BudgetedHistory, { kind: 'ready' }>;
    /** Every slot found in this run; the checkpoint keeps a bounded prefix. */
    found?: readonly SlotSelection[];
  };
}

function lacksSuccessfulToolOutcome(
  state: typeof ConversationState.State,
  scratch: RunContext['scratch'],
): boolean {
  const marker = state.toolOutcome;
  return (
    marker?.kind === 'ok' &&
    (scratch?.outcome?.kind !== 'ok' || scratch.outcome.tool !== marker.tool)
  );
}

/** Re-presents the pending action; its owner issues a fresh confirmation. */
function askAgain(
  state: typeof ConversationState.State,
  proposal: ToolProposal,
): ToolProposal | null {
  const { hold, change } = state.booking;
  const action =
    proposal.name === 'confirmHoldWithoutDeposit' && hold
      ? ({ kind: 'CONFIRM_HOLD', bookingId: hold.bookingId } as const)
      : proposal.name === 'cancelOwnBooking' ||
          proposal.name === 'rescheduleOwnBooking'
        ? change?.pending?.action
        : undefined;
  return action
    ? { name: 'prepareCustomerAction', arguments: { action } }
    : null;
}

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
  model: ModelPort,
  profile: ResolvedProfile,
  now = Date.now,
  maxToolCalls = MAX_TOOL_CALLS,
) {
  const stop = async (
    state: typeof ConversationState.State,
    context: Record<string, unknown> | undefined,
  ): Promise<ConversationUpdate | undefined> => {
    const { cancel: signal, checkControl, deadlineMs } = context ?? {};
    if (!(signal instanceof AbortSignal))
      return { route: 'failed', failureCode: 'unavailable' };
    const limit = Math.min(
      state.deadlineMs,
      typeof deadlineMs === 'number' ? deadlineMs : Infinity,
    );
    if (signal.aborted || now() >= limit) return timeout;
    if (typeof checkControl !== 'function') return;
    try {
      const answer = await askControl(
        checkControl as () => boolean | Promise<boolean>,
        signal,
        limit - now(),
      );
      if (answer === 'disabled') return { route: 'superseded' };
      if (answer === 'expired' || signal.aborted || now() >= limit)
        return timeout;
    } catch {
      return { route: 'failed', failureCode: 'unavailable' };
    }
  };

  // The artifact is confirmed by the same node that ends the run, so a finished
  // checkpoint never records a reply or handoff without its stored artifact.
  const materialize = async (
    state: typeof ConversationState.State,
    context: Record<string, unknown> | undefined,
  ): Promise<ConversationUpdate> => {
    const stopped = await stop(state, context);
    if (stopped) return stopped;
    const {
      artifacts,
      batch,
      cancel,
      scratch,
      model: runModel,
    } = (context ?? {}) as RunContext;
    // A checkpointed success marker has no payload. The owner may recover a
    // stored artifact independently; never create a generic replacement.
    if (
      state.route === 'reply' &&
      (lacksSuccessfulToolOutcome(state, scratch) ||
        (state.authored && !scratch?.reply))
    )
      return unavailable;
    if (!artifacts || !batch || !(cancel instanceof AbortSignal)) return {};
    const compose = runModel?.composeReply;
    const { serviceId, resource, startAt, stage } = state.booking;
    const wording =
      compose && scratch?.loaded
        ? async (request: ComposeRequest) => {
            // Reserve time for binding the actual presentation and dispatch.
            const remaining =
              Math.min(
                state.deadlineMs,
                (context?.deadlineMs as number | undefined) ?? state.deadlineMs,
              ) -
              now() -
              2000;
            if (remaining < 750) return '';
            const signal = AbortSignal.any([
              cancel,
              AbortSignal.timeout(Math.min(8000, Math.floor(remaining))),
            ]);
            try {
              return await bounded(signal, () => compose(request, signal));
            } catch {
              // A wording failure cannot invalidate or retry a committed command.
              return '';
            }
          }
        : undefined;
    try {
      const draft = await bounded(cancel, () =>
        state.route === 'handoff'
          ? artifacts.prepareSummary(batch, state.handoffCause)
          : artifacts.prepareDraft(
              batch,
              state.toolOutcome?.kind === 'refused'
                ? state.toolOutcome
                : (scratch?.outcome ?? null),
              ...(scratch?.reply || scratch?.loaded
                ? [
                    {
                      ...scratch.reply,
                      context: scratch.loaded,
                      ...(wording ? { wording } : {}),
                      ...(stage === 'confirmed' &&
                      serviceId &&
                      resource &&
                      startAt
                        ? { confirmedSlot: { serviceId, resource, startAt } }
                        : {}),
                    },
                  ]
                : []),
            ),
      );
      const limit =
        (context?.deadlineMs as number | undefined) ?? state.deadlineMs;
      if (cancel.aborted || now() >= Math.min(limit, state.deadlineMs))
        return timeout;
      if (typeof draft === 'string' && draft) return { artifactId: draft };
      if (draft && typeof draft === 'object' && draft.id) {
        const keys = new Set((scratch?.found ?? state.candidates).map(slotKey));
        const offered = projectSlots(draft.offeredSlots).filter((slot) =>
          keys.has(slotKey(slot)),
        );
        return {
          artifactId: draft.id,
          ...(offered.length && state.toolOutcome?.kind !== 'refused'
            ? {
                booking: {
                  ...state.booking,
                  offered,
                  offer: { batchId: batch.batchId, artifactId: draft.id },
                },
              }
            : {}),
        };
      }
    } catch (error) {
      if (error === expiredWait) return timeout;
      // Same safe route as a producer that cannot confirm the write.
    }
    return unavailable;
  };

  /** A node that ends the run also records a provider failure it saw. */
  const closing = async (
    state: typeof ConversationState.State,
    context: Record<string, unknown> | undefined,
  ): Promise<ConversationUpdate> => {
    const update = await materialize(state, context);
    const failure = (
      (context as RunContext | undefined)?.model ?? model
    ).takeFailure?.();
    return failure
      ? {
          ...update,
          providerFailure: { ...failure, at: new Date(now()).toISOString() },
        }
      : update;
  };

  const verify = (
    state: typeof ConversationState.State,
    context: RunContext,
    proposal: NonNullable<typeof state.pendingTool>,
  ) => {
    const { batch, bookingEvidence, cancel } = context;
    const { hold, offer, change } = state.booking;
    const action =
      proposal.name === 'createHold' && offer
        ? { kind: 'selection' as const, offer, slot: proposal.arguments.slot }
        : proposal.name === 'confirmHoldWithoutDeposit' && hold
          ? { kind: 'confirmation' as const, hold }
          : (proposal.name === 'cancelOwnBooking' ||
                proposal.name === 'rescheduleOwnBooking') &&
              change?.pending
            ? { kind: 'booking_change' as const, change: change.pending }
            : null;
    if (
      !batch ||
      !bookingEvidence ||
      !action ||
      !(cancel instanceof AbortSignal)
    )
      return false;
    return bounded(cancel, () => bookingEvidence(batch, action, cancel));
  };

  const next =
    <const T extends string>(routes: Partial<Record<string, T>>) =>
    (state: typeof ConversationState.State) =>
      routes[state.route] ?? END;

  return new StateGraph(ConversationState)
    .addNode('loadContext', async (state, runtime) => {
      return (
        (await stop(state, runtime.context)) ?? {
          booking: expireBookingMemory(state.booking, now()),
        }
      );
    })
    .addNode('checkControl', async (state, runtime) => {
      return (await stop(state, runtime.context)) ?? { route: 'run' as const };
    })
    .addNode('reason', async (state, runtime) => {
      const stopped = await stop(state, runtime.context);
      if (stopped) return stopped;
      const {
        cancel: signal,
        batch,
        history,
        model: runModel,
        scratch,
      } = (runtime.context ?? {}) as RunContext;
      if (!(signal instanceof AbortSignal)) return unavailable;
      if (lacksSuccessfulToolOutcome(state, scratch)) return unavailable;
      if (history && batch && !scratch?.loaded) {
        let loaded: BudgetedHistory;
        // A failed read is a technical failure, not a reason to hand off.
        try {
          loaded = await bounded(signal, () => history(batch, signal));
        } catch {
          return (await stop(state, runtime.context)) ?? unavailable;
        }
        const early = await stop(state, runtime.context);
        if (early) return early;
        if (loaded.kind === 'unusable') {
          if (loaded.reason !== 'required_history_over_budget' || !scratch)
            return { route: 'handoff', handoffCause: 'context_unusable' };
          // The customer can restate it; act on nothing meanwhile.
          scratch.reply = { notice: 'clarify' };
          return { route: 'reply', authored: true };
        }
        if (scratch) scratch.loaded = loaded;
      }
      const loaded = scratch?.loaded;
      try {
        const turn = await bounded(signal, () =>
          (runModel ?? model).interpret(profile, signal, {
            toolCalls: state.toolCalls,
            toolOutcome:
              scratch?.outcome ??
              (state.toolOutcome?.kind === 'refused'
                ? state.toolOutcome
                : null),
            booking: state.booking,
            history: loaded?.messages ?? [],
            business: loaded?.business,
            ...(loaded?.directory ? { directory: loaded.directory } : {}),
            ...(loaded?.customer ? { customer: loaded.customer } : {}),
          }),
        );
        const late = await stop(state, runtime.context);
        if (late) return late;
        if (turn.kind === 'unresolved') {
          if (state.toolCalls >= maxToolCalls) return fallback;
          const toolOutcome = {
            kind: 'refused',
            tool: turn.tool,
            code: 'not_found',
            reason: turn.reason,
          } as const;
          if (scratch) scratch.outcome = toolOutcome;
          return {
            toolOutcome,
            toolCalls: state.toolCalls + 1,
            catalogOnly: false,
          };
        }
        if (turn.kind === 'reply') {
          const known = new Set(
            (scratch?.found ?? state.candidates).map(slotKey),
          );
          const offer = turn.offer?.filter((slot) => known.has(slotKey(slot)));
          const authored = Boolean(turn.text || offer?.length);
          if (authored && scratch)
            scratch.reply = {
              ...(turn.text ? { text: turn.text } : {}),
              ...(offer?.length ? { offer } : {}),
              ...(turn.complete && offer?.length === turn.offer?.length
                ? { complete: true }
                : {}),
              ...(turn.clarify && turn.text ? { clarify: turn.clarify } : {}),
            };
          const { changing } = turn;
          const prepared = state.booking.change?.pending;
          return {
            route: 'reply',
            authored,
            ...(turn.discardPending
              ? {
                  booking: discardBookingChoices(state.booking),
                  candidates: [],
                }
              : // A question stays open only until the next answer of ours.
                changing ||
                  turn.choice ||
                  state.booking.choice ||
                  turn.preferredTime
                ? {
                    booking: {
                      ...state.booking,
                      choice: turn.choice ?? null,
                      ...(turn.preferredTime
                        ? { preferredTime: turn.preferredTime }
                        : {}),
                      ...(changing
                        ? {
                            change: {
                              ...changing,
                              manageable: changing.listed.map(({ id }) => id),
                              pending:
                                prepared && prepared.batchId === batch?.batchId
                                  ? prepared
                                  : null,
                            },
                          }
                        : {}),
                    },
                  }
                : {}),
          };
        }
        if (
          turn.kind === 'handoff' &&
          (turn.cause === 'human_requested' ||
            turn.cause === 'deletion_requested' ||
            turn.cause === 'monetary_consequence')
        )
          return {
            route: 'handoff',
            handoffCause: turn.cause,
            booking: discardBookingChoices(state.booking),
          };
        if (turn.kind !== 'proposal') return fallback;
        const parsed = parseToolProposal(turn.proposal);
        if (turn.notice && scratch) scratch.reply = { notice: turn.notice };
        return parsed.ok
          ? { route: 'tool', pendingTool: parsed.proposal }
          : fallback;
      } catch (error: unknown) {
        if (
          error === expiredWait ||
          (error instanceof Error && error.name === 'AbortError')
        )
          return timeout;
        if (error instanceof ModelNotCalled)
          return (await stop(state, runtime.context)) ?? unavailable;
        return (await stop(state, runtime.context)) ?? fallback;
      }
    })
    .addNode('validateAction', async (state, runtime) => {
      const stopped = await stop(state, runtime.context);
      if (stopped) return stopped;
      const context = (runtime.context ?? {}) as RunContext;
      const { batch } = context;
      const proposal = state.pendingTool;
      if (!proposal || !batch) return { ...unavailable, pendingTool: null };
      if (state.toolCalls >= maxToolCalls) return fallback;
      let refusal = groundingRefusal(state.booking, proposal, batch, now());
      if (!refusal && requiresBookingEvidence(proposal.name)) {
        try {
          const proof = await verify(state, context, proposal);
          decisions.log({
            event: 'agent_evidence',
            requestId: context.requestId,
            tool: proposal.name,
            proof,
            messages: batch.context.sourceMessageIds.length,
          });
          const late = await stop(state, runtime.context);
          if (late) return late;
          const again = proof === 'unclear' && askAgain(state, proposal);
          // Nothing runs on doubtful consent: show the same terms once more.
          if (again) {
            const attempts = state.booking.evidenceReasks ?? 0;
            if (attempts >= 1) {
              if (context.scratch)
                context.scratch.reply = {
                  text: 'No pudimos completar el pedido. ¿Querés que te comunique con alguien del equipo?',
                };
              return {
                route: 'reply',
                pendingTool: null,
                toolOutcome: null,
                catalogOnly: false,
                authored: true,
                booking: discardBookingChoices(state.booking),
                candidates: [],
              };
            }
            return {
              pendingTool: again,
              booking: { ...state.booking, evidenceReasks: attempts + 1 },
            };
          }
          if (proof !== true)
            refusal = {
              code: 'conflict',
              reason:
                proof === 'expired'
                  ? 'confirmation_expired'
                  : 'customer_evidence_required',
            };
          refusal ??= groundingRefusal(state.booking, proposal, batch, now());
        } catch (error) {
          return error === expiredWait ? timeout : unavailable;
        }
      }
      if (refusal)
        return {
          route: 'reply',
          pendingTool: null,
          candidates: [],
          catalogOnly: false,
          toolOutcome: { kind: 'refused', tool: proposal.name, ...refusal },
        };
      return {
        booking: recordOperationIntent(
          state.booking,
          batch,
          proposal,
          deriveBatchOperationId(batch, state.toolCalls),
        ),
      };
    })
    .addNode('executeTool', async (state, runtime) => {
      const stopped = await stop(state, runtime.context);
      if (stopped) return stopped;
      const proposal = state.pendingTool;
      const {
        cancel: signal,
        batch,
        tools,
        requestId,
        scratch,
      } = (runtime.context ?? {}) as RunContext;
      if (
        !proposal ||
        !(signal instanceof AbortSignal) ||
        !batch ||
        !tools ||
        typeof requestId !== 'string'
      ) {
        return { ...unavailable, pendingTool: null };
      }

      const toolCalls = state.toolCalls + 1;
      const operationId = deriveBatchOperationId(batch, state.toolCalls);
      try {
        const toolContext = {
          customer: batch.context,
          batchId: batch.batchId,
          requestId,
          operationId,
        };
        const execute = async () => {
          if (!requiresBookingEvidence(proposal.name)) {
            return tools.execute(
              proposal.name,
              proposal.arguments,
              toolContext,
              signal,
            );
          }
          const grounded = () =>
            groundingRefusal(
              { ...state.booking, unresolved: null },
              proposal,
              batch,
              now(),
            );
          // The proof may have been consumed by a committed attempt before this
          // checkpoint resumed. Only request recovery when proof or ground truth no longer permits a new effect.
          const current =
            !grounded() &&
            (await verify(
              state,
              (runtime.context ?? {}) as RunContext,
              proposal,
            )) === true;
          const late = await stop(state, runtime.context);
          if (late) return late;
          if (current && !grounded()) {
            return tools.execute(
              proposal.name,
              proposal.arguments,
              toolContext,
              signal,
            );
          }
          if (
            state.booking.unresolved?.operationId !== operationId ||
            !tools.recoverMutation
          )
            return { ...unavailable, pendingTool: null };
          return tools.recoverMutation(
            proposal.name,
            proposal.arguments,
            toolContext,
            signal,
          );
        };
        const result = await bounded(signal, execute);
        if (!('kind' in result)) return result;
        const refusal =
          result.kind === 'refused'
            ? sanitizeRefusal(result.error, requestId)
            : null;
        const toolOutcome =
          result.kind === 'ok'
            ? ({
                kind: 'ok',
                tool: proposal.name,
                value: result.value,
              } as DraftToolOutcome)
            : ({
                kind: 'refused',
                tool: proposal.name,
                code: refusal?.code ?? 'internal',
                reason: refusal?.reason,
              } as const);
        const booking = applyToolOutcome(
          state.booking,
          proposal,
          toolOutcome,
          operationId,
          batch.batchId,
        );
        decisions.log({
          event: 'agent_tool_result',
          requestId,
          tool: proposal.name,
          outcome: toolOutcome.kind,
          reason: refusal?.reason,
          stage: booking.stage,
        });
        if (
          toolOutcome.kind === 'ok' &&
          isMutation(proposal.name) &&
          booking.unresolved
        )
          return { ...unavailable, pendingTool: null, toolCalls };
        if (scratch) scratch.outcome = toolOutcome;
        if (
          scratch &&
          toolOutcome.kind === 'ok' &&
          toolOutcome.tool === 'findFreeSlots'
        )
          scratch.found = [
            ...(scratch.found ?? []),
            ...toolOutcome.value.items.map((item) => item.selection),
          ];
        return {
          booking,
          toolOutcome:
            toolOutcome.kind === 'ok'
              ? { kind: 'ok', tool: toolOutcome.tool }
              : toolOutcome,
          toolCalls,
          catalogOnly:
            state.catalogOnly &&
            toolOutcome.kind === 'ok' &&
            CATALOG_READS.has(toolOutcome.tool),
          ...(toolOutcome.kind === 'ok' && toolOutcome.tool === 'findFreeSlots'
            ? {
                candidates: projectSlots(
                  toolOutcome.value.items.map((item) => item.selection),
                  MAX_CANDIDATE_SLOTS,
                ),
              }
            : {}),
        };
      } catch (error: unknown) {
        if (
          error === expiredWait ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return { ...timeout, toolCalls };
        }
        return (
          (await stop(state, runtime.context)) ?? {
            ...unavailable,
            pendingTool: null,
            toolCalls,
          }
        );
      }
    })
    .addNode('updateState', async (state, runtime) => {
      const proposal = state.pendingTool;
      const outcome = state.toolOutcome;
      if (!proposal || !outcome) return { ...unavailable, pendingTool: null };
      const recorded = { pendingTool: null };
      const discarded = { ...recorded, toolOutcome: null };
      const late = await stop(state, runtime.context);
      if (late) return { ...discarded, ...late };
      if (outcome.kind === 'refused') {
        if (outcome.reason && SUPERSEDING_REASONS.has(outcome.reason))
          return { ...discarded, route: 'superseded' };
        if (
          outcome.code === 'unauthorized' ||
          outcome.code === 'forbidden' ||
          outcome.reason === 'authority_unavailable'
        )
          return { ...discarded, ...unavailable };
        if (outcome.reason === 'booking_changes_disabled') {
          return {
            ...discarded,
            route: 'handoff',
            handoffCause: outcome.reason,
          };
        }
        // BR-AGT-06: a broken tool ends with a person, not with silence.
        if (
          outcome.code === 'external_dependency' ||
          outcome.code === 'internal'
        )
          return {
            ...discarded,
            route: 'handoff',
            handoffCause: 'tool_failure',
          };
        // Nothing ran on a refused read, so the dialogue can go on from it.
        const readable =
          !isMutation(proposal.name) &&
          proposal.name !== 'prepareCustomerAction';
        return { ...recorded, route: readable ? 'run' : 'reply' };
      }
      // Only reads feed back. A command or prepared action needs the customer
      // to see it, so one batch can never both hold and confirm.
      const feedsBack =
        !isMutation(proposal.name) && proposal.name !== 'prepareCustomerAction';
      return { ...recorded, route: feedsBack ? 'run' : 'reply' };
    })
    .addNode('prepareReply', (state, runtime) =>
      closing(state, runtime.context),
    )
    .addNode('handoff', (state, runtime) => closing(state, runtime.context))
    .addEdge(START, 'loadContext')
    .addConditionalEdges('loadContext', next({ run: 'checkControl' }))
    .addConditionalEdges('checkControl', next({ run: 'reason' }))
    .addConditionalEdges(
      'reason',
      next({
        // An unresolved reference: reason again with it in view.
        run: 'checkControl',
        tool: 'validateAction',
        reply: 'prepareReply',
        handoff: 'handoff',
      }),
    )
    .addConditionalEdges(
      'validateAction',
      next({ tool: 'executeTool', reply: 'prepareReply', handoff: 'handoff' }),
    )
    .addConditionalEdges('executeTool', next({ tool: 'updateState' }))
    .addConditionalEdges(
      'updateState',
      next({ run: 'checkControl', reply: 'prepareReply', handoff: 'handoff' }),
    )
    .addEdge('prepareReply', END)
    .addEdge('handoff', END)
    .compile({ checkpointer });
}

export function threadRunConfig(
  threadId: string,
  cancel: AbortSignal,
  execution?: {
    deadlineMs?: number;
    checkControl?: () => boolean | Promise<boolean>;
    batch?: ConversationBatch;
    tools?: CustomerToolExecutor;
    requestId?: string;
    artifacts?: ArtifactProducer | null;
    history?: HistoryLoader;
    bookingEvidence?: BookingEvidence;
    model?: ModelPort;
  },
) {
  // Do not abort the graph runner: let the cooperative node write a terminal
  // timeout before returning. The model and tools receive the linked signal.
  return {
    configurable: { thread_id: threadId },
    durability: 'sync' as const,
    // Above the longest bounded path: five nodes per tool call plus the exits.
    recursionLimit: MAX_TOOL_CALLS * 5 + 10,
    context: { cancel, ...execution, scratch: {} },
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
    candidates: [],
    toolCalls: 0,
    catalogOnly: true,
    handoffCause: 'invalid_response',
    authored: false,
    providerFailure: null,
    artifactId: '',
  };
}

/** Order-independent form of dialogue memory; absent and null are alike. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item)
            .filter(([, entry]) => entry !== null && entry !== undefined)
            .sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );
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
      Math.min(options.maxToolCalls ?? MAX_TOOL_CALLS, MAX_TOOL_CALLS),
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
      startedAt + Math.min(this.options.budgetMs ?? 30_000, 30_000),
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
      if (
        thread.exists &&
        thread.values.version !== CONVERSATION_STATE_VERSION &&
        (mode === 'resume' ||
          thread.values.batchId?.toLowerCase() ===
            batch.batchId.toLowerCase() ||
          !isUpgradableState(thread))
      )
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
        const control = await askControl(
          checkControl,
          signal,
          deadlineMs - this.now(),
        );
        if (control === 'disabled') return { kind: 'superseded' };
        if (control === 'expired' || this.now() >= deadlineMs)
          return failed('timeout');
        if (!thread.unfinished) return failed('unavailable');
      } else if (thread.unfinished) return failed('unavailable');

      const controller = new AbortController();
      const cancel = signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal;
      const remaining = deadlineMs - this.now();
      if (remaining <= 0) return failed('timeout');
      timer = setTimeout(() => controller.abort(), Math.ceil(remaining));
      // A person took part since the last run: nothing offered or asked before
      // it survives. An operation still unreconciled does.
      const { booking, controlRevision: previousRevision } = thread.values;
      const interrupted = booking &&
        previousRevision &&
        previousRevision !== controlRevision && {
          booking: discardBookingChoices(booking),
        };
      const state = await this.graph.invoke(
        mode === 'new'
          ? { ...initialConversationState(batch, deadlineMs), ...interrupted }
          : null,
        {
          ...threadRunConfig(threadId, cancel, {
            deadlineMs,
            checkControl,
            batch,
            tools: this.options.tools,
            requestId: randomUUID(),
            artifacts: this.options.artifacts,
            history: this.options.history,
            bookingEvidence: this.options.bookingEvidence,
            ...(this.options.modelForRun
              ? { model: this.options.modelForRun(batch) }
              : {}),
          }),
          ...(mode === 'new' && this.options.interruptBeforeTool
            ? { interruptBefore: ['executeTool'] }
            : {}),
        },
      );
      if (state.route === 'superseded') return { kind: 'superseded' };
      const control = await askControl(
        checkControl,
        cancel,
        deadlineMs - this.now(),
      );
      if (control === 'disabled') return { kind: 'superseded' };
      if (control === 'expired') return failed('timeout');
      if (cancel.aborted || this.now() >= deadlineMs) return failed('timeout');
      if (state.route === 'failed')
        return failed(state.failureCode || 'unavailable');
      if (state.route === 'reply' && state.artifactId)
        return {
          kind: 'reply_prepared',
          draftId: state.artifactId,
          sourceMessageIds: [...batch.context.sourceMessageIds],
          // Conversation only: no tool ran beyond successful catalog reads
          // (which change nothing) and the dialogue state (offers,
          // open questions, selections) did not move, so a newer message may
          // make this reply obsolete without leaving anything unseen behind.
          ...(state.catalogOnly &&
          state.toolOutcome?.kind !== 'refused' &&
          state.booking.offer?.batchId !== batch.batchId &&
          mode === 'new' &&
          canonical(state.booking) ===
            canonical(
              interrupted
                ? interrupted.booking
                : (booking ?? emptyBookingMemory()),
            )
            ? { conversational: true as const }
            : {}),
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
