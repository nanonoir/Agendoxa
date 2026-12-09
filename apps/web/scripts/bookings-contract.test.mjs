import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  bookingFailure,
  bookingListSearch,
} from "../src/lib/api/bookings-contract.mjs";

// Adapter helpers of OPE-02, checked against the shared fixture problems.
const { queries, problems } = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/bookings.examples.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("the list query repeats status and omits absent filters", () => {
  const { customerId, status, sort } = queries.byCustomer;
  const search = new URLSearchParams(
    bookingListSearch({ customerId, status, sort, limit: 25 }),
  );
  assert.deepEqual(search.getAll("status"), status);
  assert.equal(search.get("customerId"), customerId);
  assert.equal(search.get("sort"), "-startAt");
  assert.equal(search.get("limit"), "25");
  assert.deepEqual(
    [...search.keys()].filter((name) =>
      ["from", "to", "cursor"].includes(name),
    ),
    [],
  );
  assert.equal(bookingListSearch({}), "");
});

test("refusals keep their code and reason", () => {
  for (const [name, reason] of [
    ["customerBlocked", "customer_blocked_requires_acknowledgement"],
    ["depositRequired", "deposit_required"],
    ["bookingLeadNotMet", "booking_lead_not_met"],
    ["outsideOpenHours", "outside_open_hours"],
    ["slotUnavailable", "slot_unavailable"],
    ["idempotencyKeyReused", "idempotency_key_reused"],
  ]) {
    const problem = problems[name].value;
    assert.deepEqual(bookingFailure(problem.status, problem), {
      kind: "refused",
      status: problem.status,
      code: problem.code,
      reason,
      retryWithSameKey: false,
    });
  }
});

test("only transient failures retry with the same key", () => {
  const busy = problems.resourceBusy.value;
  assert.equal(bookingFailure(409, busy).retryWithSameKey, true);
  assert.equal(
    bookingFailure(409, { ...busy, reason: "idempotency_request_in_progress" })
      .retryWithSameKey,
    true,
  );
  assert.deepEqual(bookingFailure(503, undefined), {
    kind: "unavailable",
    retryWithSameKey: true,
  });
});

test("statuses without a reason map to their kind", () => {
  const validation = problems.validation.value;
  assert.deepEqual(bookingFailure(400, validation), {
    kind: "validation",
    errors: validation.errors,
  });
  assert.deepEqual(bookingFailure(400, "not a problem"), {
    kind: "validation",
    errors: [],
  });
  assert.deepEqual(bookingFailure(401, undefined), { kind: "unauthenticated" });
  assert.deepEqual(bookingFailure(403, undefined), { kind: "forbidden" });
  assert.deepEqual(bookingFailure(404, problems.notFound.value), {
    kind: "not_found",
  });
  assert.deepEqual(bookingFailure(409, undefined), {
    kind: "refused",
    status: 409,
    code: "unknown",
    reason: null,
    retryWithSameKey: false,
  });
});
