import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  bookingsInRange,
  summarizeDay,
  todayRange,
  upcomingBookings,
} from "../src/app/crm/[tenantId]/operation-home.mjs";

// Pure logic of the Operation home over the shared agenda fixture (14/12/2026
// in Buenos Aires, UTC-3 without daylight saving).
const { agenda, timezone } = JSON.parse(
  readFileSync(
    new URL("../../../packages/shared/fixtures/agenda.json", import.meta.url),
    "utf8",
  ),
);
const { bookings } = agenda;
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

test("today is the business's local day, not the server's", () => {
  // 01:30 UTC on the 15th is still the 14th in Buenos Aires.
  const range = todayRange(Date.parse("2026-12-15T01:30:00Z"), timezone);
  assert.equal(range.date, "2026-12-14");
  assert.equal(iso(range.start), "2026-12-14T03:00:00.000Z");
  assert.equal(iso(range.end), "2026-12-15T03:00:00.000Z");
  const tokyo = todayRange(Date.parse("2026-12-15T01:30:00Z"), "Asia/Tokyo");
  assert.equal(tokyo.date, "2026-12-15");
  assert.equal(iso(tokyo.start), "2026-12-14T15:00:00.000Z");
});

test("a day across a daylight saving change keeps its real length", () => {
  // Santiago skips 00:00 to 01:00 on 6/9/2026: the day starts at 01:00 (-3).
  const spring = todayRange(
    Date.parse("2026-09-06T15:00:00Z"),
    "America/Santiago",
  );
  assert.equal(iso(spring.start), "2026-09-06T04:00:00.000Z");
  assert.equal(iso(spring.end), "2026-09-07T03:00:00.000Z");
  // New York repeats 01:00 on 1/11/2026: a 25-hour day.
  const fall = todayRange(
    Date.parse("2026-11-01T15:00:00Z"),
    "America/New_York",
  );
  assert.equal(iso(fall.start), "2026-11-01T04:00:00.000Z");
  assert.equal(fall.end - fall.start, 25 * 3_600_000);
});

test("only bookings that start inside the day count, by start", () => {
  const range = todayRange(Date.parse("2026-12-14T16:00:00Z"), timezone);
  const yesterday = {
    ...bookings[0],
    id: "yesterday",
    startAt: "2026-12-14T02:30:00Z",
  };
  const tomorrow = { ...bookings[0], id: "tomorrow", startAt: iso(range.end) };
  const day = bookingsInRange([tomorrow, ...bookings, yesterday], range);
  assert.deepEqual(
    day.map(({ id }) => id),
    bookings.map(({ id }) => id),
  );
});

test("the summary counts each status in the contract's order", () => {
  const summary = summarizeDay(bookings);
  assert.equal(summary.total, 6);
  assert.deepEqual(summary.byStatus, [
    { status: "HOLD", count: 1 },
    { status: "PENDING_PAYMENT_REVIEW", count: 1 },
    { status: "CONFIRMED", count: 2 },
    { status: "COMPLETED", count: 1 },
    { status: "NO_SHOW", count: 1 },
  ]);
  assert.equal(summary.pendingClose, 1);
  assert.deepEqual(summarizeDay([]), {
    total: 0,
    byStatus: [],
    pendingClose: 0,
  });
});

test("upcoming bookings are the next active ones from now, at most five", () => {
  // At 14:00 local (17:00Z): Carla starts now; the hold and review follow.
  const now = Date.parse("2026-12-14T17:00:00Z");
  assert.deepEqual(
    upcomingBookings(bookings, now).map(({ status }) => status),
    ["CONFIRMED", "HOLD", "PENDING_PAYMENT_REVIEW"],
  );
  assert.equal(upcomingBookings(bookings, now, 1).length, 1);
  assert.deepEqual(
    upcomingBookings(bookings, Date.parse("2026-12-15T00:00:00Z")),
    [],
  );
  const many = Array.from({ length: 7 }, (_, n) => ({
    ...bookings[3],
    id: `b${n}`,
    startAt: iso(now + (7 - n) * 60_000),
  }));
  assert.deepEqual(
    upcomingBookings(many, now).map(({ id }) => id),
    ["b6", "b5", "b4", "b3", "b2"],
  );
});
