import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  handleMockPublicBusiness,
  publicBusinesses,
} from "./mock-public-business.mjs";

async function startServer(t) {
  const server = createServer((request, response) => {
    if (handleMockPublicBusiness(request, response)) return;
    response.writeHead(418);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/v1/public/businesses`;
}

test("demo profiles follow the landing contract shape", () => {
  const scopes = new Set();
  for (const profile of publicBusinesses.values()) {
    assert.deepEqual(Object.keys(profile).sort(), [
      "branding",
      "location",
      "name",
      "regularHours",
      "slug",
      "timezone",
      "whatsappLinks",
    ]);
    if (profile.location?.mapsUrl) {
      assert.match(profile.location.mapsUrl, /^https:\/\//);
    }
    for (const link of profile.whatsappLinks) {
      scopes.add(link.scope);
      assert.match(link.url, /^https:\/\/wa\.me\/[0-9]{8,15}$/);
      if (link.scope === "GENERAL") assert.equal(link.resources.length, 0);
      else assert.ok(link.resources.length > 0);
    }
    for (const { startTime, endTime } of profile.regularHours) {
      assert.ok(startTime < endTime);
    }
  }
  assert.deepEqual([...scopes].sort(), ["GENERAL", "RESOURCE"]);
});

test("a known slug returns a cacheable public profile without cookies", async (t) => {
  const base = await startServer(t);
  const response = await fetch(`${base}/demo-barber`, {
    headers: { Cookie: "agendoxa_session=ignored" },
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.deepEqual(await response.json(), publicBusinesses.get("demo-barber"));
});

test("an unknown slug returns the contract 404 problem", async (t) => {
  const base = await startServer(t);
  const response = await fetch(`${base}/unknown-business`);

  assert.equal(response.status, 404);
  assert.equal(
    response.headers.get("content-type"),
    "application/problem+json",
  );
  assert.equal((await response.json()).code, "not_found");
});

test("other methods and paths are left to the next handler", async (t) => {
  const base = await startServer(t);

  assert.equal(
    (await fetch(`${base}/demo-barber`, { method: "POST" })).status,
    418,
  );
  assert.equal((await fetch(`${base}/demo-barber/services`)).status, 418);
});
