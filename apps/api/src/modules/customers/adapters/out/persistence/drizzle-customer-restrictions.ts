import { customerRestrictions, customers } from '@agendoxa/database';
import type {
  ApplyRestrictionRequest,
  RemoveRestrictionRequest,
  Restriction,
} from '@agendoxa/shared';
import { Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import {
  tenantTransactionOf,
  type DatabaseTransaction,
} from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import {
  CustomerRestrictionRefused,
  type CustomerRestrictions,
} from '../../../contracts/customer-restrictions.js';

type RestrictionRow = typeof customerRestrictions.$inferSelect;

function activeRestriction(tenantId: string, customerId: string) {
  return and(
    eq(customerRestrictions.tenantId, tenantId),
    eq(customerRestrictions.customerId, customerId),
    isNull(customerRestrictions.effectiveTo),
  );
}

export function toRestriction(row: RestrictionRow): Restriction {
  return {
    id: row.id,
    kind: row.kind,
    reason: row.reason,
    appliedByMembershipId: row.appliedByMembershipId,
    effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveTo: row.effectiveTo?.toISOString() ?? null,
    removedByMembershipId: row.removedByMembershipId,
    removalReason: row.removalReason,
  };
}

async function requireCustomer(
  tx: DatabaseTransaction,
  tenantId: string,
  customerId: string,
) {
  const [customer] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)));
  if (!customer) throw new CustomerRestrictionRefused('not_found');
}

async function closeActiveRestriction(
  tx: DatabaseTransaction,
  context: TenantContext,
  customerId: string,
  reason: string,
  effectiveTo: Date,
) {
  const [closed] = await tx
    .update(customerRestrictions)
    .set({
      effectiveTo,
      removedByMembershipId: context.actor.membershipId,
      removalReason: reason,
    })
    .where(activeRestriction(context.tenantId, customerId))
    .returning();
  return closed;
}

@Injectable()
export class DrizzleCustomerRestrictions implements CustomerRestrictions {
  async readActiveKind(
    scope: TransactionScope,
    tenantId: string,
    customerId: string,
  ) {
    const [active] = await tenantTransactionOf(scope, tenantId)
      .select({ kind: customerRestrictions.kind })
      .from(customerRestrictions)
      .where(activeRestriction(tenantId, customerId));
    return active?.kind ?? ('NONE' as const);
  }

  async applyInScope(
    scope: TransactionScope,
    context: TenantContext,
    customerId: string,
    input: ApplyRestrictionRequest,
  ): Promise<Restriction> {
    const { tenantId, actor } = context;
    const tx = tenantTransactionOf(scope, tenantId);
    await requireCustomer(tx, tenantId, customerId);
    const effectiveFrom = new Date();
    await closeActiveRestriction(
      tx,
      context,
      customerId,
      input.reason,
      effectiveFrom,
    );

    const [created] = await tx
      .insert(customerRestrictions)
      .values({
        tenantId,
        customerId,
        kind: input.kind,
        reason: input.reason,
        appliedByMembershipId: actor.membershipId,
        effectiveFrom,
      })
      .returning();
    if (!created) throw new Error('Customer restriction was not inserted');
    return toRestriction(created);
  }

  async removeInScope(
    scope: TransactionScope,
    context: TenantContext,
    customerId: string,
    input: RemoveRestrictionRequest,
  ): Promise<Restriction> {
    const { tenantId } = context;
    const tx = tenantTransactionOf(scope, tenantId);
    await requireCustomer(tx, tenantId, customerId);
    const removed = await closeActiveRestriction(
      tx,
      context,
      customerId,
      input.reason,
      new Date(),
    );
    if (!removed) throw new CustomerRestrictionRefused('no_active_restriction');
    return toRestriction(removed);
  }
}
