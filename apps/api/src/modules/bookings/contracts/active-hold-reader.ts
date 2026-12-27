export const ACTIVE_HOLD_READER = Symbol('ACTIVE_HOLD_READER');

/** Booking owner view of the holds that are still alive. */
export interface ActiveHoldReader {
  /**
   * Earliest expiry of each customer's active `HOLD`, keyed by customer ID.
   * Customers without one are absent. A read is a hint, never an extension or
   * a permission.
   */
  listActiveHoldExpiries(
    tenantId: string,
    customerIds: readonly string[],
    now: Date,
  ): Promise<ReadonlyMap<string, Date>>;
}
