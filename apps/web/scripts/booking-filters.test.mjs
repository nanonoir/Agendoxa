import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bookingListQuerySchema } from "@agendoxa/shared";
import { bookingListSearch } from "../src/lib/api/bookings-contract.mjs";
import {
  bookingsHref,
  hasNarrowingFilters,
  invalidRange,
  readBookingFilters,
} from "../src/app/crm/[tenantId]/bookings/booking-filters.mjs";

// URL state of the OPE-02 bookings list (CON-02 §7.5, API-DM-05).
const { queries } = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/bookings.examples.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const base = "/crm/t/bookings";

test("statuses repeat in the contract's order and unknown ones are dropped", () => {
  const filters = readBookingFilters({
    status: ["EXPIRED", "BOOKED", "HOLD", "CANCELLED"],
  });
  assert.deepEqual(filters.status, ["HOLD", "CANCELLED", "EXPIRED"]);
  assert.equal(readBookingFilters({ status: "NO_SHOW" }).status[0], "NO_SHOW");
});

test("malformed values never reach the strict query", () => {
  const filters = readBookingFilters({
    from: "14/12/2026",
    to: "2026-02-30",
    sort: "endAt",
    customerId: "lucia",
    cursor: "  ",
    limit: "500",
    q: "Lucía",
  });
  assert.deepEqual(filters, {
    status: [],
    from: undefined,
    to: undefined,
    sort: "startAt",
    customerId: undefined,
    cursor: undefined,
    limit: undefined,
  });
  // What the adapter sends from it is a valid GET /bookings query.
  const sent = new URLSearchParams(bookingListSearch(filters));
  assert.equal(
    bookingListQuerySchema.safeParse(Object.fromEntries(sent)).success,
    true,
  );
});

test("`to` must come after `from`, as the API requires", () => {
  assert.equal(
    invalidRange(readBookingFilters({ from: "2026-12-15", to: "2026-12-14" })),
    true,
  );
  assert.equal(
    invalidRange(readBookingFilters({ from: "2026-12-14", to: "2026-12-14" })),
    true,
  );
  assert.equal(
    invalidRange(readBookingFilters({ from: "2026-12-14", to: "2026-12-15" })),
    false,
  );
  // The fixture's reversed query is the one the API refuses.
  const { from, to } = queries.reversed;
  assert.equal(bookingListQuerySchema.safeParse({ from, to }).success, false);
});

test("a changed filter drops the cursor; only the next page adds one", () => {
  const filters = readBookingFilters({
    status: ["COMPLETED", "CANCELLED"],
    sort: "-startAt",
    customerId: queries.byCustomer.customerId,
    cursor: "abc",
    limit: "5",
  });
  const first = new URL(bookingsHref(base, filters), "http://x");
  assert.equal(first.searchParams.has("cursor"), false);
  assert.deepEqual(first.searchParams.getAll("status"), [
    "CANCELLED",
    "COMPLETED",
  ]);
  assert.equal(first.searchParams.get("sort"), "-startAt");
  assert.equal(first.searchParams.get("limit"), "5");
  const next = new URL(bookingsHref(base, filters, "def"), "http://x");
  assert.equal(next.searchParams.get("cursor"), "def");
  assert.equal(bookingsHref(base, {}), base);
  assert.equal(bookingsHref(base, { sort: "startAt" }), base);
});

test("the order alone does not narrow the list", () => {
  assert.equal(
    hasNarrowingFilters(readBookingFilters({ sort: "-startAt" })),
    false,
  );
  assert.equal(
    hasNarrowingFilters(readBookingFilters({ to: "2026-12-15" })),
    true,
  );
  assert.equal(
    hasNarrowingFilters(
      readBookingFilters({ customerId: queries.byCustomer.customerId }),
    ),
    true,
  );
});
