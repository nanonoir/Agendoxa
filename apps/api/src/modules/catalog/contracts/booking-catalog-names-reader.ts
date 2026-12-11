import type { Resource } from '@agendoxa/shared';

export const BOOKING_CATALOG_NAMES_READER = Symbol(
  'BOOKING_CATALOG_NAMES_READER',
);

export interface BookingCatalogNamesReader {
  listActiveResourceIds(tenantId: string): Promise<readonly string[]>;
  /** Resolves names for existing bookings, including inactive catalog entries. */
  read(
    tenantId: string,
    references: {
      serviceIds: readonly string[];
      resourceIds: readonly string[];
    },
  ): Promise<{
    services: ReadonlyMap<string, string>;
    resources: ReadonlyMap<string, Pick<Resource, 'name' | 'kind'>>;
  }>;
}
