"use server";

import {
  idempotencyKeySchema,
  type CustomerSummary,
  type FreeSlot,
} from "@agendoxa/shared";
import {
  createBooking,
  getBookingPermissions,
  listFreeSlots,
  searchBookingCustomers,
  type BookingResult,
} from "@/lib/api/bookings";
import { bookingBody, type BookingFormInput } from "./booking-create.mjs";

export async function searchCustomersAction(
  tenantId: string,
  query: string,
): Promise<BookingResult<CustomerSummary[]>> {
  return searchBookingCustomers(tenantId, query);
}

// One local day of one service, for any or one professional.
export async function freeSlotsAction(
  tenantId: string,
  serviceId: string,
  resourceId: string,
  date: string,
): Promise<BookingResult<FreeSlot[]>> {
  return listFreeSlots(tenantId, {
    serviceId,
    resourceId: resourceId || undefined,
    from: date,
    to: date,
  });
}

// The form generates the key once per intended booking and sends the same one
// on a retry; this action never makes one up, or a retry could duplicate.
// TODO(TD-08): createBooking still uses requestJson, so it forwards neither
// the session cookie nor X-CSRF-Token/Origin. It works against mock:api, which
// checks none of them; fix the adapter before connecting the real API.
export async function createBookingAction(
  tenantId: string,
  input: BookingFormInput,
  idempotencyKey: string,
): Promise<BookingResult<{ bookingId: string }>> {
  // Usability only: the API checks bookings.create again (API-DM-08).
  const permissions = await getBookingPermissions(tenantId);
  if (!permissions.ok) return permissions;
  if (!permissions.value.canCreate)
    return { ok: false, failure: { kind: "forbidden" } };
  const built = bookingBody(input);
  if (!built.ok || !idempotencyKeySchema.safeParse(idempotencyKey).success)
    return { ok: false, failure: { kind: "validation", errors: [] } };
  const result = await createBooking(tenantId, built.body, idempotencyKey);
  return result.ok
    ? { ok: true, value: { bookingId: result.value.booking.id } }
    : result;
}
