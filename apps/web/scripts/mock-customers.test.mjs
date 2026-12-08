import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { handleMockCustomers } from "./mock-customers.mjs";

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/customers.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("customer POSTs reject invalid idempotency keys without changing state", async (t) => {
  const server = createServer(handleMockCustomers);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const base =
    "http://127.0.0.1:" +
    server.address().port +
    "/api/v1/tenants/" +
    fixture.tenantId +
    "/customers";
  const customer = base + "/" + fixture.blockedCustomer.id;
  const restrictions = customer + "/restrictions";
  const operations = [
    { url: base, body: fixture.create, stateUrl: base },
    {
      url: restrictions,
      body: fixture.applyRestriction,
      stateUrl: restrictions,
    },
    {
      url: restrictions + "/current/removal",
      body: fixture.removeRestriction,
      stateUrl: restrictions,
    },
  ];
  const invalidKeys = [undefined, "", "a".repeat(129), "invalid.key-format"];

  for (const { url, body, stateUrl } of operations) {
    const originalState = await (await fetch(stateUrl)).json();
    for (const key of invalidKeys) {
      const headers = { "Content-Type": "application/json" };
      if (key !== undefined) headers["Idempotency-Key"] = key;

      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400);
      assert.equal(
        response.headers.get("content-type"),
        "application/problem+json",
      );
      const problem = await response.json();
      assert.equal(problem.code, "validation");
      assert.equal(problem.errors[0].path, "/Idempotency-Key");
      assert.equal(response.headers.get("x-request-id"), problem.requestId);
      assert.deepEqual(await (await fetch(stateUrl)).json(), originalState);
    }
  }
});
