import {
  bookingStatusSchema,
  localDateSchema,
  uuidSchema,
} from "@agendoxa/shared";

// URL state of the OPE-02 bookings list, kept pure for its tests. `from`
// and `to` are local dates in the business timezone; the page turns them
// into the instants of their local midnight, so `from` is inclusive and
// `to` exclusive, as GET /bookings reads them (CON-02 §7.5).

/** In the contract's order, so the form and the URL keep one order. */
export const BOOKING_STATUSES = bookingStatusSchema.options;

/**
 * @typedef {{
 *   status: string[],
 *   from?: string,
 *   to?: string,
 *   sort: "startAt" | "-startAt",
 *   customerId?: string,
 *   cursor?: string,
 *   limit?: number,
 * }} BookingFilters
 */

/**
 * Malformed values are dropped instead of sent: the strict query would
 * refuse them with a 400 the screen could not explain.
 * @param {Record<string, string | string[] | undefined>} params
 * @returns {BookingFilters}
 */
export function readBookingFilters(params) {
  const all = (/** @type {string} */ name) => [params[name] ?? []].flat();
  const one = (/** @type {string} */ name) => all(name)[0];
  const date = (/** @type {string} */ name) =>
    localDateSchema.safeParse(one(name)).data;
  const cursor = one("cursor")?.trim();
  const limit = Number(one("limit"));
  return {
    status: BOOKING_STATUSES.filter((status) => all("status").includes(status)),
    from: date("from"),
    to: date("to"),
    sort: one("sort") === "-startAt" ? "-startAt" : "startAt",
    customerId: uuidSchema.safeParse(one("customerId")).data,
    cursor: cursor && cursor.length <= 512 ? cursor : undefined,
    limit:
      Number.isInteger(limit) && limit >= 1 && limit <= 100 ? limit : undefined,
  };
}

/** The API answers 400 unless `from` is earlier than `to`. */
export const invalidRange = (/** @type {BookingFilters} */ filters) =>
  filters.from !== undefined &&
  filters.to !== undefined &&
  filters.from >= filters.to;

/** What narrows the list; the order alone shows every booking. */
export const hasNarrowingFilters = (/** @type {BookingFilters} */ filters) =>
  filters.status.length > 0 ||
  filters.from !== undefined ||
  filters.to !== undefined ||
  filters.customerId !== undefined;

/**
 * The list URL for `filters`. A cursor is valid only with the filters that
 * produced it (API-DM-05), so it is never carried over: only `cursor`, the
 * page that follows these very filters, adds one.
 * @param {string} base
 * @param {Partial<BookingFilters>} filters
 * @param {string | null} [cursor]
 */
export function bookingsHref(base, filters, cursor = null) {
  const search = new URLSearchParams();
  for (const status of filters.status ?? []) search.append("status", status);
  if (filters.from) search.set("from", filters.from);
  if (filters.to) search.set("to", filters.to);
  if (filters.sort === "-startAt") search.set("sort", "-startAt");
  if (filters.customerId) search.set("customerId", filters.customerId);
  if (filters.limit) search.set("limit", String(filters.limit));
  if (cursor) search.set("cursor", cursor);
  return search.size > 0 ? `${base}?${search}` : base;
}
