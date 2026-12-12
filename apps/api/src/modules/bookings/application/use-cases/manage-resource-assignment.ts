import type { ResourceAssignment } from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { TenantResourceAssignment } from '../../../tenants/contracts/tenant-resource-assignment.js';

export class ManageResourceAssignment {
  constructor(private readonly settings: TenantResourceAssignment) {}

  async read(
    scope: TransactionScope,
    tenantId: string,
  ): Promise<ResourceAssignment> {
    const { mode } = await this.settings.read(scope, tenantId);
    return { mode };
  }

  async replace(
    scope: TransactionScope,
    tenantId: string,
    { mode }: ResourceAssignment,
  ): Promise<ResourceAssignment> {
    return { mode: await this.settings.setMode(scope, tenantId, mode) };
  }
}
