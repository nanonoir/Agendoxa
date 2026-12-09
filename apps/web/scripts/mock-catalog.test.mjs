import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  problemSchema,
  resourceListSchema,
  resourceSchema,
  serviceListSchema,
  serviceSchema,
} from "@agendoxa/shared";
import {
  catalogDemoTenants,
  createMockCatalogHandler,
} from "./mock-catalog.mjs";

const ACTIVE_SERVICE = "8b1d3f5a-7c9e-4b2d-8f1a-3c5e7a9b1d3f";
const INACTIVE_SERVICE = "8ad709b7-5c51-47fa-809a-9a17ed0522ef";
const ACTIVE_RESOURCE = "1f3a5c7e-9b2d-4f6a-8c1e-3a5c7e9b2d4f";
const INACTIVE_RESOURCE = "ffd210f8-7dcc-483d-8c43-2826ee41bf85";
const SECOND_ACTIVE_RESOURCE = "4c6e8a0b-2d4f-4a6c-8e0a-2b4c6d8e0f12";

test("CFG-02 catalog mock enforces CON-02 §7.3 schemas, idempotency, deactivation without delete, permissions, and compatibility rules", async (t) => {
  const server = createServer(createMockCatalogHandler());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const base = `http://127.0.0.1:${server.address().port}/api/v1/tenants`;
  const editable = `${base}/${catalogDemoTenants.editable}`;
  const readonly = `${base}/${catalogDemoTenants.readonly}`;

  // 1. Default includeInactive=false hides inactive items; includeInactive=true returns history.
  const activeServices = serviceListSchema.parse(
    await (await fetch(`${editable}/services`)).json(),
  );
  assert.equal(activeServices.items.length, 1);
  assert.equal(activeServices.items[0].id, ACTIVE_SERVICE);

  const allServices = serviceListSchema.parse(
    await (await fetch(`${editable}/services?includeInactive=true`)).json(),
  );
  assert.equal(allServices.items.length, 2);

  // 2. Read-only Staff can read but gets 403 missing_permission on mutations.
  const readonlyList = await fetch(`${readonly}/services`);
  assert.equal(readonlyList.status, 200);

  const forbiddenCreate = await fetch(`${readonly}/services`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "cfg02-readonly-attempt-01",
    },
    body: JSON.stringify({
      name: "Barba",
      durationMinutes: 15,
      price: "4500.00",
    }),
  });
  assert.equal(forbiddenCreate.status, 403);
  assert.equal(
    problemSchema.parse(await forbiddenCreate.json()).reason,
    "missing_permission",
  );

  // 3. POST /services requires valid Idempotency-Key, replays same body, rejects different body with 409.
  const missingKey = await fetch(`${editable}/services`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Barba",
      durationMinutes: 15,
      price: "4500.00",
    }),
  });
  assert.equal(missingKey.status, 400);

  const key = "cfg02-create-service-key-01";
  const payload = { name: "Barba", durationMinutes: 15, price: "4500.00" };
  const createdRes = await fetch(`${editable}/services`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(payload),
  });
  assert.equal(createdRes.status, 201);
  const created = serviceSchema.parse(await createdRes.json());

  const replayedRes = await fetch(`${editable}/services`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(payload),
  });
  assert.equal(replayedRes.status, 201);
  assert.equal(serviceSchema.parse(await replayedRes.json()).id, created.id);

  const reusedKeyRes = await fetch(`${editable}/services`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({
      name: "Otro servicio",
      durationMinutes: 20,
      price: "5000.00",
    }),
  });
  assert.equal(reusedKeyRes.status, 409);
  assert.equal(
    problemSchema.parse(await reusedKeyRes.json()).reason,
    "idempotency_key_reused",
  );

  // 4. No destructive DELETE on services or resources; PATCH deactivates while preserving history.
  const deleteService = await fetch(`${editable}/services/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(deleteService.status, 405);

  const deactivateRes = await fetch(`${editable}/services/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ isActive: false }),
  });
  assert.equal(deactivateRes.status, 200);
  assert.equal(serviceSchema.parse(await deactivateRes.json()).isActive, false);

  // 5. Create and update resource; kind cannot be mutated in PATCH (strict schema rejects unknown field).
  const createdResourceRes = await fetch(`${editable}/resources`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "cfg02-create-resource-key-01",
    },
    body: JSON.stringify({
      name: "Sala 2",
      kind: "PHYSICAL",
      preferenceOrder: null,
    }),
  });
  assert.equal(createdResourceRes.status, 201);
  const createdResource = resourceSchema.parse(await createdResourceRes.json());

  const illegalKindPatch = await fetch(
    `${editable}/resources/${createdResource.id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "PROFESSIONAL" }),
    },
  );
  assert.equal(illegalKindPatch.status, 400);

  // 6. Compatibility: link active and inactive pairs idempotently (204), unlink idempotently (204), reject missing pair (404).
  const inactiveResourceLink = await fetch(
    `${editable}/services/${ACTIVE_SERVICE}/resources/${INACTIVE_RESOURCE}`,
    { method: "PUT" },
  );
  assert.equal(inactiveResourceLink.status, 204);

  const inactiveServiceLink = await fetch(
    `${editable}/services/${INACTIVE_SERVICE}/resources/${ACTIVE_RESOURCE}`,
    { method: "PUT" },
  );
  assert.equal(inactiveServiceLink.status, 204);

  const missingPairLink = await fetch(
    `${editable}/services/${ACTIVE_SERVICE}/resources/00000000-0000-4000-8000-000000009999`,
    { method: "PUT" },
  );
  assert.equal(missingPairLink.status, 404);

  const unlinkInactiveResource = await fetch(
    `${editable}/services/${ACTIVE_SERVICE}/resources/${INACTIVE_RESOURCE}`,
    { method: "DELETE" },
  );
  assert.equal(unlinkInactiveResource.status, 204);

  const linkRes = await fetch(
    `${editable}/services/${ACTIVE_SERVICE}/resources/${SECOND_ACTIVE_RESOURCE}`,
    { method: "PUT" },
  );
  assert.equal(linkRes.status, 204);

  // Repeating PUT is idempotent (CON-02 §7.3).
  const linkAgainRes = await fetch(
    `${editable}/services/${ACTIVE_SERVICE}/resources/${SECOND_ACTIVE_RESOURCE}`,
    { method: "PUT" },
  );
  assert.equal(linkAgainRes.status, 204);

  const linkedList = resourceListSchema.parse(
    await (
      await fetch(`${editable}/services/${ACTIVE_SERVICE}/resources`)
    ).json(),
  );
  assert.equal(linkedList.items.length, 2);

  const unlinkRes = await fetch(
    `${editable}/services/${ACTIVE_SERVICE}/resources/${SECOND_ACTIVE_RESOURCE}`,
    { method: "DELETE" },
  );
  assert.equal(unlinkRes.status, 204);

  const afterUnlink = resourceListSchema.parse(
    await (
      await fetch(`${editable}/services/${ACTIVE_SERVICE}/resources`)
    ).json(),
  );
  assert.equal(afterUnlink.items.length, 1);
  assert.equal(afterUnlink.items[0].id, ACTIVE_RESOURCE);
});
