import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
import type { TransactionRunner } from '../../../../platform/transactions/transaction-runner.js';
import type { ServiceResourceSelection } from '../../contracts/service-resource-compatibility.js';
import type { ServiceResourceUnlinkRepository } from '../ports/service-resource-selection-reader.js';

export class CatalogSelectionNotFoundError extends Error {
  readonly reason = 'not_found';

  constructor() {
    super('The service or resource was not found in this tenant');
    this.name = 'CatalogSelectionNotFoundError';
  }
}

export class UnlinkServiceResource {
  constructor(
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly links: ServiceResourceUnlinkRepository,
  ) {}

  async execute(
    context: TenantContext,
    { serviceId, resourceId }: Omit<ServiceResourceSelection, 'tenantId'>,
  ): Promise<void> {
    await this.permissions.require(context, 'catalog.manage');
    const { tenantId } = context;
    await this.transactions.runInTenant(tenantId, async (scope) => {
      const selection = { tenantId, serviceId, resourceId };
      const { serviceActive, resourceActive, linked } = await this.links.read(
        scope,
        selection,
      );
      if (serviceActive === null || resourceActive === null) {
        throw new CatalogSelectionNotFoundError();
      }
      if (linked) await this.links.unlink(scope, selection);
    });
  }
}
