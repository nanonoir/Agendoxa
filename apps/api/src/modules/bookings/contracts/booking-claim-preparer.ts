import type { EffectiveBookingPolicy } from '@agendoxa/shared';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type {
  AvailabilityAuthority,
  AvailabilityQuery,
  AvailabilityRefusalReason,
} from './availability-reader.js';
import type { BookingChangeError } from './booking-change-error.js';

export const BOOKING_CLAIM_PREPARER = Symbol('BOOKING_CLAIM_PREPARER');

export interface BookingClaimSelection {
  readonly serviceId: string;
  readonly resource: AvailabilityQuery['resource'];
  readonly startAt: Date;
}

export interface PreparedBookingClaim {
  readonly kind: 'prepared';
  readonly resourceId: string;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly policy: EffectiveBookingPolicy;
  readonly terms: {
    readonly basePrice: string;
    readonly noticeSnapshot: number;
    readonly depositRefundPolicySnapshot: EffectiveBookingPolicy['depositRefundPolicy'];
  };
  /** After creating the booking for this requester and service, acquire its claim on the same scope. */
  acquire(scope: TransactionScope, bookingId: string): Promise<void>;
}

export type BookingClaimPreparation =
  | PreparedBookingClaim
  | {
      readonly kind: 'refused';
      readonly reason:
        | Exclude<AvailabilityRefusalReason, 'range_too_large'>
        | BookingChangeError['reason'];
    };

export interface BookingClaimPreparationOptions {
  readonly requireNoDeposit?: boolean;
  /** Inclusive upper bound for the end within a locked private fragment. */
  readonly privateRemainderEnd?: Date;
  /** The caller holds both the booking and this exact active claim in scope. */
  readonly replacing?: { readonly bookingId: string; readonly claimId: string };
}

export interface BookingClaimPreparer {
  /** The workflow supplies current authority and the verified tenant customer ID of the requester. */
  prepare(
    scope: TransactionScope,
    authority: AvailabilityAuthority,
    requesterId: string,
    selection: BookingClaimSelection,
    options?: BookingClaimPreparationOptions,
  ): Promise<BookingClaimPreparation>;
}
