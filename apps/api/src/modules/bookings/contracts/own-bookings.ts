export const OWN_BOOKINGS_READER = Symbol('OWN_BOOKINGS_READER');

export interface OwnBookingsQuery {
  // Resolve both IDs from the validated connection and its verified requester link.
  readonly tenantId: string;
  readonly customerId: string;
  // Omit for a general connection. An empty restricted scope grants no access.
  readonly resourceIds?: readonly string[];
}

export interface OwnBooking {
  readonly id: string;
  readonly serviceName: string;
  readonly resourceName: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly attendeeName?: string;
  readonly status: 'HOLD' | 'PENDING_PAYMENT_REVIEW' | 'CONFIRMED';
}

export interface OwnBookingsReader {
  listOwnBookings(
    query: OwnBookingsQuery,
    signal?: AbortSignal,
  ): Promise<{ readonly items: readonly OwnBooking[] }>;
}
