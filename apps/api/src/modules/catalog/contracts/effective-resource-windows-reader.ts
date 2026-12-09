import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const EFFECTIVE_RESOURCE_WINDOWS_READER = Symbol(
  'EFFECTIVE_RESOURCE_WINDOWS_READER',
);

export interface EffectiveResourceWindowsInput {
  readonly tenantId: string;
  readonly resourceId: string;
  /** UTC instants at millisecond precision, with from < to. */
  readonly from: Date;
  readonly to: Date;
}

export interface EffectiveResourceWindow {
  readonly startAt: Date;
  readonly endAt: Date;
}

export type EffectiveResourceWindowsResult =
  | {
      readonly kind: 'found';
      readonly windows: readonly EffectiveResourceWindow[];
    }
  | { readonly kind: 'not_found' };

export interface EffectiveResourceWindowsReader {
  /**
   * Uses the caller's scope for the verified tenant in input. Returns sorted,
   * merged half-open schedule windows clipped to [from, to), before occupancy
   * and booking policy. A known resource may have an empty window list.
   */
  read(
    scope: TransactionScope,
    input: EffectiveResourceWindowsInput,
  ): Promise<EffectiveResourceWindowsResult>;
}

export const LOCAL_DATE_RESOURCE_WINDOWS_READER = Symbol(
  'LOCAL_DATE_RESOURCE_WINDOWS_READER',
);

export interface LocalDateResourceWindowsInput {
  readonly tenantId: string;
  readonly resourceId: string;
  /** Inclusive calendar dates in the tenant's timezone. */
  readonly from: string;
  readonly to: string;
}

/** The same scoped schedule calculation for local-date preview requests. */
export interface LocalDateResourceWindowsReader {
  readLocalDates(
    scope: TransactionScope,
    input: LocalDateResourceWindowsInput,
  ): Promise<EffectiveResourceWindowsResult>;
}
