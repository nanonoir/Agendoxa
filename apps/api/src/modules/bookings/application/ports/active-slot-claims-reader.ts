import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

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
      readonly to: Date;
    },
  ): Promise<readonly ActiveSlotClaimRange[]>;
}
