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
