import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { internalNoticePageSchema, problemSchema } from "@agendoxa/shared";
import {
  handleMockInternalNotices,
  internalNoticesDemoTenants,
} from "./mock-internal-notices.mjs";

test("NOT-01 mock endpoint serves shared fixture for OPE-05 and rejects unknown queries", async (t) => {
  const server = createServer((req, res) => {
    if (!handleMockInternalNotices(req, res)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const base = `http://127.0.0.1:${server.address().port}/api/v1/tenants`;

  const ok = await fetch(
    `${base}/${internalNoticesDemoTenants.withNotices}/internal-notices`,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const page = internalNoticePageSchema.parse(await ok.json());
  assert.equal(page.items.length, 3);

  const filtered = await fetch(
    `${base}/${internalNoticesDemoTenants.withNotices}/internal-notices?operation=CANCEL`,
  );
  assert.equal(filtered.status, 200);
  const cancelPage = internalNoticePageSchema.parse(await filtered.json());
  assert.equal(cancelPage.items.length, 1);
  assert.equal(cancelPage.items[0].operation, "CANCEL");

  const empty = await fetch(
    `${base}/${internalNoticesDemoTenants.empty}/internal-notices`,
  );
  assert.equal(empty.status, 200);
  assert.deepEqual(
    internalNoticePageSchema.parse(await empty.json()).items,
    [],
  );

  // `status=UNKNOWN` is explicitly NOT part of NOT-01 (API-DM-27).
  const rejected = await fetch(
    `${base}/${internalNoticesDemoTenants.withNotices}/internal-notices?status=UNKNOWN`,
  );
  assert.equal(rejected.status, 400);
  assert.equal(problemSchema.parse(await rejected.json()).code, "validation");

  const unknownTenant = await fetch(
    `${base}/00000000-0000-4000-8000-000000009999/internal-notices`,
  );
  assert.equal(unknownTenant.status, 404);
});
