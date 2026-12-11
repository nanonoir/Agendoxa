import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const aliases = new Map([
  ["@/lib/api/profile-request", "../src/lib/api/profile-request.ts"],
  ["@/lib/api/session-client", "../src/lib/api/session-client.ts"],
]);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const path = aliases.get(specifier);
    return nextResolve(
      path ? new URL(path, import.meta.url).href : specifier,
      context,
    );
  },
});
const { writeProfileFromBrowser } =
  await import("../src/app/crm/[tenantId]/settings/profile-client.ts");
const { buildProfileUpdate } =
  await import("../src/lib/api/profile-request.ts");
hooks.deregister();

const tenant = "00000000-0000-4000-8000-000000000001";
const userA = "00000000-0000-4000-8000-000000000002";
const userB = "00000000-0000-4000-8000-000000000003";
const profile = {
  id: tenant,
  name: "Nuevo",
  slug: "demo",
  timezone: "America/Argentina/Buenos_Aires",
  currency: "ARS",
  branding: null,
};
const session = (id = userA) =>
  Response.json({
    user: { id, email: "a@example.test", fullName: "A" },
    memberships: [],
    csrfToken: `csrf-${id}`,
  });
// The canonical transport resolves its paths against the page origin.
globalThis.location = new URL("http://localhost:3000");
const mockFetch = (t, ...responses) =>
  t.mock.method(globalThis, "fetch", async () => {
    const reply = responses.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  });
const status = (code) => new Response(null, { status: code });

test("PATCH uses the same-origin transport with the current CSRF", async (t) => {
  const fetch = mockFetch(t, session(), Response.json(profile));
  const result = await writeProfileFromBrowser(tenant, userA, {
    name: "Nuevo",
  });
  assert.deepEqual(result, { kind: "saved", profile });
  const [, [url, init]] = fetch.mock.calls.map((c) => c.arguments);
  assert.equal(url.pathname, `/api/v1/tenants/${tenant}`);
  assert.equal(init.method, "PATCH");
  assert.equal(init.credentials, "same-origin");
  assert.equal(new Headers(init.headers).get("x-csrf-token"), `csrf-${userA}`);
  assert.deepEqual(JSON.parse(init.body), { name: "Nuevo" });
});

test("a foreign identity never writes", async (t) => {
  const fetch = mockFetch(t, session(userB));
  const result = await writeProfileFromBrowser(tenant, userA, { name: "X" });
  assert.equal(result.kind, "error");
  assert.equal(fetch.mock.callCount(), 1);
});

test("401 is definite; 503 is uncertain and never signs out", async (t) => {
  mockFetch(t, session(), status(401), session(), status(503), status(401));
  const gone = await writeProfileFromBrowser(tenant, userA, { name: "X" });
  assert.equal(gone.signedOut, true);
  const unknown = await writeProfileFromBrowser(tenant, userA, { name: "X" });
  assert.equal(unknown.kind, "error");
  assert.equal(unknown.signedOut, undefined);
  const noSession = await writeProfileFromBrowser(tenant, userA, { name: "X" });
  assert.equal(noSession.signedOut, true);
});

for (const reply of [408, 500, 502, 599, "network"]) {
  test(`session or write ${reply} is uncertain and never signs out`, async (t) => {
    const failure = () =>
      reply === "network" ? new Error("Disconnected") : status(reply);
    const fetch = mockFetch(t, failure(), session(), failure());
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await writeProfileFromBrowser(tenant, userA, {
        name: "X",
      });
      assert.equal(result.kind, "error");
      assert.equal(result.signedOut, undefined);
    }
    assert.equal(fetch.mock.callCount(), 3);
  });
}

test("a mismatched answer is not reported as saved", async (t) => {
  mockFetch(t, session(), Response.json({ ...profile, id: userB }));
  const result = await writeProfileFromBrowser(tenant, userA, { name: "X" });
  assert.equal(result.kind, "error");
});

test("buildProfileUpdate sends only provided fields", () => {
  const form = new FormData();
  form.set("branding", "  ");
  assert.deepEqual(buildProfileUpdate(form), {
    ok: true,
    update: { branding: null },
  });
  assert.equal(buildProfileUpdate(new FormData()).empty, true);
});
