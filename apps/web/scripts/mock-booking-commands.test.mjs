import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  bookingDetailSchema,
  bookingEventListSchema,
  problemSchema,
} from "@agendoxa/shared";
import { bookingsTenantId, createMockBookings } from "./mock-bookings.mjs";

// RES-04 commands of the booking mock: the API's state and time rules on the
// real clock, over bookings each test creates.
const { createRequests } = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/bookings.examples.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
let keys = 0;
const newKey = () => `res-04-test-key-${String(++keys).padStart(4, "0")}`;
const MINUTE = 60_000;
const startsIn = (minutes) =>
  new Date(Math.floor(Date.now() / MINUTE + minutes) * MINUTE)
    .toISOString()
    .replace(".000Z", "Z");

async function serve(t) {
  const handle = createMockBookings();
  const server = createServer(async (request, response) => {
    if (!(await handle(request, response))) {
      response.writeHead(599);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/tenants/${bookingsTenantId}/bookings`;
  const call = async (path, body, key = newKey()) => {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers:
        body === undefined
          ? {}
          : { "Content-Type": "application/json", "Idempotency-Key": key },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const create = async (minutes) => {
    const created = await call("", {
      ...createRequests.anyResource.value,
      startAt: startsIn(minutes),
    });
    assert.equal(created.status, 201);
    return created.body.booking;
  };
  return { call, create };
}

test("recording an outcome waits for the start, and a no-show 15 more minutes", async (t) => {
  const { call, create } = await serve(t);
  const booking = await create(-5);
  const early = await call(`/${booking.id}/outcome`, { outcome: "NO_SHOW" });
  assert.equal(early.status, 422);
  assert.equal(problemSchema.parse(early.body).reason, "too_early_for_outcome");

  const key = newKey();
  const done = await call(
    `/${booking.id}/outcome`,
    { outcome: "COMPLETED" },
    key,
  );
  assert.equal(done.status, 200);
  assert.equal(
    bookingDetailSchema.parse(done.body).booking.status,
    "COMPLETED",
  );
  // The same key replays; a new one finds the outcome already recorded.
  assert.deepEqual(
    await call(`/${booking.id}/outcome`, { outcome: "COMPLETED" }, key),
    done,
  );
  const again = await call(`/${booking.id}/outcome`, { outcome: "COMPLETED" });
  assert.equal(again.status, 409);

  // The grace applies to a correction too (BookingOutcomes).
  const correct = { outcome: "NO_SHOW", reason: "No vino." };
  const soon = await call(`/${booking.id}/outcome-correction`, correct);
  assert.equal(soon.body.reason, "too_early_for_outcome");
  const later = await create(-30);
  await call(`/${later.id}/outcome`, { outcome: "COMPLETED" });
  const corrected = await call(`/${later.id}/outcome-correction`, correct);
  assert.equal(corrected.body.booking.status, "NO_SHOW");
  const { items } = bookingEventListSchema.parse(
    (await call(`/${later.id}/events`)).body,
  );
  assert.deepEqual(
    items.map(({ eventType }) => eventType),
    ["CREATED", "OUTCOME_RECORDED", "OUTCOME_CORRECTED"],
  );
  const blank = await call(`/${later.id}/outcome-correction`, {
    outcome: "COMPLETED",
    reason: " ",
  });
  assert.equal(blank.status, 400);
});

test("a late customer cancellation needs the consequence accepted", async (t) => {
  const { call, create } = await serve(t);
  const booking = await create(60);
  const slot = { startAt: booking.startAt, resourceId: booking.resource.id };
  const late = await call(`/${booking.id}/cancel`, {
    cause: "CUSTOMER_REQUEST",
    expectedSourceSlot: slot,
  });
  assert.equal(late.status, 422);
  assert.equal(late.body.reason, "late_change_requires_acceptance");
  assert.equal(late.body.lateChange.startAt, booking.startAt);

  const moved = await call(`/${booking.id}/cancel`, {
    cause: "CUSTOMER_REQUEST",
    acceptLateConsequence: true,
    expectedSourceSlot: { ...slot, startAt: startsIn(120) },
  });
  assert.equal(moved.body.reason, "state_changed");

  const cancelled = await call(`/${booking.id}/cancel`, {
    cause: "CUSTOMER_REQUEST",
    acceptLateConsequence: true,
    expectedSourceSlot: slot,
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.booking.status, "CANCELLED");
  const { items } = (await call(`/${booking.id}/events`)).body;
  assert.equal(items.at(-1).lateChangeKind, "LATE_CANCELLATION");
  assert.equal(items.at(-1).reason, "CUSTOMER_REQUEST");
});

test("after the start only the business cancels, with a reason", async (t) => {
  const { call, create } = await serve(t);
  const booking = await create(-10);
  const customer = await call(`/${booking.id}/cancel`, {
    cause: "CUSTOMER_REQUEST",
  });
  assert.equal(customer.status, 409);
  const noReason = await call(`/${booking.id}/cancel`, {
    cause: "BUSINESS_OPERATIONAL",
    reason: "",
  });
  assert.equal(noReason.status, 400);
  const business = await call(`/${booking.id}/cancel`, {
    cause: "BUSINESS_OPERATIONAL",
    reason: "Se cortó la luz.",
  });
  assert.equal(business.body.cancelReason, "Se cortó la luz.");
});
