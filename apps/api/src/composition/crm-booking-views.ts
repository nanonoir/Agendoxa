import { tenants } from '@agendoxa/database';
import type {
  BookingDetail,
  BookingListQuery,
  BookingSummary,
} from '@agendoxa/shared';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import {
  BOOKING_READS,
  type BookingReadRecord,
  type BookingReads,
} from '../modules/bookings/contracts/booking-reads.js';
import {
  BOOKING_CATALOG_NAMES_READER,
  type BookingCatalogNamesReader,
} from '../modules/catalog/contracts/booking-catalog-names-reader.js';
import {
  CUSTOMER_NAMES_READER,
  type CustomerNamesReader,
} from '../modules/customers/contracts/customer-names-reader.js';
import type { TenantContext } from '../platform/context/tenant-context.js';
import { tenantTransactionOf } from '../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../platform/transactions/transaction-runner.js';

@Injectable()
export class CrmBookingViews {
  constructor(
    @Inject(BOOKING_READS) private readonly bookings: BookingReads,
    @Inject(BOOKING_CATALOG_NAMES_READER)
    private readonly catalog: BookingCatalogNamesReader,
    @Inject(CUSTOMER_NAMES_READER)
    private readonly customers: CustomerNamesReader,
  ) {}

  async list(context: TenantContext, query: BookingListQuery) {
    const { items, nextCursor } = await this.bookings.list(context, query);
    return { items: await this.summaries(context.tenantId, items), nextCursor };
  }

  async get(
    context: TenantContext,
    bookingId: string,
    scope?: TransactionScope,
  ): Promise<BookingDetail> {
    if (scope) return this.getInScope(scope, context.tenantId, bookingId);
    const record = await this.bookings.get(context, bookingId);
    return this.detail(context.tenantId, record);
  }

  async getInScope(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
  ) {
    const record = await this.bookings.getInScope(scope, tenantId, bookingId);
    return this.detail(tenantId, record, scope);
  }

  async read(scope: TransactionScope, tenantId: string, bookingId: string) {
    const booking = await this.getInScope(scope, tenantId, bookingId);
    const [tenant] = await tenantTransactionOf(scope, tenantId)
      .select({ currency: tenants.currency })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new Error('Booking tenant is missing');
    return { booking, currency: tenant.currency };
  }

  private async detail(
    tenantId: string,
    record: BookingReadRecord | null,
    scope?: TransactionScope,
  ): Promise<BookingDetail> {
    if (!record) throw new NotFoundException();
    const [booking] = await this.summaries(tenantId, [record], scope);
    return {
      booking: booking!,
      attendeePhone: record.attendeePhone,
      noticeMinutes: record.noticeMinutes,
      depositRefundPolicy: record.depositRefundPolicy,
      blockedException: record.blockedException,
      depositException: record.depositException,
      createdByMembershipId: record.createdByMembershipId,
      cancelReason: record.cancelReason,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  async summaries(
    tenantId: string,
    records: readonly BookingReadRecord[],
    scope?: TransactionScope,
  ): Promise<BookingSummary[]> {
    if (!records.length) return [];
    const catalog = await this.catalog.read(
      tenantId,
      {
        serviceIds: [...new Set(records.map(({ serviceId }) => serviceId))],
        resourceIds: [...new Set(records.map(({ resourceId }) => resourceId))],
      },
      scope,
    );
    const customerNames = await this.customers.readNames(
      tenantId,
      [...new Set(records.map(({ customerId }) => customerId))],
      scope,
    );
    const now = Date.now();
    return records.map((row) => {
      const serviceName = catalog.services.get(row.serviceId);
      const resource = catalog.resources.get(row.resourceId);
      if (
        serviceName === undefined ||
        resource === undefined ||
        !customerNames.has(row.customerId)
      ) {
        throw new Error('Booking read references are missing');
      }
      return {
        id: row.id,
        status: row.status,
        origin: row.origin,
        customer: {
          id: row.customerId,
          fullName: customerNames.get(row.customerId) ?? null,
        },
        attendeeName: row.attendeeName,
        service: { id: row.serviceId, name: serviceName },
        resource: { id: row.resourceId, name: resource.name },
        startAt: row.startAt.toISOString(),
        endAt: row.endAt.toISOString(),
        agreedPrice: row.agreedPrice,
        requiredDeposit: row.requiredDeposit,
        // API-DM-13: these are the states available before Payments is integrated.
        depositState:
          row.requiredDeposit === null
            ? 'NOT_REQUIRED'
            : row.depositException
              ? 'ADMIN_EXCEPTION'
              : 'AWAITING_EVIDENCE',
        supplementalDepositState: null,
        pendingOperationalClose:
          row.status === 'CONFIRMED' && row.endAt.getTime() <= now,
        holdExpiresAt:
          row.status === 'HOLD'
            ? (row.holdExpiresAt?.toISOString() ?? null)
            : null,
      };
    });
  }
}
