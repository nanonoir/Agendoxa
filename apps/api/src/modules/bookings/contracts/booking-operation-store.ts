import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export type BookingOperationCommand =
  | 'createHold'
  | 'confirmHoldWithoutDeposit'
  | 'cancelOwnBooking'
  | 'rescheduleOwnBooking';

export interface BookingOperationKey {
  readonly tenantId: string;
  readonly requesterId: string;
  readonly command: BookingOperationCommand;
  readonly operationId: string;
}

export type BookingOperationObservation =
  | { readonly kind: 'none' }
  | { readonly kind: 'operation_id_conflict' }
  | { readonly kind: 'retention_expired' }
  | { readonly kind: 'uncertain'; readonly inputFingerprint: string }
  | {
      readonly kind: 'recorded';
      readonly inputFingerprint: string;
      readonly result: unknown;
    };

export interface BookingOperationStore {
  /** Only the transaction that inserted the reservation may execute the command. */
  reserve(
    scope: TransactionScope,
    key: BookingOperationKey,
    fingerprint: string,
    now: Date,
  ): Promise<
    | Exclude<BookingOperationObservation, { kind: 'none' }>
    | { kind: 'reserved' }
  >;
  lookup(
    scope: TransactionScope,
    key: BookingOperationKey,
    now: Date,
  ): Promise<BookingOperationObservation>;
  /** Stores only the final customer-safe command result on the effect's scope. */
  record(
    scope: TransactionScope,
    key: BookingOperationKey,
    fingerprint: string,
    result: { readonly kind: 'ok' | 'refused' },
    expiresAt: Date,
  ): Promise<void>;
}

export const BOOKING_OPERATION_STORE = Symbol('BOOKING_OPERATION_STORE');

export interface BookingOperationAdmission {
  readonly admissionId: string;
  readonly inputFingerprint: string;
}

export interface BookingOperationRecovery {
  readonly admissionId: string;
  readonly inputFingerprint?: string;
}

export interface AdmittedBookingOperationStore {
  reserveAdmitted(
    scope: TransactionScope,
    key: BookingOperationKey,
    admission: BookingOperationAdmission,
    now: Date,
  ): Promise<
    | Exclude<BookingOperationObservation, { kind: 'none' }>
    | { kind: 'reserved' }
  >;
  lookupAdmitted(
    scope: TransactionScope,
    key: BookingOperationKey,
    admission: BookingOperationRecovery,
    now: Date,
  ): Promise<BookingOperationObservation>;
  /**
   * A confirmation success requires a notice fact. A cancellation or reschedule
   * success carries one unless it has none to announce (a withdrawn HOLD or a
   * move to the same slot). Holds and refusals never carry one.
   */
  recordAdmitted(
    scope: TransactionScope,
    key: BookingOperationKey,
    admission: BookingOperationAdmission,
    result: { readonly kind: 'ok' | 'refused' },
    expiresAt: Date,
    notice?: { readonly bookingId: string; readonly confirmedAt: Date },
  ): Promise<void>;
  expireResults(
    scope: TransactionScope,
    tenantId: string,
    now: Date,
    limit: number,
  ): Promise<number>;
}
