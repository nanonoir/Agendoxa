import type { BookingStatus, RecordOutcomeRequest } from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

export interface LockedBookingOutcome {
  readonly status: BookingStatus;
  readonly claim: {
    readonly id: string;
    readonly status: 'ACTIVE' | 'CLOSED';
    readonly startAt: Date;
  } | null;
}

export interface BookingOutcomeWrite {
  readonly tenantId: string;
  readonly bookingId: string;
  readonly fromStatus: 'CONFIRMED' | RecordOutcomeRequest['outcome'];
  readonly outcome: RecordOutcomeRequest['outcome'];
  readonly memberId: string;
  readonly now: Date;
  readonly reason: string | null;
  readonly claimToReplace: string | null;
}

export interface BookingOutcomeRepository {
  lock(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
  ): Promise<LockedBookingOutcome | null>;
  save(scope: TransactionScope, input: BookingOutcomeWrite): Promise<void>;
}
