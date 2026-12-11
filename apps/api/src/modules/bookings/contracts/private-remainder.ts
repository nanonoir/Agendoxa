import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export interface PrivateRemainder {
  readonly id: string;
  readonly resourceId: string;
  readonly endAt: Date;
  readonly closedAt: Date;
}

export interface PrivateRemainderOccupancy {
  take(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
    startAt: Date,
  ): Promise<PrivateRemainder>;
  split(
    scope: TransactionScope,
    input: {
      tenantId: string;
      bookingId: string;
      fragment: PrivateRemainder;
      startAt: Date;
      endAt: Date;
      memberId: string;
    },
  ): Promise<void>;
}
