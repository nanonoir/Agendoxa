import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  customerListQuerySchema,
  idempotencyKeySchema,
} from "@agendoxa/shared";
import { bookingFailure } from "../src/lib/api/bookings-contract.mjs";
import {
  attemptAfter,
  attemptFor,
  bookingBody,
  createFailureCopy,
  CUSTOMER_SEARCH_HINT,
  customerSearch,
  fieldsCopy,
  slotStarts,
} from "../src/app/crm/[tenantId]/bookings/new/booking-create.mjs";
import { createMockBookings } from "./mock-bookings.mjs";

// Manual booking form of OPE-02 (CON-02 §7.5, API-DM-10), over the shared
// fixtures and the bookings mock.
const read = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../packages/shared/fixtures/${name}`, import.meta.url),
      "utf8",
    ),
  );
const { tenantId, createRequests, problems } = read("bookings.examples.json");
const freeSlots = read("free-slots.examples.json").responses;
const anyResource = createRequests.anyResource.value;
const blocked = createRequests.blockedCustomer.value;

const input = (request, extra = {}) => ({
  customerId: request.customer.customerId,
  serviceId: request.serviceId,
  resourceId: request.resourceId ?? "",
  startAt: request.startAt,
  ...extra,
});

test("the body matches the fixture requests, any professional as null", () => {
  assert.deepEqual(bookingBody(input(anyResource)), {
    ok: true,
    body: anyResource,
  });
  assert.deepEqual(
    bookingBody(input(blocked, { acknowledgeBlockedCustomer: true })),
    { ok: true, body: createRequests.blockedAcknowledged.value },
  );
  const named = bookingBody(input(anyResource, { attendeeName: "  Ana " }));
  assert.equal(named.ok && named.body.attendeeName, "Ana");
  const blank = bookingBody(input(anyResource, { attendeeName: "  " }));
  assert.equal(blank.ok && "attendeeName" in blank.body, false);
});

test("an incomplete form names the fields to fix", () => {
  assert.deepEqual(
    bookingBody({ customerId: "", serviceId: "", resourceId: "", startAt: "" }),
    { ok: false, fields: ["customer", "serviceId", "startAt"] },
  );
});

const customers = read("customers.json");
const fresh = (newCustomer) => ({
  serviceId: anyResource.serviceId,
  resourceId: "",
  startAt: anyResource.startAt,
  newCustomer,
});

test("a new customer sends a trimmed name and a phone only when given", () => {
  assert.deepEqual(
    bookingBody(fresh({ fullName: "  Juan Pérez ", phone: " " })),
    {
      ok: true,
      body: {
        ...anyResource,
        customer: { newCustomer: { fullName: "Juan Pérez" } },
      },
    },
  );
  const phoned = bookingBody(
    fresh({ fullName: "Juan Pérez", phone: " +5491122334455 " }),
  );
  assert.deepEqual(phoned.ok && phoned.body.customer, {
    newCustomer: { fullName: "Juan Pérez", phone: "+5491122334455" },
  });
  assert.equal(phoned.ok && "customerId" in phoned.body.customer, false);
});

test("a new customer's empty name or invalid phone is named", () => {
  const blank = bookingBody(fresh({ fullName: "   ", phone: "" }));
  assert.deepEqual(blank, { ok: false, fields: ["fullName"] });
  assert.match(fieldsCopy(blank.ok ? [] : blank.fields), /nombre/);
  const phone = bookingBody(fresh({ fullName: "Juan", phone: "11 2233" }));
  assert.deepEqual(phone, { ok: false, fields: ["phone"] });
  assert.match(fieldsCopy(phone.ok ? [] : phone.fields), /E\.164/);
  assert.match(fieldsCopy(["customer"]), /cliente/);
});

test("a registered phone offers the existing customer with a new key", () => {
  const problem = customers.problems.phoneAlreadyRegistered;
  const failure = bookingFailure(problem.status, problem);
  const copy = createFailureCopy(failure);
  assert.equal(copy.action, "use-existing");
  assert.equal(copy.label, "Usar el cliente existente");
  assert.match(copy.message, /teléfono/);
  assert.equal(attemptAfter(attemptFor(null, anyResource), failure), null);
});

test("one key per intended booking, a new one for a changed request", () => {
  let n = 0;
  const makeKey = () => `ope-02-attempt-${++n}`.padEnd(16, "0");
  const first = attemptFor(null, anyResource, makeKey);
  assert.ok(idempotencyKeySchema.safeParse(first.key).success);
  assert.equal(attemptFor(first, { ...anyResource }, makeKey), first);
  const moved = attemptFor(first, { ...anyResource, startAt: "x" }, makeKey);
  assert.notEqual(moved.key, first.key);
  const real = attemptFor(null, anyResource);
  assert.ok(idempotencyKeySchema.safeParse(real.key).success);
});

test("only unstored failures keep the key", () => {
  const attempt = attemptFor(null, anyResource);
  const busy = bookingFailure(409, problems.resourceBusy.value);
  assert.equal(attemptAfter(attempt, busy), attempt);
  assert.equal(
    attemptAfter(attempt, { kind: "unavailable", retryWithSameKey: true }),
    attempt,
  );
  for (const name of [
    "slotUnavailable",
    "depositRequired",
    "customerBlocked",
  ]) {
    const { status } = problems[name].value;
    const failure = bookingFailure(status, problems[name].value);
    assert.equal(attemptAfter(attempt, failure), null, name);
  }
});

test("each create problem has Spanish copy and an action", () => {
  const expected = {
    customerBlocked: "acknowledge",
    depositRequired: "pick-service",
    bookingLeadNotMet: "pick-slot",
    outsideOpenHours: "pick-slot",
    slotUnavailable: "pick-slot",
    resourceBusy: "retry",
  };
  for (const [name, action] of Object.entries(expected)) {
    const problem = problems[name].value;
    const copy = createFailureCopy(bookingFailure(problem.status, problem));
    assert.equal(copy.action, action, name);
    assert.ok(copy.label && /[áéíóúñ]|turno|horario/i.test(copy.message));
  }
  const unknown = createFailureCopy(
    bookingFailure(422, { ...problems.depositRequired.value, reason: "nuevo" }),
  );
  // An unplanned refusal is generic Spanish: it never shows its code.
  assert.equal(unknown.action, "reload");
  assert.doesNotMatch(unknown.message, /deposit_required|422/);
  assert.match(unknown.message, /No pudimos/);
  assert.equal(createFailureCopy({ kind: "forbidden" }).action, "none");
  assert.equal(createFailureCopy({ kind: "not_found" }).action, "reload");
});

test("slots of a professional, or each start once for any", () => {
  const { items } = freeSlots.crossMidnight.value;
  assert.deepEqual(slotStarts(items, ""), [
    "2026-12-14T16:30:00Z",
    "2026-12-15T02:45:00Z",
  ]);
  assert.deepEqual(slotStarts(items, "51520da3-df5a-4b96-8310-aaedf568be9f"), [
    "2026-12-14T16:30:00Z",
  ]);
});

test("against the mock, resource_busy retries with the same key", async (t) => {
  const handle = createMockBookings();
  const server = createServer((request, response) => handle(request, response));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/v1/tenants/${tenantId}/bookings`;
  const post = async (attempt) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": attempt.key,
      },
      body: attempt.body,
    });
    return { status: response.status, body: await response.json() };
  };

  const built = bookingBody(
    input(anyResource, { attendeeName: "resource_busy" }),
  );
  assert.ok(built.ok);
  const attempt = attemptFor(null, built.body);
  const busy = await post(attempt);
  assert.equal(busy.status, 409);
  const kept = attemptAfter(attempt, bookingFailure(busy.status, busy.body));
  assert.equal(attemptFor(kept, built.body), attempt);
  assert.equal((await post(attempt)).status, 201);

  // A blocked customer: the acknowledged request is new, so is its key.
  const refused = attemptFor(null, bookingBody(input(blocked)).body);
  const first = await post(refused);
  assert.equal(first.status, 422);
  const after = attemptAfter(refused, bookingFailure(first.status, first.body));
  const acknowledged = bookingBody(
    input(blocked, { acknowledgeBlockedCustomer: true }),
  ).body;
  const retry = attemptFor(after, acknowledged);
  assert.notEqual(retry.key, refused.key);
  const created = await post(retry);
  assert.equal(created.status, 201);
  assert.equal(created.body.blockedException, true);
});

test("the customer search is checked before calling the API", () => {
  assert.deepEqual(customerSearch("   "), { ok: true, query: undefined });
  for (const text of ["a", " + ", "ñ"]) {
    const result = customerSearch(text);
    assert.equal(result.ok, false, text);
    assert.match(result.message, /al menos 2 caracteres/);
  }
  assert.match(CUSTOMER_SEARCH_HINT, /al menos 2 caracteres/);
  assert.match(CUSTOMER_SEARCH_HINT, /empezá con \+/);
  const tooLong = customerSearch("a".repeat(101));
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.message, /100 caracteres/);
  for (const text of ["Lu", " +549 ", "a".repeat(100), "😀😀"]) {
    const result = customerSearch(text);
    assert.equal(result.ok, true, text);
    assert.ok(
      customerListQuerySchema.safeParse({ query: result.query }).success,
    );
  }
  assert.deepEqual(customerSearch(" +549 "), { ok: true, query: "+549" });
  // Counted in characters, like the contract: 1 emoji is 2 UTF-16 units.
  assert.equal(customerSearch("😀").ok, false);
});

test("against the mock, a new customer's phone is unique", async (t) => {
  const handle = createMockBookings();
  const server = createServer((request, response) => handle(request, response));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/v1/tenants/${tenantId}/bookings`;
  const post = async (newCustomer) => {
    const built = bookingBody(fresh(newCustomer));
    assert.ok(built.ok);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": attemptFor(null, built.body).key,
      },
      body: JSON.stringify(built.body),
    });
    return { status: response.status, body: await response.json() };
  };

  const taken = await post({
    fullName: "Otra",
    phone: customers.customer.phone,
  });
  assert.equal(taken.status, 409);
  assert.equal(
    createFailureCopy(bookingFailure(409, taken.body)).action,
    "use-existing",
  );
  const created = await post({ fullName: "Juan", phone: "+5491122334455" });
  assert.equal(created.status, 201);
  assert.equal(created.body.booking.customer.fullName, "Juan");
  assert.equal(
    (await post({ fullName: "Juan B", phone: "+5491122334455" })).status,
    409,
  );
  assert.equal(
    (await post({ fullName: "Sin teléfono", phone: "" })).status,
    201,
  );
});
