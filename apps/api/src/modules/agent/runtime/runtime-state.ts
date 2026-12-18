import { createHash } from 'node:crypto';
import { StateSchema } from '@langchain/langgraph';
import { z } from 'zod';
import type { ConversationBatch } from '../contracts/conversation-runtime.js';
import type {
  DraftToolOutcome,
  EnabledToolName,
  Instant,
  LocalDate,
  MutatingToolName,
  RefusalCode,
  ResourceSelection,
  SlotSelection,
  ToolProposal,
  Uuid,
} from '../tools/contracts.js';
import { computeOperationFingerprint } from '../tools/customer-tool-executor.js';
import {
  changeDialogueRefusal,
  recordChangeDialogue,
  type ChangeDialogue,
} from './booking-change-dialogue.js';

export const CONVERSATION_STATE_VERSION = 3 as const;

/** Wording fallback only. Authorization never reads this text. */
export const CONFIRMATION_PROMPT = '¿Lo confirmamos?';

/** Audio, images or files: not read in the MVP. */
export const UNREADABLE =
  'Por ahora no puedo escuchar audios ni ver archivos, ¿me lo escribís?';

/** Why the backend asks a confirmation again without being asked to. */
export type ReaskNotice = 'unreadable' | 'confirm_again';

/** What the provider said when a model call failed. No customer data. */
export interface ProviderFailure {
  readonly code: string;
  readonly retryAfterMs: number | null;
}

/** Sequential tool invocations per execution, replays included. */
export const MAX_TOOL_CALLS = 8;
export const MAX_OFFERED_SLOTS = 5;
/** Found slots a reply may choose its offer from, within one run. */
export const MAX_CANDIDATE_SLOTS = 60;

export interface PendingHold {
  readonly batchId: Uuid;
  readonly bookingId: Uuid;
  readonly confirmationId: Uuid;
  readonly expiresAt: Instant;
  readonly payment: 'NOT_REQUIRED' | 'PERSONNEL_REQUIRED';
}

/** A mutation that may have been admitted and has no definite result yet. */
export interface UnresolvedOperation {
  readonly tool: MutatingToolName;
  readonly operationId: Uuid;
  readonly inputFingerprint: string;
}

/** A search waiting for the customer to say which service or professional. */
export interface PendingChoice {
  readonly kind: 'service' | 'professional';
  /** The options asked about, in the order they were listed. */
  readonly ids: readonly Uuid[];
  readonly search: {
    /** Null while the service is the question. */
    readonly serviceId: Uuid | null;
    /** Null for anyone, or while the professional is the question. */
    readonly resourceId: Uuid | null;
    readonly from: LocalDate;
    readonly to: LocalDate;
    readonly part: 'mañana' | 'tarde' | 'noche' | null;
    readonly time: string | null;
  };
}

/**
 * Structured dialogue state carried across batches. Backend-derived from
 * validated proposals and port results only, never from model or customer text.
 * Every reference is revalidated by its owner before it has an effect.
 */
export interface BookingMemory {
  readonly evidenceReasks?: number;
  readonly preferredTime?: string;
  readonly intent: 'none' | 'book';
  readonly stage:
    | 'idle'
    | 'choosing_slot'
    | 'awaiting_confirmation'
    | 'hold_expired'
    | 'confirmed';
  readonly serviceId: Uuid | null;
  readonly resource: ResourceSelection | null;
  readonly date: LocalDate | null;
  readonly startAt: Instant | null;
  readonly attendeeName: string | null;
  readonly offered: readonly SlotSelection[];
  readonly offer: { readonly batchId: Uuid; readonly artifactId: Uuid } | null;
  readonly hold: PendingHold | null;
  readonly change?: ChangeDialogue;
  readonly choice?: PendingChoice | null;
  readonly unresolved: UnresolvedOperation | null;
}

const noChange: ChangeDialogue = { manageable: [], pending: null };

export function emptyBookingMemory(): BookingMemory {
  return {
    intent: 'none',
    stage: 'idle',
    serviceId: null,
    resource: null,
    date: null,
    startAt: null,
    attendeeName: null,
    offered: [],
    offer: null,
    hold: null,
    change: noChange,
    unresolved: null,
  };
}

/** Declined or abandoned choices. An uncertain operation always survives. */
export function discardBookingChoices(memory: BookingMemory): BookingMemory {
  return { ...emptyBookingMemory(), unresolved: memory.unresolved };
}

export function expireBookingMemory(
  memory: BookingMemory,
  nowMs: number,
): BookingMemory {
  if (!memory.hold || Date.parse(memory.hold.expiresAt) > nowMs) return memory;
  return { ...memory, hold: null, stage: 'hold_expired' };
}

export function isMutation(tool: EnabledToolName): tool is MutatingToolName {
  return (
    tool === 'createHold' ||
    tool === 'confirmHoldWithoutDeposit' ||
    tool === 'cancelOwnBooking' ||
    tool === 'rescheduleOwnBooking'
  );
}

export function slotKey({
  serviceId,
  resource,
  startAt,
}: SlotSelection): string {
  const resourceId = resource.mode === 'SPECIFIC' ? resource.resourceId : '';
  return `${serviceId}:${resource.mode}:${resourceId}:${startAt}`.toLowerCase();
}

/** Booking commands must be backed by what this conversation actually saw. */
export function groundingRefusal(
  memory: BookingMemory,
  proposal: ToolProposal,
  batch: ConversationBatch,
  nowMs: number,
): { code: RefusalCode; reason: string } | null {
  if (isMutation(proposal.name) && memory.unresolved)
    return { code: 'conflict', reason: 'reconciliation_required' };
  const changeRefusal = changeDialogueRefusal(
    memory.change ?? noChange,
    proposal,
    batch,
  );
  if (changeRefusal || !isMutation(proposal.name)) return changeRefusal;
  if (proposal.name === 'createHold') {
    const wanted = slotKey(proposal.arguments.slot);
    return memory.offer &&
      memory.offer.batchId !== batch.batchId &&
      memory.offered.some((slot) => slotKey(slot) === wanted)
      ? null
      : { code: 'conflict', reason: 'option_not_offered' };
  }
  if (proposal.name !== 'confirmHoldWithoutDeposit') return null;
  const { hold } = memory;
  if (!hold || hold.batchId === batch.batchId)
    return {
      code: 'conflict',
      reason:
        memory.stage === 'hold_expired'
          ? 'hold_expired'
          : 'confirmation_not_found',
    };
  if (
    hold.bookingId.toLowerCase() !==
      proposal.arguments.bookingId.toLowerCase() ||
    hold.confirmationId.toLowerCase() !==
      proposal.arguments.confirmationId.toLowerCase()
  )
    return { code: 'conflict', reason: 'confirmation_not_found' };
  if (Date.parse(hold.expiresAt) <= nowMs)
    return { code: 'conflict', reason: 'hold_expired' };
  return hold.payment === 'NOT_REQUIRED'
    ? null
    : { code: 'rule_violation', reason: 'deposit_required' };
}

/** Written before the effect, so a lost or late run cannot forget it. */
export function recordOperationIntent(
  memory: BookingMemory,
  batch: ConversationBatch,
  proposal: ToolProposal,
  operationId: Uuid,
): BookingMemory {
  if (!isMutation(proposal.name) || memory.unresolved) return memory;
  return {
    ...memory,
    unresolved: {
      tool: proposal.name,
      operationId,
      inputFingerprint: computeOperationFingerprint(
        batch.context,
        proposal.name,
        proposal.arguments,
      ),
    },
  };
}

function isUncertain(outcome: DraftToolOutcome): boolean {
  if (outcome.kind === 'ok') return false;
  return (
    outcome.code === 'internal' ||
    outcome.reason === 'reconciliation_required' ||
    outcome.reason === 'operation_id_conflict' ||
    (outcome.code === 'external_dependency' &&
      outcome.reason !== 'tool_unavailable')
  );
}

export function applyToolOutcome(
  memory: BookingMemory,
  proposal: ToolProposal,
  outcome: DraftToolOutcome,
  operationId: Uuid,
  batchId: Uuid,
): BookingMemory {
  if (isMutation(proposal.name) && isUncertain(outcome)) return memory;
  const settled = {
    ...(memory.unresolved?.operationId === operationId
      ? { ...memory, unresolved: null }
      : memory),
    change: recordChangeDialogue(
      memory.change ?? noChange,
      proposal,
      outcome,
      batchId,
    ),
  };

  if (proposal.name === 'findFreeSlots') {
    if (outcome.kind !== 'ok' || outcome.tool !== 'findFreeSlots')
      return settled;
    const { serviceId, resource, from } = proposal.arguments;
    // A new search replaces the previous choice and its pending confirmation.
    return {
      ...discardBookingChoices(settled),
      change: { ...settled.change, pending: null },
      intent: 'book',
      stage: 'choosing_slot',
      serviceId,
      resource,
      date: from,
    };
  }
  if (proposal.name === 'createHold') {
    const { slot, attendeeName } = proposal.arguments;
    if (outcome.kind !== 'ok' || outcome.tool !== 'createHold') {
      const lost = slotKey(slot);
      return {
        ...settled,
        offered: settled.offered.filter((item) => slotKey(item) !== lost),
      };
    }
    return {
      ...settled,
      // Its confirmation is now the last one asked, and a new booking ends any
      // earlier listing of bookings to change.
      change: { manageable: [], pending: null },
      intent: 'book',
      stage: 'awaiting_confirmation',
      serviceId: slot.serviceId,
      resource: slot.resource,
      startAt: slot.startAt,
      attendeeName: attendeeName ?? null,
      offered: [],
      offer: null,
      choice: null,
      hold: {
        batchId,
        bookingId: outcome.value.booking.id,
        confirmationId: outcome.value.confirmationId,
        expiresAt: outcome.value.holdExpiresAt,
        payment: outcome.value.payment.kind,
      },
    };
  }
  if (
    proposal.name === 'prepareCustomerAction' &&
    proposal.arguments.action.kind === 'CONFIRM_HOLD'
  ) {
    const { hold } = settled;
    if (hold?.bookingId !== proposal.arguments.action.bookingId) return settled;
    if (outcome.kind === 'ok' && outcome.tool === 'prepareCustomerAction')
      return {
        ...settled,
        change: { ...settled.change, pending: null },
        hold: {
          ...hold,
          batchId,
          confirmationId: outcome.value.confirmationId,
        },
      };
    return outcome.kind === 'refused' &&
      (outcome.code === 'conflict' || outcome.code === 'not_found')
      ? discardBookingChoices(settled)
      : settled;
  }
  if (proposal.name === 'confirmHoldWithoutDeposit') {
    if (
      outcome.kind === 'ok' &&
      outcome.tool === 'confirmHoldWithoutDeposit' &&
      outcome.value.bookingId === proposal.arguments.bookingId &&
      outcome.value.status === 'CONFIRMED'
    )
      return { ...settled, stage: 'confirmed', offered: [], hold: null };
    if (outcome.kind === 'ok') return memory;
    const invalidated =
      outcome.code === 'conflict' || outcome.code === 'not_found';
    return invalidated ? discardBookingChoices(settled) : settled;
  }
  return settled;
}

export function projectSlots(
  items: readonly SlotSelection[],
  limit = MAX_OFFERED_SLOTS,
): SlotSelection[] {
  return items.slice(0, limit).map(({ serviceId, resource, startAt }) => ({
    serviceId,
    resource:
      resource.mode === 'ANY'
        ? { mode: 'ANY' }
        : { mode: 'SPECIFIC', resourceId: resource.resourceId },
    startAt,
  }));
}

/**
 * Explicit v2 conversion: only a finished v2 thread with nothing to reconcile
 * accepts a new batch, with empty dialogue state. Finished is proven by the
 * stored terminal route or an explicit retirement, because this graph cannot
 * see tasks of removed v2 nodes. Anything else stays stored and blocked. v1
 * and unknown versions are never converted.
 */
export function isUpgradableState(thread: {
  values: object;
  unfinished: boolean;
  retired: boolean;
}): boolean {
  const { version, route, pendingTool, toolOutcome } = thread.values as {
    version?: unknown;
    route?: unknown;
    pendingTool?: unknown;
    toolOutcome?: { reason?: unknown } | null;
  };
  // v2 cleared the proposal without recording a result or incrementing
  // toolCalls on some late/aborted returns, even after a command ran.
  if (
    route === 'failed' ||
    route === 'superseded' ||
    route === 'tool' ||
    pendingTool != null
  )
    return false;
  const ended = thread.retired || route === 'reply' || route === 'handoff';
  return (
    version === 2 &&
    !thread.unfinished &&
    ended &&
    toolOutcome?.reason !== 'reconciliation_required'
  );
}

/** Backend-derived thread id. Callers never supply a checkpoint or thread id. */
export function conversationThreadKey(
  tenantId: string,
  conversationId: string,
): string {
  return `v1:${tenantId.toLowerCase()}:${conversationId.toLowerCase()}`;
}

function lower(values: readonly string[]): string[] {
  return values.map((value) => value.toLowerCase());
}

/** Ordered trusted fields only. The checkpoint stores the hash, not the messages. */
export function batchFingerprint(batch: ConversationBatch): string {
  const { context } = batch;
  return createHash('sha256')
    .update(
      JSON.stringify([
        batch.version,
        batch.batchId.toLowerCase(),
        batch.deadlineAt,
        context.tenantId.toLowerCase(),
        context.connectionId.toLowerCase(),
        context.conversationId.toLowerCase(),
        context.requesterId.toLowerCase(),
        context.controlRevision,
        lower(batch.messageIds),
        lower(context.sourceMessageIds),
      ]),
    )
    .digest('hex');
}

const pendingToolSchema = z
  .custom<ToolProposal>(
    (value) => typeof value === 'object' && value !== null && 'name' in value,
  )
  .nullable()
  .default(null);

const toolOutcomeSchema = z
  .custom<
    | Extract<DraftToolOutcome, { kind: 'refused' }>
    | (Pick<DraftToolOutcome, 'kind' | 'tool'> & { kind: 'ok' })
  >((value) => typeof value === 'object' && value !== null && 'kind' in value)
  .nullable()
  .default(null);

/**
 * Bounded, minimal checkpoint state (v3). `booking` is the only channel a new
 * batch inherits; the rest is reset by its input.
 * Never stores CustomerContext authority/scopes, credentials, or raw payloads.
 */
export const ConversationState = new StateSchema({
  version: z
    .literal(CONVERSATION_STATE_VERSION)
    .default(CONVERSATION_STATE_VERSION),
  batchId: z.string().default(''),
  fingerprint: z.string().default(''),
  controlRevision: z.string().default(''),
  deadlineMs: z.number().default(0),
  route: z
    .enum(['run', 'reply', 'tool', 'handoff', 'superseded', 'failed'])
    .default('run'),
  failureCode: z
    .enum(['', 'timeout', 'invalid_response', 'unavailable'])
    .default(''),
  pendingTool: pendingToolSchema,
  toolOutcome: toolOutcomeSchema,
  candidates: z
    .custom<readonly SlotSelection[]>(Array.isArray)
    .default(() => []),
  toolCalls: z.number().int().nonnegative().default(0),
  /** Every tool of this run was a successful catalog read (or none ran). */
  catalogOnly: z.boolean().default(true),
  handoffCause: z
    .enum([
      'invalid_response',
      'context_unusable',
      'human_requested',
      'deletion_requested',
      'monetary_consequence',
      'tool_failure',
      'booking_changes_disabled',
    ])
    .default('invalid_response'),
  booking: z
    .custom<BookingMemory>(
      (value) => typeof value === 'object' && value !== null,
    )
    .default(emptyBookingMemory),
  /** The reply has wording held only in memory; without it, do not answer. */
  authored: z.boolean().default(false),
  /** Kept with the run to measure provider limits. */
  providerFailure: z
    .custom<(ProviderFailure & { readonly at: string }) | null>(
      (value) => typeof value === 'object',
    )
    .default(null),
  /** Id confirmed by the artifact owner; never the draft or summary text. */
  artifactId: z.string().default(''),
});

export type ConversationUpdate = typeof ConversationState.Update;
