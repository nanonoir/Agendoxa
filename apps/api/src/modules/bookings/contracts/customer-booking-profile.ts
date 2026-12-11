import type { Resource } from '@agendoxa/shared';
import type { OwnBooking, OwnBookingsQuery } from './own-bookings.js';

export const CUSTOMER_BOOKING_PROFILE_READER = Symbol(
  'CUSTOMER_BOOKING_PROFILE_READER',
);

export interface CustomerBookingProfile {
  readonly completedCount: number;
  readonly lastVisitAt: string | null;
  readonly mostFrequentService: {
    readonly id: string;
    readonly name: string;
  } | null;
  readonly mostFrequentResource: Pick<Resource, 'id' | 'name' | 'kind'> | null;
  readonly upcomingBookings: readonly OwnBooking[];
}

export interface CustomerBookingProfileReader {
  /** Resolve tenant, customer and any resource restrictions from verified authority. Omit resourceIds for the tenant's active resources. */
  readCustomerBookingProfile(
    query: OwnBookingsQuery,
    signal?: AbortSignal,
  ): Promise<CustomerBookingProfile>;
}
