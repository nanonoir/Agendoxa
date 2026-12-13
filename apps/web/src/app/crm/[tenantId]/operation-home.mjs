import { bookingStatusSchema } from "@agendoxa/shared";

// Pure logic of the Operation home, kept in JavaScript for its node tests:
// today in the business timezone and what the page derives from today's
// bookings. Every number on the page comes from these functions.

const DAY_MS = 86_400_000;
const ACTIVE = new Set(["HOLD", "PENDING_PAYMENT_REVIEW", "CONFIRMED"]);

/** @typedef {import("@agendoxa/shared").BookingSummary} BookingSummary */

/** @param {number} instant @param {string} timeZone */
const localDate = (instant, timeZone) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(instant);

/** Milliseconds the zone's wall clock is ahead of UTC at an instant. */
function offset(/** @type {number} */ instant, /** @type {string} */ timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(instant)
      .map(({ type, value }) => [type, Number(value)]),
  );
  const { year, month, day, hour, minute, second } = parts;
  return (
    Date.UTC(year, month - 1, day, hour, minute, second) -
    Math.floor(instant / 1000) * 1000
  );
}

/**
 * First instant of a local date. The offsets a day before and after bracket
 * any change; the earliest candidate still on that date is its midnight, or
 * the first minute after a gap when a zone skips midnight.
 * @param {string} date `YYYY-MM-DD`
 * @param {string} timeZone
 */
function startOfDate(date, timeZone) {
  const target = Date.parse(`${date}T00:00:00Z`);
  const candidates = [-DAY_MS, DAY_MS].map(
    (shift) => target - offset(target + shift, timeZone),
  );
  const onDate = candidates.filter((c) => localDate(c, timeZone) === date);
  return Math.min(...(onDate.length > 0 ? onDate : candidates));
}

/**
 * Today in the business timezone: its local date and `[start, end)` instants.
 * @param {number} now
 * @param {string} timeZone
 */
export function todayRange(now, timeZone) {
  const date = localDate(now, timeZone);
  const next = new Date(Date.parse(date) + DAY_MS).toISOString().slice(0, 10);
  return {
    date,
    start: startOfDate(date, timeZone),
    end: startOfDate(next, timeZone),
  };
}

/**
 * Bookings that start inside the range, by start.
 * @param {readonly BookingSummary[]} bookings
 * @param {{ start: number, end: number }} range
 */
export function bookingsInRange(bookings, { start, end }) {
  return bookings
    .filter((booking) => {
      const at = Date.parse(booking.startAt);
      return at >= start && at < end;
    })
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
}

/**
 * Total, count per status in the contract's order (only those present) and
 * how many still await an outcome (`pendingOperationalClose`).
 * @param {readonly BookingSummary[]} bookings
 */
export function summarizeDay(bookings) {
  const byStatus = bookingStatusSchema.options
    .map((status) => ({
      status,
      count: bookings.filter((booking) => booking.status === status).length,
    }))
    .filter(({ count }) => count > 0);
  return {
    total: bookings.length,
    byStatus,
    pendingClose: bookings.filter((b) => b.pendingOperationalClose).length,
  };
}

/**
 * The next active bookings that start from now on, earliest first.
 * @param {readonly BookingSummary[]} bookings
 * @param {number} now
 * @param {number} [limit]
 */
export function upcomingBookings(bookings, now, limit = 5) {
  return bookings
    .filter(
      (booking) =>
        ACTIVE.has(booking.status) && Date.parse(booking.startAt) >= now,
    )
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))
    .slice(0, limit);
}
