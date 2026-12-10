import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { bookingPageSchema } from "@agendoxa/shared";
import { handleMockBookingsList } from "./mock-bookings-list.mjs";

const agendaFixture = JSON.parse(
  readFileSync(
    new URL("../../../packages/shared/fixtures/agenda.json", import.meta.url),
    "utf8",
  ),
);
const customersFixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/customers.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("GET /bookings filters by customerId, sorts, paginates, and isolates tenants", async (t) => {
  const server = createServer((req, res) => {
    if (!handleMockBookingsList(req, res)) {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const origin = `http://127.0.0.1:${server.address().port}`;
  const luciaId = customersFixture.customer.id;

  // Lucía has COMPLETED and CANCELLED bookings in the shared agenda fixture.
  const firstRes = await fetch(
    `${origin}/api/v1/tenants/${agendaFixture.tenantId}/bookings?customerId=${luciaId}&sort=-startAt&limit=1`,
  );
  assert.equal(firstRes.status, 200);
  assert.equal(firstRes.headers.get("cache-control"), "no-store");
  const page1 = bookingPageSchema.parse(await firstRes.json());
  assert.equal(page1.items.length, 1);
  assert.equal(page1.items[0].customer.id, luciaId);
  assert.equal(page1.items[0].status, "CANCELLED");
  assert.ok(page1.nextCursor);

  const secondRes = await fetch(
    `${origin}/api/v1/tenants/${agendaFixture.tenantId}/bookings?customerId=${luciaId}&sort=-startAt&limit=1&cursor=${encodeURIComponent(page1.nextCursor)}`,
  );
  assert.equal(secondRes.status, 200);
  const page2 = bookingPageSchema.parse(await secondRes.json());
  assert.equal(page2.items.length, 1);
  assert.equal(page2.items[0].status, "COMPLETED");
  assert.equal(page2.nextCursor, null);

  // Empty tenant and foreign tenant never leak primary tenant bookings.
  const emptyRes = await fetch(
    `${origin}/api/v1/tenants/${customersFixture.emptyTenantId}/bookings?customerId=${luciaId}`,
  );
  assert.equal(emptyRes.status, 200);
  assert.deepEqual(bookingPageSchema.parse(await emptyRes.json()), {
    items: [],
    nextCursor: null,
  });

  // Forbidden demo tenant returns 403 missing_permission.
  const forbiddenRes = await fetch(
    `${origin}/api/v1/tenants/00000000-0000-4000-8000-000000000097/bookings?customerId=${luciaId}`,
  );
  assert.equal(forbiddenRes.status, 403);

  // Unknown tenant returns 404.
  const unknownRes = await fetch(
    `${origin}/api/v1/tenants/00000000-0000-4000-8000-000000000999/bookings`,
  );
  assert.equal(unknownRes.status, 404);

  // Invalid customerId returns 400 validation.
  const invalidRes = await fetch(
    `${origin}/api/v1/tenants/${agendaFixture.tenantId}/bookings?customerId=not-a-uuid`,
  );
  assert.equal(invalidRes.status, 400);
});
