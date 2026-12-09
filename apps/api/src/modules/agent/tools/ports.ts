import type {
  AuthorizedToolContext,
  BusinessInformationOutput,
  FindFreeSlotsInput,
  FindFreeSlotsOutput,
  ListOwnBookingsOutput,
  ListServicesOutput,
  ToolResult,
} from './contracts.js';

export const BUSINESS_INFORMATION_READ_PORT = Symbol(
  'BUSINESS_INFORMATION_READ_PORT',
);
export const SERVICE_CATALOG_READ_PORT = Symbol('SERVICE_CATALOG_READ_PORT');
export const AVAILABILITY_READ_PORT = Symbol('AVAILABILITY_READ_PORT');
export const OWN_BOOKINGS_READ_PORT = Symbol('OWN_BOOKINGS_READ_PORT');

/** Narrow outbound port owned by agent for public business info reads (D5A). */
export interface BusinessInformationReadPort {
  getBusinessInformation(
    context: AuthorizedToolContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<BusinessInformationOutput>>;
}

/** Narrow outbound port owned by agent for scoped service catalog reads (D5A). */
export interface ServiceCatalogReadPort {
  listServices(
    context: AuthorizedToolContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<ListServicesOutput>>;
}

/** Narrow outbound port owned by agent for scoped availability reads (D5A). */
export interface AvailabilityReadPort {
  findFreeSlots(
    context: AuthorizedToolContext,
    input: FindFreeSlotsInput,
    signal?: AbortSignal,
  ): Promise<ToolResult<FindFreeSlotsOutput>>;
}

/** Narrow outbound port owned by agent for requester-owned booking reads (D5A). */
export interface OwnBookingsReadPort {
  listOwnBookings(
    context: AuthorizedToolContext,
    signal?: AbortSignal,
  ): Promise<ToolResult<ListOwnBookingsOutput>>;
}

export interface CustomerToolPorts {
  readonly businessInformation?: BusinessInformationReadPort;
  readonly serviceCatalog?: ServiceCatalogReadPort;
  readonly availability?: AvailabilityReadPort;
  readonly ownBookings?: OwnBookingsReadPort;
}
