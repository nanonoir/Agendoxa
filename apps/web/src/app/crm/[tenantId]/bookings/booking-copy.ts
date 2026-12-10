import type { BookingSummary } from "@agendoxa/shared";
import { clock } from "../agenda/agenda-time";

// GET /bookings carries no timezone, unlike the agenda. Until the CRM can
// read the TenantProfile's, the screens use the zone of the OPE-02 fixture
// tenant (bookings.examples.json), the only one the mock serves.
// TODO(RES-03 #92): read the business timezone instead of this constant.
export const BOOKINGS_TIMEZONE = "America/Argentina/Buenos_Aires";

export function bookingDay(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat("es-AR", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(Date.parse(instant));
}

export function bookingTimes(
  booking: Pick<BookingSummary, "startAt" | "endAt">,
  timeZone: string,
): string {
  return `${clock(booking.startAt, timeZone)}–${clock(booking.endAt, timeZone)}`;
}
