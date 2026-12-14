import type { ConversationBatch } from '../contracts/conversation-runtime.js';
import type {
  CustomerAction,
  DraftToolOutcome,
  RefusalCode,
  SlotSelection,
  ToolProposal,
  Uuid,
} from '../tools/contracts.js';

export const MAX_MANAGEABLE_BOOKING_CHOICES = 5;

export type PreparedChange = {
  readonly batchId: Uuid;
  readonly action: Exclude<CustomerAction, { kind: 'CONFIRM_HOLD' }>;
  readonly confirmationId: Uuid;
  readonly lateAcceptanceId: Uuid | null;
};

export type ListedBooking = {
  readonly id: Uuid;
  readonly serviceName: string;
  readonly resourceName: string;
  readonly startAt: string;
};

/** The appointments the customer was shown and which one they meant. */
export interface ChangeSelection {
  readonly kind: 'CANCEL' | 'RESCHEDULE' | null;
  /** Same items and order as shown, so a number means what the customer saw. */
  readonly listed: readonly ListedBooking[];
  /** Settled by the backend from the customer's answer, never by the model. */
  readonly origin: Uuid | null;
}

/** Discovery and preparation are not authorization or proof of consent. */
export interface ChangeDialogue extends Partial<ChangeSelection> {
  readonly manageable: readonly Uuid[];
  readonly pending: PreparedChange | null;
}

export function listedBookings(
  items: readonly ListedBooking[],
): ListedBooking[] {
  return items
    .slice(0, MAX_MANAGEABLE_BOOKING_CHOICES)
    .map(({ id, serviceName, resourceName, startAt }) => ({
      id,
      serviceName,
      resourceName,
      startAt,
    }));
}

const slotKey = (slot: SlotSelection) =>
  JSON.stringify([
    slot.serviceId,
    slot.resource.mode,
    slot.resource.mode === 'SPECIFIC' ? slot.resource.resourceId : null,
    slot.startAt,
  ]);

export function changeDialogueRefusal(
  change: ChangeDialogue,
  proposal: ToolProposal,
  batch: ConversationBatch,
): { code: RefusalCode; reason: string } | null {
  if (
    proposal.name === 'prepareCustomerAction' &&
    proposal.arguments.action.kind !== 'CONFIRM_HOLD'
  ) {
    return change.manageable.includes(proposal.arguments.action.bookingId)
      ? null
      : { code: 'not_found', reason: 'booking_not_selected' };
  }
  if (
    proposal.name !== 'cancelOwnBooking' &&
    proposal.name !== 'rescheduleOwnBooking'
  )
    return null;

  const pending = change.pending;
  const { arguments: input } = proposal;
  const matches =
    pending &&
    pending.batchId !== batch.batchId &&
    pending.action.bookingId === input.bookingId &&
    pending.confirmationId === input.confirmationId &&
    (proposal.name === 'cancelOwnBooking'
      ? pending.action.kind === 'CANCEL'
      : pending.action.kind === 'RESCHEDULE' &&
        slotKey(pending.action.slot) === slotKey(proposal.arguments.slot));
  if (!matches) return { code: 'conflict', reason: 'confirmation_not_found' };
  if ((input.lateAcceptanceId ?? null) !== pending.lateAcceptanceId)
    return { code: 'conflict', reason: 'late_change_requires_acceptance' };
  // The graph still asks Messaging to verify real proof. This state just
  // rejects a model proposal for another preparation or a previous dialogue.
  return null;
}

export function recordChangeDialogue(
  change: ChangeDialogue,
  proposal: ToolProposal,
  outcome: DraftToolOutcome,
  batchId: Uuid,
): ChangeDialogue {
  if (
    proposal.name === 'listOwnBookings' &&
    outcome.kind === 'ok' &&
    outcome.tool === 'listOwnBookings'
  ) {
    // A new listing replaces the earlier one and whatever hung from it.
    const listed = listedBookings(outcome.value.items);
    return {
      manageable: listed.map(({ id }) => id),
      listed,
      origin: null,
      kind: null,
      pending: null,
    };
  }
  if (
    proposal.name === 'prepareCustomerAction' &&
    proposal.arguments.action.kind !== 'CONFIRM_HOLD'
  ) {
    const { action } = proposal.arguments;
    if (outcome.kind !== 'ok' || outcome.tool !== 'prepareCustomerAction')
      return { ...change, pending: null };
    return {
      ...change,
      kind: action.kind,
      origin: action.bookingId,
      pending: {
        batchId,
        action,
        confirmationId: outcome.value.confirmationId,
        lateAcceptanceId: outcome.value.lateConsequence?.acceptanceId ?? null,
      },
    };
  }
  if (
    proposal.name === 'cancelOwnBooking' ||
    proposal.name === 'rescheduleOwnBooking'
  )
    // Once a change happened, no earlier list describes the appointments.
    return outcome.kind === 'ok'
      ? { manageable: [], pending: null }
      : { ...change, pending: null };
  return change;
}
