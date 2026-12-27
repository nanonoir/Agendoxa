import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const ACTIVE_SLOT_CLAIMS_READER = Symbol('ACTIVE_SLOT_CLAIMS_READER');

export interface ActiveSlotClaimRange {
  readonly resourceId: string;
  readonly startAt: Date;
  readonly endAt: Date;
}

export interface ActiveSlotClaimsReader {
  /** Returns only active occupancy ranges, ordered by resource and start. */
  listActiveOverlaps(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly resourceIds: readonly string[];
      readonly from: Date;
      readonly excludeClaimId?: string;
      /** Ignores the slot this booking occupies, never its private remainder. */
      readonly excludeBookingId?: string;
      readonly to: Date;
    },
  ): Promise<readonly ActiveSlotClaimRange[]>;
}
