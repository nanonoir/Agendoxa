"use server";

import {
  idempotencyKeySchema,
  type CustomerSummary,
  type FreeSlot,
} from "@agendoxa/shared";
import {
  bookingsMockEnabled,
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

// One local day of one service, for every compatible professional.
export async function freeSlotsAction(
  tenantId: string,
  serviceId: string,
  date: string,
): Promise<BookingResult<FreeSlot[]>> {
  return listFreeSlots(tenantId, { serviceId, from: date, to: date });
}

// The form generates the key once per intended booking and sends the same one
// on a retry; this action never makes one up, or a retry could duplicate.
export async function createBookingAction(
  tenantId: string,
  userId: string | null,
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
  if (!bookingsMockEnabled() && !("newCustomer" in built.body.customer))
    return { ok: false, failure: { kind: "forbidden" } };
  const result = await createBooking(
    tenantId,
    built.body,
    idempotencyKey,
    userId,
  );
  return result.ok
    ? { ok: true, value: { bookingId: result.value.booking.id } }
    : result;
}
