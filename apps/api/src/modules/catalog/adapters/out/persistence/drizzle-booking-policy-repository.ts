import { bookingPolicies, resources, services } from '@agendoxa/database';
import { bookingPolicySchema, depositRuleSchema } from '@agendoxa/shared';
import { and, eq, or, sql } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  BookingPolicyAdminRepository,
  BookingPolicyOverrideTarget,
  BookingPolicyReplacement,
  BookingPolicyRepository,
} from '../../../application/ports/booking-policy-repository.js';
import { CatalogItemNotFoundError } from '../../../application/use-cases/catalog-admin.service.js';
import type { ServiceResourceSelection } from '../../../contracts/service-resource-compatibility.js';
import type { BookingPolicyLayers } from '../../../domain/resolve-booking-policy.js';

function readDeposit(mode: string | null, value: string | null) {
  if (mode === null && value === null) return null;

  const deposit = depositRuleSchema.safeParse({ mode, value });
  if (!deposit.success)
    throw new Error('Invalid stored booking policy deposit');
  return deposit.data;
}

function overrideFields(row: typeof bookingPolicies.$inferSelect) {
  return {
    noticeMinutes: row.notice,
    reminderLeadMinutes: row.reminderLead,
    deposit: readDeposit(row.depositMode, row.depositValue),
    depositRefundPolicy: row.depositRefundPolicy,
    rescheduleLimit: row.rescheduleLimit,
  };
}

function tenantFields(row: typeof bookingPolicies.$inferSelect) {
  return {
    ...overrideFields(row),
    bookingLeadMinutes: row.bookingLead,
    futureBookingLimit: row.futureBookingLimit,
  };
}

function policyView(row: typeof bookingPolicies.$inferSelect) {
  const { id, scope, serviceId, resourceId } = row;
  return bookingPolicySchema.parse({
    id,
    scope,
    serviceId,
    resourceId,
    fields: scope === 'TENANT' ? tenantFields(row) : overrideFields(row),
  });
}

const conflictTargets = {
  TENANT: {
    target: bookingPolicies.tenantId,
    targetWhere: sql`scope = 'TENANT'`,
  },
  SERVICE: {
    target: [bookingPolicies.tenantId, bookingPolicies.serviceId],
    targetWhere: sql`scope = 'SERVICE'`,
  },
  RESOURCE: {
    target: [bookingPolicies.tenantId, bookingPolicies.resourceId],
    targetWhere: sql`scope = 'RESOURCE'`,
  },
};

type TenantTransaction = ReturnType<typeof tenantTransactionOf>;

async function requireOverrideTarget(
  tx: TenantTransaction,
  tenantId: string,
  target: BookingPolicyOverrideTarget,
) {
  const table = target.scope === 'SERVICE' ? services : resources;
  const [row] = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), eq(table.id, target.id)));
  if (!row) throw new CatalogItemNotFoundError();
}

export class DrizzleBookingPolicyRepository
  implements BookingPolicyRepository, BookingPolicyAdminRepository
{
  async read(
    scope: TransactionScope,
    { tenantId, serviceId, resourceId }: ServiceResourceSelection,
  ): Promise<BookingPolicyLayers> {
    const rows = await tenantTransactionOf(scope, tenantId)
      .select()
      .from(bookingPolicies)
      .where(
        and(
          eq(bookingPolicies.tenantId, tenantId),
          or(
            eq(bookingPolicies.scope, 'TENANT'),
            and(
              eq(bookingPolicies.scope, 'SERVICE'),
              eq(bookingPolicies.serviceId, serviceId),
            ),
            and(
              eq(bookingPolicies.scope, 'RESOURCE'),
              eq(bookingPolicies.resourceId, resourceId),
            ),
          ),
        ),
      );

    const layers: BookingPolicyLayers = {};
    for (const row of rows) {
      if (row.scope === 'TENANT') layers.tenant = tenantFields(row);
      else if (row.scope === 'SERVICE') layers.service = overrideFields(row);
      else layers.resource = overrideFields(row);
    }
    return layers;
  }

  async list(scope: TransactionScope, tenantId: string) {
    const rows = await tenantTransactionOf(scope, tenantId)
      .select()
      .from(bookingPolicies)
      .where(eq(bookingPolicies.tenantId, tenantId))
      .orderBy(
        bookingPolicies.scope,
        bookingPolicies.serviceId,
        bookingPolicies.resourceId,
      );
    return rows.map(policyView);
  }

  async replace(
    scope: TransactionScope,
    tenantId: string,
    replacement: BookingPolicyReplacement,
  ) {
    const tx = tenantTransactionOf(scope, tenantId);
    if (replacement.scope !== 'TENANT')
      await requireOverrideTarget(tx, tenantId, replacement);

    const { fields } = replacement;
    const values = {
      notice: fields.noticeMinutes,
      reminderLead: fields.reminderLeadMinutes,
      depositMode: fields.deposit?.mode ?? null,
      depositValue: fields.deposit?.value ?? null,
      depositRefundPolicy: fields.depositRefundPolicy,
      rescheduleLimit: fields.rescheduleLimit,
      bookingLead:
        replacement.scope === 'TENANT'
          ? replacement.fields.bookingLeadMinutes
          : null,
      futureBookingLimit:
        replacement.scope === 'TENANT'
          ? replacement.fields.futureBookingLimit
          : null,
    };
    const [row] = await tx
      .insert(bookingPolicies)
      .values({
        ...values,
        tenantId,
        scope: replacement.scope,
        serviceId: replacement.scope === 'SERVICE' ? replacement.id : null,
        resourceId: replacement.scope === 'RESOURCE' ? replacement.id : null,
      })
      .onConflictDoUpdate({
        ...conflictTargets[replacement.scope],
        set: { ...values, updatedAt: new Date() },
      })
      .returning();
    if (!row) throw new Error('Booking policy was not stored');
    return policyView(row);
  }

  async removeOverride(
    scope: TransactionScope,
    tenantId: string,
    target: BookingPolicyOverrideTarget,
  ) {
    const tx = tenantTransactionOf(scope, tenantId);
    await requireOverrideTarget(tx, tenantId, target);
    const column =
      target.scope === 'SERVICE'
        ? bookingPolicies.serviceId
        : bookingPolicies.resourceId;
    await tx
      .delete(bookingPolicies)
      .where(
        and(
          eq(bookingPolicies.tenantId, tenantId),
          eq(bookingPolicies.scope, target.scope),
          eq(column, target.id),
        ),
      );
  }
}
