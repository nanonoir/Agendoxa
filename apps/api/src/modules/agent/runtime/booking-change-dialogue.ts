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

/** Discovery and preparation are not authorization or proof of consent. */
export interface ChangeDialogue {
  readonly manageable: readonly Uuid[];
  readonly pending: PreparedChange | null;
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
    const manageable = outcome.value.items
      .slice(0, MAX_MANAGEABLE_BOOKING_CHOICES)
      .map(({ id }) => id);
    return {
      manageable,
      pending:
        change.pending && manageable.includes(change.pending.action.bookingId)
          ? change.pending
          : null,
    };
  }
  if (
    proposal.name === 'prepareCustomerAction' &&
    proposal.arguments.action.kind !== 'CONFIRM_HOLD'
  ) {
    return {
      ...change,
      pending:
        outcome.kind === 'ok' && outcome.tool === 'prepareCustomerAction'
          ? {
              batchId,
              action: proposal.arguments.action,
              confirmationId: outcome.value.confirmationId,
              lateAcceptanceId:
                outcome.value.lateConsequence?.acceptanceId ?? null,
            }
          : null,
    };
  }
  if (
    proposal.name === 'cancelOwnBooking' ||
    proposal.name === 'rescheduleOwnBooking'
  )
    return { ...change, pending: null };
  return change;
}
