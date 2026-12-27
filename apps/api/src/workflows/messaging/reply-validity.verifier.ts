// Answers Messaging whether an offer or confirmation about to be sent still
// holds, through the Booking owner contracts and the conversation authority
// (design msg-waha "Ports and ownership"). Reads only: nothing is held,
// extended or admitted.

import type { AvailabilityReader } from '../../modules/bookings/contracts/availability-reader.js';
import type { OwnBookingsReader } from '../../modules/bookings/contracts/own-bookings.js';
import type { OfferedReplySlot } from '../../modules/messaging/contracts/reply-validity.js';
import type { ReplyValidityVerifier } from '../../modules/messaging/application/ports/reply-validity.port.js';
import type { HandoffControlsService } from '../../modules/messaging/application/use-cases/handoff-controls.service.js';

const DAY_MS = 86_400_000;

function localDate(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10);
}

export function createReplyValidityVerifier(
  controls: Pick<HandoffControlsService, 'resolveConversationAuthority'>,
  availability: AvailabilityReader,
  ownBookings: OwnBookingsReader,
): ReplyValidityVerifier {
  return async (request) => {
    const authority = await controls.resolveConversationAuthority(request);
    // A failed read is not evidence either way. Send jobs have no retry of
    // their own: this one fails with the reply unsent, and reconciliation
    // schedules it again.
    if (authority.kind === 'unavailable') {
      throw new Error('Reply validity could not be read');
    }
    if (authority.kind !== 'authorized') return false;
    const { tenantId, connectionId, requesterId, subject } = request;

    const isFree = async (
      slot: OfferedReplySlot,
      excludeBookingId?: string,
    ): Promise<boolean> => {
      const start = Date.parse(slot.startAt);
      // A day each side covers any tenant timezone.
      const result = await availability.findFreeSlots(
        {
          kind: 'whatsapp',
          tenantId,
          connectionId,
          requesterId,
          scope: authority.scope,
        },
        {
          serviceId: slot.serviceId,
          resource: slot.resource,
          from: localDate(start - DAY_MS),
          to: localDate(start + DAY_MS),
          ...(excludeBookingId && { excludeBookingId }),
        },
      );
      return (
        result.kind === 'found' &&
        result.items.some((item) => Date.parse(item.startAt) === start)
      );
    };

    if (subject.kind === 'offer') {
      for (const slot of subject.slots) {
        if (!(await isFree(slot))) return false;
      }
      return true;
    }

    const { action } = subject;
    const { items } = await ownBookings.listOwnBookings({
      tenantId,
      customerId: requesterId,
      ...(authority.scope.kind === 'RESTRICTED'
        ? { resourceIds: authority.scope.resourceIds }
        : {}),
    });
    const booking = items.find((item) => item.id === action.bookingId);
    if (!booking) return false;
    if (action.command === 'confirmHoldWithoutDeposit') {
      return booking.status === 'HOLD';
    }
    if (action.command !== 'rescheduleOwnBooking') return true;
    // The move frees the slot this booking occupies, and nothing else: another
    // professional may be busy at that very time.
    return isFree(action.slot, booking.id);
  };
}
