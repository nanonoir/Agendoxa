export class BookingChangeError extends Error {
  constructor(
    readonly reason:
      | 'slot_in_past'
      | 'slot_unavailable'
      | 'not_in_private_remainder'
      | 'deposit_required'
      | 'booking_lead_not_met'
      | 'outside_open_hours'
      | 'future_booking_limit_reached'
      | 'customer_blocked_requires_acknowledgement',
    options?: ErrorOptions,
  ) {
    super(`The booking cannot be changed: ${reason}`, options);
    this.name = 'BookingChangeError';
  }
}
