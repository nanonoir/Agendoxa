import {
  confirmedCrmBookingWithoutDepositSchema,
  type BookingDetail,
  type RemainderWalkInRequest,
} from '@agendoxa/shared';
import { BookingChangeError } from '../../../modules/bookings/contracts/booking-change-error.js';
import type { ConfirmedCrmBookingTerms } from '../../../modules/bookings/contracts/crm-booking-occupancy.js';
import type { PrivateRemainderOccupancy } from '../../../modules/bookings/contracts/private-remainder.js';
import type { CrmBookingCustomers } from '../../../modules/customers/contracts/crm-booking-customers.js';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../platform/context/tenant-context.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../platform/transactions/transaction-runner.js';
import type { CreatePreparedCrmBooking } from './create-prepared-crm-booking.js';

export class CreateRemainderWalkIn {
  constructor(
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly customers: CrmBookingCustomers,
    private readonly remainders: PrivateRemainderOccupancy,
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

  async execute(
    context: TenantContext,
    sourceBookingId: string,
    input: RemainderWalkInRequest,
  ): Promise<BookingDetail> {
    await this.requireCreate(context);
    return this.transactions.runInTenant(context.tenantId, async (scope) => {
      await this.requireCreateInScope(scope, context);
      return this.executeInScope(scope, context, sourceBookingId, input);
    });
  }

  requireCreate(context: TenantContext) {
    return this.permissions.require(context, 'bookings.create');
  }

  requireCreateInScope(scope: TransactionScope, context: TenantContext) {
    return this.permissions.requireInScope(scope, context, 'bookings.create');
  }

  async executeInScope(
    scope: TransactionScope,
    context: TenantContext,
    sourceBookingId: string,
    input: RemainderWalkInRequest,
  ): Promise<BookingDetail> {
    const { tenantId, actor } = context;
    if (input.deposit !== undefined || input.depositException !== undefined) {
      throw new BookingChangeError('deposit_required');
    }

    const startAt = new Date(input.startAt);
    const fragment = await this.remainders.take(
      scope,
      tenantId,
      sourceBookingId,
      startAt,
    );
    const { customerId, restriction } = await this.customers.resolve(
      scope,
      tenantId,
      input.customer,
    );
    const { bookingId, claim } = await this.crmBooking.createInScope(
      scope,
      context,
      {
        booking: {
          customerId,
          serviceId: input.serviceId,
          resourceId: fragment.resourceId,
          startAt,
          attendeeName: input.attendeeName,
          collectionModeSnapshot: await this.collectionMode(scope, tenantId),
        },
        customerRestriction: restriction,
        acknowledgeBlockedCustomer: input.acknowledgeBlockedCustomer,
      },
      fragment.endAt,
    );
    await this.remainders.split(scope, {
      tenantId,
      bookingId: sourceBookingId,
      fragment,
      startAt: claim.startAt,
      endAt: claim.endAt,
      memberId: actor.membershipId,
    });
    return confirmedCrmBookingWithoutDepositSchema.parse(
      await this.detail(scope, tenantId, bookingId),
    );
  }
}
