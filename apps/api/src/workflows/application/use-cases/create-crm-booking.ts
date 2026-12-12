import {
  confirmedCrmBookingWithoutDepositSchema,
  type BookingDetail,
  type CreateCrmBookingWithoutDepositRequest,
} from '@agendoxa/shared';
import type { ConfirmedCrmBookingTerms } from '../../../modules/bookings/contracts/crm-booking-occupancy.js';
import type { CrmBookingCustomers } from '../../../modules/customers/contracts/crm-booking-customers.js';
import type { TenantContext } from '../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type { CreatePreparedCrmBooking } from './create-prepared-crm-booking.js';

export class CreateCrmBooking {
  constructor(
    private readonly customers: CrmBookingCustomers,
    private readonly crmBooking: Pick<
      CreatePreparedCrmBooking,
      'createInScope'
    >,
    private readonly collectionMode: (
      scope: TransactionScope,
      tenantId: string,
    ) => Promise<ConfirmedCrmBookingTerms['collectionModeSnapshot']>,
    private readonly detail: (
      scope: TransactionScope,
      tenantId: string,
      bookingId: string,
    ) => Promise<BookingDetail>,
  ) {}

  async executeInScope(
    scope: TransactionScope,
    context: TenantContext,
    input: CreateCrmBookingWithoutDepositRequest,
  ) {
    const { tenantId } = context;
    const { customerId, restriction } = await this.customers.resolve(
      scope,
      tenantId,
      input.customer,
    );
    const { bookingId } = await this.crmBooking.createInScope(scope, context, {
      booking: {
        customerId,
        serviceId: input.serviceId,
        resourceId: input.resourceId,
        startAt: new Date(input.startAt),
        attendeeName: input.attendeeName,
        attendeePhone: input.attendeePhone,
        collectionModeSnapshot: await this.collectionMode(scope, tenantId),
      },
      customerRestriction: restriction,
      acknowledgeBlockedCustomer: input.acknowledgeBlockedCustomer,
    });
    return confirmedCrmBookingWithoutDepositSchema.parse(
      await this.detail(scope, tenantId, bookingId),
    );
  }
}
