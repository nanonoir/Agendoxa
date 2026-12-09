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

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/bookings.examples.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const { queries, responses, problems } = fixture;

// Each test gets its own mock instance.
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
  const base = `http://127.0.0.1:${server.address().port}/api/v1/tenants/`;
  return async (path) => {
    const response = await fetch(base + path);
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
}

const list = (query) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query))
    for (const item of [value].flat()) search.append(name, item);
  return `${bookingsTenantId}/bookings?${search}`;
};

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
});
