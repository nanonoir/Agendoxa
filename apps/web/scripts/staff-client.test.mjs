import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Resolve the two web aliases so Node runs the real client and transport.
const aliases = new Map([
  ["@/lib/api/staff-request", "../src/lib/api/staff-request.ts"],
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
const { writeStaffFromBrowser } =
  await import("../src/app/crm/[tenantId]/settings/staff/staff-client.ts");
hooks.deregister();

const tenant = "00000000-0000-4000-8000-000000000001";
const adminA = "00000000-0000-4000-8000-000000000002";
const adminB = "00000000-0000-4000-8000-000000000003";
const sessionPath = "/api/v1/session";
// The canonical transport resolves its paths against the page origin.
globalThis.location = new URL("http://localhost:3000");
const rolesPath = `/api/v1/tenants/${tenant}/roles`;

const session = (id = adminA, csrfToken = `csrf-for-${id}`) =>
  Response.json({
    user: { id, email: "admin@example.test", fullName: "Admin" },
    memberships: [],
    csrfToken,
  });
const response = (status) => new Response(null, { status });
const create = (name = "Recepción") => ({
  ok: true,
  method: "POST",
  path: "/roles",
  body: { name },
  success: "Rol creado.",
});
const mockFetch = (t, ...responses) =>
  t.mock.method(globalThis, "fetch", async () => responses.shift());
const routes = (fetch) =>
  fetch.mock.calls.map(({ arguments: [url, init] }) => [
    init.method,
    url.pathname,
  ]);

test("session 503 keeps a same-body key; session 401 clears it and signs out", async (t) => {
  const fetch = mockFetch(
    t,
    session(),
    response(503),
    response(503),
    response(401),
  );
  const pending = { current: null };
  const attempt = () =>
    writeStaffFromBrowser(tenant, adminA, create(), pending);
  await attempt();
  const key = pending.current.key;
  const unavailable = await attempt();
  assert.equal(unavailable.kind, "error");
  assert.equal(unavailable.signedOut, undefined);
  assert.equal(pending.current.key, key);

  const unauthorized = await attempt();
  assert.equal(unauthorized.signedOut, true);
  assert.equal(pending.current, null);
  assert.deepEqual(routes(fetch), [
    ["GET", sessionPath],
    ["POST", rolesPath],
    ["GET", sessionPath],
    ["GET", sessionPath],
  ]);
});

test("write 503 reuses a same-body key; changed body and definite replies stop reuse", async (t) => {
  const fetch = mockFetch(
    t,
    session(adminA, "csrf-1"),
    response(503),
    session(adminA, "csrf-2"),
    response(503),
    session(adminA, "csrf-3"),
    response(401),
    session(adminA, "csrf-4"),
    response(201),
  );
  const pending = { current: null };
  const attempt = (name) =>
    writeStaffFromBrowser(tenant, adminA, create(name), pending);

  const uncertain = await attempt();
  assert.equal(uncertain.kind, "error");
  assert.equal(uncertain.signedOut, undefined);
  const first = pending.current.key;
  await attempt();
  assert.equal(pending.current.key, first);
  assert.equal((await attempt("Caja")).signedOut, true);
  assert.equal(pending.current, null);
  assert.equal((await attempt("Caja")).kind, "ok");
  assert.equal(pending.current, null);

  assert.deepEqual(
    routes(fetch),
    Array.from({ length: 4 }, () => [
      ["GET", sessionPath],
      ["POST", rolesPath],
    ]).flat(),
  );
  const writes = fetch.mock.calls.filter(
    ({ arguments: [, init] }) => init.method === "POST",
  );
  const header = (name) =>
    writes.map(({ arguments: [, init] }) =>
      new Headers(init.headers).get(name),
    );
  const keys = header("idempotency-key");
  assert.deepEqual(keys.slice(0, 2), [first, first]);
  assert.equal(new Set(keys).size, 3);
  // Each write carries the token read right before it, never a stored one.
  assert.deepEqual(header("x-csrf-token"), [
    "csrf-1",
    "csrf-2",
    "csrf-3",
    "csrf-4",
  ]);
  assert.deepEqual(
    writes.map(({ arguments: [, init] }) => JSON.parse(init.body)),
    [create().body, create().body, create("Caja").body, create("Caja").body],
  );
});

test("a form rendered for Admin A does not write using Admin B's fresh session", async (t) => {
  const fetch = mockFetch(t, session(adminB));
  const pending = { current: null };
  const result = await writeStaffFromBrowser(tenant, adminA, create(), pending);
  assert.deepEqual(result, {
    kind: "error",
    message: "La sesión cambió. Recargá la página antes de continuar.",
  });
  assert.equal(pending.current, null);
  assert.deepEqual(routes(fetch), [["GET", sessionPath]]);
});

test("a create sends a valid key from Web Crypto without randomUUID", async (t) => {
  const browserCrypto = {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  };
  t.mock.getter(globalThis, "crypto", () => browserCrypto);
  const random = t.mock.method(browserCrypto, "getRandomValues");
  const fetch = mockFetch(t, session(), response(201));

  const result = await writeStaffFromBrowser(tenant, adminA, create(), {
    current: null,
  });
  assert.equal(result.kind, "ok");
  assert.equal(random.mock.callCount(), 1);
  assert.deepEqual(routes(fetch), [
    ["GET", sessionPath],
    ["POST", rolesPath],
  ]);
  const init = fetch.mock.calls[1].arguments[1];
  assert.match(
    new Headers(init.headers).get("idempotency-key"),
    /^[A-Za-z0-9_-]{16,128}$/,
  );
});

for (const status of [408, 500, 502, 599, "network", "in progress"]) {
  test(`create with ${status} retains its key until a definite refusal`, async (t) => {
    const inProgress = Response.json(
      {
        type: "about:blank",
        title: "Conflict",
        status: 409,
        code: "conflict",
        reason: "idempotency_request_in_progress",
        requestId: "test",
      },
      { status: 409 },
    );
    const replies = [
      session(),
      status === "in progress"
        ? inProgress
        : typeof status === "number"
          ? response(status)
          : new Error("Disconnected"),
      session(),
      response(409),
    ];
    const fetch = t.mock.method(globalThis, "fetch", async () => {
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    });
    const pending = { current: null };
    const attempt = () =>
      writeStaffFromBrowser(tenant, adminA, create(), pending);

    const uncertain = await attempt();
    assert.equal(uncertain.kind, "error");
    assert.equal(uncertain.signedOut, undefined);
    assert.deepEqual(routes(fetch), [
      ["GET", sessionPath],
      ["POST", rolesPath],
    ]);
    const sentKey = ({ arguments: [, init] }) =>
      new Headers(init.headers).get("idempotency-key");
    const key = sentKey(fetch.mock.calls[1]);
    assert.ok(key);
    assert.equal(pending.current?.key, key);

    const refusal = await attempt();
    assert.equal(refusal.kind, "error");
    assert.equal(refusal.signedOut, undefined);
    assert.equal(pending.current, null);
    assert.deepEqual(routes(fetch), [
      ["GET", sessionPath],
      ["POST", rolesPath],
      ["GET", sessionPath],
      ["POST", rolesPath],
    ]);
    assert.equal(sentKey(fetch.mock.calls[3]), key);
  });
}
