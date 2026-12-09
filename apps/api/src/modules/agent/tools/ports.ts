import type {
  AuthorizedToolContext,
  BusinessInformationOutput,
  ListServicesOutput,
  ToolResult,
} from './contracts.js';

export const BUSINESS_INFORMATION_READ_PORT = Symbol(
  'BUSINESS_INFORMATION_READ_PORT',
);
export const SERVICE_CATALOG_READ_PORT = Symbol('SERVICE_CATALOG_READ_PORT');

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

export interface CustomerToolPorts {
  readonly businessInformation?: BusinessInformationReadPort;
  readonly serviceCatalog?: ServiceCatalogReadPort;
}
