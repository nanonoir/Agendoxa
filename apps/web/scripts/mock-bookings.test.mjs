import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  bookingDetailSchema,
  bookingEventListSchema,
  bookingPageSchema,
  problemSchema,
} from "@agendoxa/shared";
import {
  bookingsTenantId,
  createMockBookings,
  foreignTenantId,
} from "./mock-bookings.mjs";
import { customerDirectory, handleMockCustomers } from "./mock-customers.mjs";

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/bookings.examples.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const { queries, responses, createRequests, createResponses, problems } =
  fixture;
let keys = 0;
const newKey = () => `ope-02-test-key-${String(++keys).padStart(4, "0")}`;

// Each test gets its own mock: created bookings and keys do not leak.
async function serve(t, directory) {
  const handle = createMockBookings(directory);
  const server = createServer(async (request, response) => {
    if (
      !(await handle(request, response)) &&
      !(directory && (await handleMockCustomers(request, response)))
    ) {
      response.writeHead(599);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/tenants/`;
  return async (path, init) => {
    const response = await fetch(base + path, init);
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      body: text ? JSON.parse(text) : null,
    };
  };
}

const list = (query) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query))
    for (const item of [value].flat()) search.append(name, item);
  return `${bookingsTenantId}/bookings?${search}`;
};

const post = (body, key = newKey(), tenantId = bookingsTenantId) => [
  `${tenantId}/bookings`,
  {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  },
];

// Fields the mock generates on every creation.
const withoutGenerated = (detail) => ({
  ...detail,
  booking: { ...detail.booking, id: null },
  createdAt: null,
  updatedAt: null,
});

test("the fixture queries return the fixture pages", async (t) => {
  const get = await serve(t);
  for (const name of ["firstPage", "lastPage", "byCustomer", "empty"]) {
    const { status, body } = await get(list(queries[name]));
    assert.equal(status, 200, name);
    assert.deepEqual(
      bookingPageSchema.parse(body).items,
      responses[name].value.items,
      name,
    );
  }
});

test("the next cursor resumes in startAt and id order", async (t) => {
  const get = await serve(t);
  const first = await get(list(queries.firstPage));
  assert.ok(first.body.nextCursor);
  const last = await get(
    list({ ...queries.firstPage, cursor: first.body.nextCursor }),
  );
  assert.deepEqual(last.body, responses.lastPage.value);

  const all = await get(list({ limit: "100", sort: "-startAt" }));
  const starts = all.body.items.map(({ startAt }) => startAt);
  assert.deepEqual(starts, [...starts].sort().reverse());
  // Without status, CANCELLED and EXPIRED are listed too.
  for (const status of ["CANCELLED", "EXPIRED"])
    assert.ok(all.body.items.some((item) => item.status === status));
});

test("invalid queries answer 400 validation", async (t) => {
  const get = await serve(t);
  const reversed = await get(list(queries.reversed));
  assert.equal(reversed.status, 400);
  assert.deepEqual(reversed.body, problems.validation.value);

  for (const query of [{ q: "Lucía" }, { limit: "0" }, { status: "LATE" }]) {
    const { status, body } = await get(list(query));
    assert.equal(status, 400);
    assert.equal(problemSchema.parse(body).code, "validation");
  }
});

test("detail and history come from the fixture", async (t) => {
  const get = await serve(t);
  for (const [detail, events] of [
    ["detail", "events"],
    ["whatsappDetail", "whatsappEvents"],
  ]) {
    const { id } = responses[detail].value.booking;
    assert.deepEqual(
      (await get(`${bookingsTenantId}/bookings/${id}`)).body,
      responses[detail].value,
    );
    assert.deepEqual(
      (await get(`${bookingsTenantId}/bookings/${id}/events`)).body,
      responses[events].value,
    );
  }
});

test("every listed booking has a detail and a CREATED-first history", async (t) => {
  const get = await serve(t);
  const { body } = await get(list({ limit: "100" }));
  for (const booking of body.items) {
    const detail = await get(`${bookingsTenantId}/bookings/${booking.id}`);
    assert.deepEqual(bookingDetailSchema.parse(detail.body).booking, booking);
    const events = await get(
      `${bookingsTenantId}/bookings/${booking.id}/events`,
    );
    const [created, ...rest] = bookingEventListSchema.parse(events.body).items;
    assert.equal(created.eventType, "CREATED");
    assert.equal(created.fromStatus, null);
    assert.equal((rest.at(-1) ?? created).toStatus, booking.status);
    const times = [created, ...rest].map(({ occurredAt }) =>
      Date.parse(occurredAt),
    );
    assert.deepEqual(
      times,
      [...times].sort((x, y) => x - y),
    );
  }
});

test("other tenants and unknown bookings answer 404 without a reason", async (t) => {
  const get = await serve(t);
  const { id } = responses.detail.value.booking;
  for (const path of [
    `${foreignTenantId}/bookings`,
    `${foreignTenantId}/bookings/${id}`,
    `${foreignTenantId}/bookings/${id}/events`,
    `${bookingsTenantId}/bookings/00000000-0000-4000-8000-000000000999`,
  ]) {
    const { status, body } = await get(path);
    assert.equal(status, 404, path);
    assert.deepEqual(body, problems.notFound.value);
  }
  const create = await get(
    ...post(createRequests.anyResource.value, newKey(), foreignTenantId),
  );
  assert.equal(create.status, 404);
});

test("a creation answers 201 with the fixture detail and is listed", async (t) => {
  const get = await serve(t);
  const created = await get(...post(createRequests.anyResource.value));
  assert.equal(created.status, 201);
  assert.deepEqual(
    withoutGenerated(created.body),
    withoutGenerated(createResponses.anyResource.value),
  );
  const { id } = created.body.booking;
  assert.equal(
    created.headers.get("location"),
    `/api/v1/tenants/${bookingsTenantId}/bookings/${id}`,
  );
  assert.deepEqual(
    (await get(`${bookingsTenantId}/bookings/${id}`)).body,
    created.body,
  );
  const events = await get(`${bookingsTenantId}/bookings/${id}/events`);
  assert.deepEqual(
    events.body.items.map(({ eventType, fromStatus }) => [
      eventType,
      fromStatus,
    ]),
    [["CREATED", null]],
  );
  const page = await get(list({ ...queries.firstPage, limit: "100" }));
  assert.ok(page.body.items.some((item) => item.id === id));

  const specific = await get(...post(createRequests.specificResource.value));
  assert.equal(specific.status, 201);
  assert.equal(specific.body.booking.resource.name, "Martín");
  assert.equal(specific.body.booking.customer.fullName, "Juan Pérez");
});

test("a blocked customer needs the acknowledgement and a new key", async (t) => {
  const get = await serve(t);
  const key = newKey();
  const refused = await get(...post(createRequests.blockedCustomer.value, key));
  assert.equal(refused.status, 422);
  assert.deepEqual(refused.body, problems.customerBlocked.value);

  const sameKey = await get(
    ...post(createRequests.blockedAcknowledged.value, key),
  );
  assert.equal(sameKey.status, 409);
  assert.deepEqual(sameKey.body, problems.idempotencyKeyReused.value);

  const accepted = await get(...post(createRequests.blockedAcknowledged.value));
  assert.equal(accepted.status, 201);
  assert.deepEqual(
    withoutGenerated(accepted.body),
    withoutGenerated(createResponses.blockedAcknowledged.value),
  );
});

test("the same key and body replay the stored answer", async (t) => {
  const get = await serve(t);
  const key = newKey();
  const first = await get(...post(createRequests.anyResource.value, key));
  const again = await get(...post(createRequests.anyResource.value, key));
  assert.equal(again.status, 201);
  assert.deepEqual(again.body, first.body);
  const { body } = await get(list({ limit: "100" }));
  assert.equal(
    body.items.filter((item) => item.id === first.body.booking.id).length,
    1,
  );
});

test("attendee names reach each refusal of the fixture", async (t) => {
  const get = await serve(t);
  for (const [reason, name] of [
    ["deposit_required", "depositRequired"],
    ["booking_lead_not_met", "bookingLeadNotMet"],
    ["outside_open_hours", "outsideOpenHours"],
    ["slot_unavailable", "slotUnavailable"],
  ]) {
    const body = { ...createRequests.anyResource.value, attendeeName: reason };
    const { status, body: problem } = await get(...post(body));
    assert.equal(status, problems[name].value.status, reason);
    assert.deepEqual(problem, problems[name].value);
  }
});

test("resource_busy is not stored, so the same key retries", async (t) => {
  const get = await serve(t);
  const key = newKey();
  const body = {
    ...createRequests.anyResource.value,
    attendeeName: "resource_busy",
  };
  const busy = await get(...post(body, key));
  assert.equal(busy.status, 409);
  assert.deepEqual(busy.body, problems.resourceBusy.value);
  const retried = await get(...post(body, key));
  assert.equal(retried.status, 201);
});

test("creation validates the key and the body", async (t) => {
  const get = await serve(t);
  const [path, init] = post(createRequests.anyResource.value);
  const noKey = await get(path, { ...init, headers: {} });
  assert.equal(noKey.status, 400);
  assert.deepEqual(
    problemSchema.parse(noKey.body).errors.map(({ path }) => path),
    ["/Idempotency-Key"],
  );
  const extra = await get(
    ...post({ ...createRequests.anyResource.value, deposit: {} }),
  );
  assert.equal(extra.status, 400);
  const unknown = await get(
    ...post({
      ...createRequests.anyResource.value,
      serviceId: "00000000-0000-4000-8000-000000000999",
    }),
  );
  assert.equal(unknown.status, 404);
});

const customers = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/customers.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const withNew = (newCustomer) => ({
  ...createRequests.anyResource.value,
  customer: { newCustomer },
});

test("a new customer gets a minimal record, with or without phone", async (t) => {
  const get = await serve(t);
  for (const newCustomer of [
    { fullName: "Juan Pérez" },
    { fullName: "Ana Nueva", phone: "+5491122334455" },
  ]) {
    const created = await get(...post(withNew(newCustomer)));
    assert.equal(created.status, 201);
    assert.equal(created.body.booking.status, "CONFIRMED");
    assert.equal(created.body.booking.customer.fullName, newCustomer.fullName);
    assert.notEqual(
      created.body.booking.customer.id,
      createResponses.anyResource.value.booking.customer.id,
    );
  }
});

test("a registered phone answers 409 and is stored for its key", async (t) => {
  const get = await serve(t);
  const problem = customers.problems.phoneAlreadyRegistered;
  const key = newKey();
  const body = withNew({ fullName: "Otra", phone: customers.customer.phone });
  const taken = await get(...post(body, key));
  assert.equal(taken.status, 409);
  assert.deepEqual(taken.body, problem);
  assert.deepEqual((await get(...post(body, key))).body, problem);
  const { body: page } = await get(list({ limit: "100" }));
  assert.ok(page.items.every(({ customer }) => customer.fullName !== "Otra"));

  const phone = "+5491100000001";
  const first = await get(...post(withNew({ fullName: "Uno", phone })));
  assert.equal(first.status, 201);
  const again = await get(...post(withNew({ fullName: "Dos", phone })));
  assert.equal(again.status, 409);
  assert.equal(again.body.reason, "phone_already_registered");
});

test("customerId and newCustomer together answer 400 validation", async (t) => {
  const get = await serve(t);
  const { customerId } = createRequests.anyResource.value.customer;
  const newCustomer = { fullName: "Juan Pérez" };
  for (const body of [
    {
      ...createRequests.anyResource.value,
      customer: { customerId, newCustomer },
    },
    { ...createRequests.anyResource.value, newCustomer },
  ]) {
    const refused = await get(...post(body));
    assert.equal(refused.status, 400);
    assert.equal(problemSchema.parse(refused.body).code, "validation");
  }
});

test("with the customer directory, new customers are read and searched there", async (t) => {
  const get = await serve(t, customerDirectory);
  const directory = `${bookingsTenantId}/customers`;
  const idempotent = (body) => ({
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": newKey(),
    },
    body: JSON.stringify(body),
  });
  const phone = "+5491177770001";
  for (const newCustomer of [
    { fullName: "Sin Teléfono" },
    { fullName: "Con Teléfono", phone },
  ]) {
    const created = await get(...post(withNew(newCustomer)));
    assert.equal(created.status, 201);
    const { id } = created.body.booking.customer;
    const record = await get(`${directory}/${id}`);
    assert.equal(record.status, 200);
    assert.equal(record.body.fullName, newCustomer.fullName);
    assert.equal(record.body.phone, newCustomer.phone ?? null);
  }
  const found = await get(`${directory}?query=${encodeURIComponent(phone)}`);
  assert.deepEqual(
    found.body.items.map(({ fullName }) => fullName),
    ["Con Teléfono"],
  );

  const again = await get(...post(withNew({ fullName: "Otro", phone })));
  assert.equal(again.status, 409);
  assert.equal(again.body.reason, "phone_already_registered");
  const byDirectory = await get(
    directory,
    idempotent({ fullName: "Otro", phone }),
  );
  assert.equal(byDirectory.status, 409);
  const unchanged = await get(
    `${directory}?query=${encodeURIComponent(phone)}`,
  );
  assert.deepEqual(unchanged.body, found.body);

  const other = "+5491177770002";
  assert.equal(
    (await get(directory, idempotent({ fullName: "Directo", phone: other })))
      .status,
    201,
  );
  const taken = await get(...post(withNew({ fullName: "Otro", phone: other })));
  assert.equal(taken.status, 409);
});
