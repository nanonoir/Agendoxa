import {
  isResourceWithinScope,
  type AuthorizedToolContext,
  type BusinessInformationOutput,
  type BusinessInformationReadPort,
  type ListServicesOutput,
  type Money,
  type ServiceCatalogReadPort,
  type ToolResult,
  type Uuid,
} from '../../src/modules/agent/tools/index.js';

export interface FakeBusinessRecord {
  readonly tenantId: Uuid;
  readonly name: string;
  readonly timezone: string;
  readonly informationalHours: readonly string[];
  readonly whatsappLink?: string;
  /** Extra internal fields that must never survive projection. */
  readonly internalNotes?: string;
  readonly providerSecret?: string;
}

export interface FakeServiceRecord {
  readonly tenantId: Uuid;
  readonly id: Uuid;
  readonly name: string;
  readonly durationMinutes: number;
  readonly price: Money;
  readonly active: boolean;
  readonly compatibleResourceIds: readonly Uuid[];
  /** Extra internal fields that must never survive projection. */
  readonly internalCost?: string;
  readonly staffOnlyNotes?: string;
}

export class FakeBusinessInformationReadPort implements BusinessInformationReadPort {
  private readonly tenants = new Map<string, FakeBusinessRecord>();
  private failure: Error | null = null;
  readonly calls: AuthorizedToolContext[] = [];

  constructor(records: readonly FakeBusinessRecord[] = []) {
    for (const record of records) {
      this.tenants.set(record.tenantId.toLowerCase(), record);
    }
  }

  setFailure(error: Error | null): void {
    this.failure = error;
  }

  getBusinessInformation(
    context: AuthorizedToolContext,
  ): Promise<ToolResult<BusinessInformationOutput>> {
    this.calls.push(context);
    if (this.failure) {
      return Promise.reject(this.failure);
    }
    const record = this.tenants.get(context.customer.tenantId.toLowerCase());
    if (!record) {
      return Promise.resolve({
        kind: 'refused',
        error: { code: 'not_found', requestId: context.requestId },
      });
    }
    // Intentionally return raw extra fields to prove executor projection strips them.
    return Promise.resolve({
      kind: 'ok',
      value: record as unknown as BusinessInformationOutput,
    });
  }
}

export class FakeServiceCatalogReadPort implements ServiceCatalogReadPort {
  private readonly services: FakeServiceRecord[];
  private failure: Error | null = null;
  readonly calls: AuthorizedToolContext[] = [];

  constructor(records: readonly FakeServiceRecord[] = []) {
    this.services = [...records];
  }

  setFailure(error: Error | null): void {
    this.failure = error;
  }

  listServices(
    context: AuthorizedToolContext,
  ): Promise<ToolResult<ListServicesOutput>> {
    this.calls.push(context);
    if (this.failure) {
      return Promise.reject(this.failure);
    }
    const tenantId = context.customer.tenantId.toLowerCase();
    const scoped = this.services.filter(
      (service) =>
        service.active &&
        service.tenantId.toLowerCase() === tenantId &&
        service.compatibleResourceIds.some((resourceId) =>
          isResourceWithinScope(context.scope, resourceId),
        ),
    );
    return Promise.resolve({
      kind: 'ok',
      value: {
        items: scoped as unknown as ListServicesOutput['items'],
      },
    });
  }
}
