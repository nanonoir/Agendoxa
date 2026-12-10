import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  freeSlotListSchema,
  problemSchema,
  resourceListSchema,
  serviceListSchema,
} from "@agendoxa/shared";
import { freeSlotsTenantId, handleMockFreeSlots } from "./mock-free-slots.mjs";

// RES-02 free-slots fixture (#204) served for the OPE-02 booking form.
const { queries, responses, problems } = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/free-slots.examples.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

async function serve(t) {
  const server = createServer((request, response) => {
    if (!handleMockFreeSlots(request, response)) {
      response.writeHead(599);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  return async (endpoint, tenantId = freeSlotsTenantId) => {
    const response = await fetch(
      `http://127.0.0.1:${port}/api/v1/tenants/${tenantId}${endpoint}`,
    );
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
}

const slotsPath = (query) => `/free-slots?${new URLSearchParams(query)}`;

test("each fixture query returns its fixture response", async (t) => {
  const get = await serve(t);
  for (const name of ["any", "specific", "empty", "crossMidnight"]) {
    const { status, body } = await get(slotsPath(queries[name]));
    assert.equal(status, 200, name);
    assert.deepEqual(freeSlotListSchema.parse(body), responses[name].value);
  }
  const max = await get(slotsPath(queries.maxRange));
  assert.equal(max.status, 200);
  assert.equal(max.body.items.length, 3);
});

test("invalid ranges answer the fixture problems", async (t) => {
  const get = await serve(t);
  const large = await get(slotsPath(queries.rangeTooLarge));
  assert.equal(large.status, 400);
  assert.equal(problemSchema.parse(large.body).reason, "range_too_large");
  const reversed = await get(slotsPath(queries.reversed));
  assert.equal(reversed.status, 400);
  assert.deepEqual(reversed.body.errors, problems.validation.value.errors);
});

test("an unknown service or resource is 404", async (t) => {
  const get = await serve(t);
  const unknown = "00000000-0000-4000-8000-000000000001";
  for (const query of [
    { ...queries.any, serviceId: unknown },
    { ...queries.any, resourceId: unknown },
  ]) {
    const { status, body } = await get(slotsPath(query));
    assert.equal(status, 404);
    assert.equal(body.requestId, problems.resourceUnavailable.value.requestId);
  }
});

test("services and compatible resources feed the form", async (t) => {
  const get = await serve(t);
  const active = serviceListSchema.parse((await get("/services")).body);
  assert.deepEqual(
    active.items.map(({ name }) => name),
    ["Corte"],
  );
  const all = await get("/services?includeInactive=true");
  assert.equal(all.body.items.length, 2);
  const serviceId = queries.any.serviceId;
  const resources = resourceListSchema.parse(
    (await get(`/services/${serviceId}/resources`)).body,
  );
  assert.deepEqual(
    resources.items.map(({ name }) => name),
    ["Martín", "Lucas"],
  );
});

test("other tenants and paths are left to the next handler", async (t) => {
  const get = await serve(t);
  const foreign = await get(
    "/services",
    "00000000-0000-4000-8000-000000000098",
  );
  assert.equal(foreign.status, 599);
  assert.equal((await get("/agenda")).status, 599);
});
