export const BOOKING_CATALOG_NAMES_READER = Symbol(
  'BOOKING_CATALOG_NAMES_READER',
);

export interface BookingCatalogNamesReader {
  /** Resolves names for existing bookings, including inactive catalog entries. */
  read(
    tenantId: string,
    references: {
      serviceIds: readonly string[];
      resourceIds: readonly string[];
    },
    scope?: TransactionScope,
  ): Promise<{
    services: ReadonlyMap<string, string>;
    resources: ReadonlyMap<string, string>;
  }>;
}
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
