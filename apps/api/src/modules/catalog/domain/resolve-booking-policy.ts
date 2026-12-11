export type BookingPolicyDeposit =
  | { mode: 'DISABLED'; value: null }
  | { mode: 'FIXED'; value: string }
  | { mode: 'PERCENTAGE'; value: string };

export interface BookingPolicyOverride {
  noticeMinutes: number | null;
  reminderLeadMinutes: number | null;
  deposit: BookingPolicyDeposit | null;
  depositRefundPolicy: 'NO_MONEY_BACK' | 'REFUND_POSSIBLE' | null;
  rescheduleLimit: number | null;
}

export interface TenantBookingPolicy extends BookingPolicyOverride {
  bookingLeadMinutes: number | null;
  futureBookingLimit: number | null;
}

export interface BookingPolicyLayers {
  tenant?: TenantBookingPolicy;
  service?: BookingPolicyOverride;
  resource?: BookingPolicyOverride;
}

function resolveTenantField<T>(value: T | null | undefined, fallback: T) {
  return value === null || value === undefined
    ? { value: fallback, source: 'DEFAULT' as const }
    : { value, source: 'TENANT' as const };
}

function resolveField<T>(
  resource: T | null | undefined,
  service: T | null | undefined,
  tenant: T | null | undefined,
  fallback: T,
) {
  if (resource !== null && resource !== undefined) {
    return { value: resource, source: 'RESOURCE' as const };
  }
  if (service !== null && service !== undefined) {
    return { value: service, source: 'SERVICE' as const };
  }
  return resolveTenantField(tenant, fallback);
}

export function resolveBookingPolicy({
  resource,
  service,
  tenant,
}: BookingPolicyLayers) {
  const notice = resolveField(
    resource?.noticeMinutes,
    service?.noticeMinutes,
    tenant?.noticeMinutes,
    600,
  );
  const bookingLead = resolveTenantField(tenant?.bookingLeadMinutes, 0);
  const reminderLead = resolveField(
    resource?.reminderLeadMinutes,
    service?.reminderLeadMinutes,
    tenant?.reminderLeadMinutes,
    null,
  );
  const deposit = resolveField<BookingPolicyDeposit>(
    resource?.deposit,
    service?.deposit,
    tenant?.deposit,
    { mode: 'DISABLED', value: null },
  );
  const refund = resolveField(
    resource?.depositRefundPolicy,
    service?.depositRefundPolicy,
    tenant?.depositRefundPolicy,
    null,
  );
  const reschedule = resolveField(
    resource?.rescheduleLimit,
    service?.rescheduleLimit,
    tenant?.rescheduleLimit,
    null,
  );
  const futureBookings = resolveTenantField(tenant?.futureBookingLimit, null);

  return {
    noticeMinutes: notice.value,
    bookingLeadMinutes: bookingLead.value,
    reminderLeadMinutes: reminderLead.value,
    deposit: deposit.value,
    depositRefundPolicy: refund.value,
    rescheduleLimit: reschedule.value,
    futureBookingLimit: futureBookings.value,
    sources: {
      noticeMinutes: notice.source,
      bookingLeadMinutes: bookingLead.source,
      reminderLeadMinutes: reminderLead.source,
      deposit: deposit.source,
      depositRefundPolicy: refund.source,
      rescheduleLimit: reschedule.source,
      futureBookingLimit: futureBookings.source,
    },
  };
}
