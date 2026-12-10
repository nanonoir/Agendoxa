import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const CATALOG_AVAILABILITY_READER = Symbol(
  'CATALOG_AVAILABILITY_READER',
);

export type CatalogAvailability =
  | {
      readonly kind: 'found';
      readonly durationMinutes: number;
      readonly price: string;
      /** Active, compatible resources in preference order, with nulls last and UUID ties. */
      readonly resourceIds: readonly string[];
    }
  | {
      readonly kind: 'refused';
      readonly reason: 'not_found' | 'inactive_service';
    };

export interface CatalogAvailabilityReader {
  readAvailability(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly serviceId: string;
      readonly resourceIds?: readonly string[];
    },
  ): Promise<CatalogAvailability>;
}
