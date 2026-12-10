import { bookingPolicies } from '@agendoxa/database';
import { depositRuleSchema } from '@agendoxa/shared';
import { and, eq, or } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { BookingPolicyRepository } from '../../../application/ports/booking-policy-repository.js';
import type { ServiceResourceSelection } from '../../../contracts/service-resource-compatibility.js';
import type { BookingPolicyLayers } from '../../../domain/resolve-booking-policy.js';

function readDeposit(mode: string | null, value: string | null) {
  if (mode === null && value === null) return null;

  const deposit = depositRuleSchema.safeParse({ mode, value });
  if (!deposit.success)
    throw new Error('Invalid stored booking policy deposit');
  return deposit.data;
}

export class DrizzleBookingPolicyRepository implements BookingPolicyRepository {
  async read(
    scope: TransactionScope,
    { tenantId, serviceId, resourceId }: ServiceResourceSelection,
  ): Promise<BookingPolicyLayers> {
    const rows = await tenantTransactionOf(scope, tenantId)
      .select({
        scope: bookingPolicies.scope,
        noticeMinutes: bookingPolicies.notice,
        bookingLeadMinutes: bookingPolicies.bookingLead,
        reminderLeadMinutes: bookingPolicies.reminderLead,
        depositMode: bookingPolicies.depositMode,
        depositValue: bookingPolicies.depositValue,
        depositRefundPolicy: bookingPolicies.depositRefundPolicy,
        rescheduleLimit: bookingPolicies.rescheduleLimit,
        futureBookingLimit: bookingPolicies.futureBookingLimit,
      })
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
    for (const {
      scope,
      depositMode,
      depositValue,
      bookingLeadMinutes,
      futureBookingLimit,
      ...fields
    } of rows) {
      const policy = {
        ...fields,
        deposit: readDeposit(depositMode, depositValue),
      };
      if (scope === 'TENANT') {
        layers.tenant = { ...policy, bookingLeadMinutes, futureBookingLimit };
      } else if (scope === 'SERVICE') {
        layers.service = policy;
      } else {
        layers.resource = policy;
      }
    }
    return layers;
  }
}
