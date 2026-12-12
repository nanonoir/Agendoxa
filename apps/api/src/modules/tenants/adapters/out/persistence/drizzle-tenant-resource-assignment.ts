import { tenants } from '@agendoxa/database';
import { and, eq } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import {
  TenantNotFoundError,
  type TransactionScope,
} from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ResourceAssignmentState,
  TenantResourceAssignment,
} from '../../../contracts/tenant-resource-assignment.js';

export class DrizzleTenantResourceAssignment implements TenantResourceAssignment {
  async read(scope: TransactionScope, tenantId: string) {
    const [settings] = await tenantTransactionOf(scope, tenantId)
      .select({
        mode: tenants.resourceAssignmentMode,
        cursor: tenants.resourceRotationCursor,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!settings) throw new TenantNotFoundError(tenantId);
    return settings;
  }

  async setMode(
    scope: TransactionScope,
    tenantId: string,
    mode: ResourceAssignmentState['mode'],
  ) {
    const [settings] = await tenantTransactionOf(scope, tenantId)
      .update(tenants)
      .set({ resourceAssignmentMode: mode, updatedAt: new Date() })
      .where(eq(tenants.id, tenantId))
      .returning({ mode: tenants.resourceAssignmentMode });
    if (!settings) throw new TenantNotFoundError(tenantId);
    return settings.mode;
  }

  async advanceRotation(
    scope: TransactionScope,
    tenantId: string,
    resourceId: string,
  ) {
    const [updated] = await tenantTransactionOf(scope, tenantId)
      .update(tenants)
      .set({ resourceRotationCursor: resourceId })
      .where(
        and(
          eq(tenants.id, tenantId),
          eq(tenants.resourceAssignmentMode, 'ROTATION'),
        ),
      )
      .returning({ id: tenants.id });
    if (!updated)
      throw new Error(
        'Resource assignment mode changed within the booking transaction',
      );
  }
}
