import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { createMockSessionHandler } from "./mock-session.mjs";
import {
  fetchCurrentSession,
  newIdempotencyKey,
  revokeOtherSessionsBrowser,
  sameOriginRequest,
  signInBrowser,
  signOutBrowser,
} from "../src/lib/api/session-client.ts";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery";
const realFetch = globalThis.fetch;

async function startServer(onRequest) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    onRequest(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    requests,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Emulates the browser: relative URLs against the page origin, a one-cookie
// jar and the Origin header of a same-origin page. Records fetch options.
function installBrowser(baseUrl) {
  const calls = [];
  let cookie = "";
  globalThis.location = new URL(baseUrl);
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    const resolved = new URL(url, baseUrl);
    assert.equal(resolved.origin, baseUrl);
    const headers = new Headers(init.headers);
    headers.set("Origin", ORIGIN);
    if (cookie) headers.set("Cookie", cookie);
    const response = await realFetch(resolved, {
      ...init,
      headers,
      redirect: init.redirect,
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) {
      const pair = setCookie.split(";", 1)[0];
      cookie = /=$/.test(pair) ? "" : pair;
    }
    return response;
  };
  return calls;
}

test.afterEach(() => {
  globalThis.fetch = realFetch;
  delete globalThis.location;
});

test("live primitive: no-store, same-origin, manual redirect, CSRF + Idempotency-Key, JSON body", async (t) => {
  const server = await startServer((req, res) => {
    if (req.url === "/api/v1/redirect") {
      res.writeHead(302, { Location: "/elsewhere" }).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  t.after(server.close);
  const calls = installBrowser(server.baseUrl);

  const key = newIdempotencyKey();
  for (const method of ["PUT", "PATCH"]) {
    const response = await sameOriginRequest({
      method,
      path: "/api/v1/tenants/x/thing",
      csrfToken: "csrf-1",
      idempotencyKey: key,
      json: { a: 1 },
    });
    assert.equal(response?.status, 200);
  }
  assert.deepEqual(
    server.requests.map((r) => r.method),
    ["PUT", "PATCH"],
  );
  for (const request of server.requests) {
    assert.equal(request.headers["x-csrf-token"], "csrf-1");
    assert.equal(request.headers["idempotency-key"], key);
    assert.equal(request.headers["content-type"], "application/json");
    assert.equal(request.headers.origin, ORIGIN);
  }
  for (const { init } of calls) {
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "manual");
  }

  // A redirect is never followed and surfaces as a safe failure.
  const beforeRedirect = calls.length;
  const redirected = await sameOriginRequest({
    method: "GET",
    path: "/api/v1/redirect",
  });
  assert.equal(redirected, null);
  assert.equal(calls.length, beforeRedirect + 1);
  assert.equal(server.requests.length, 3);
});

test("primitive rejects unsafe API paths before fetch and accepts UUID routes with query data", async (t) => {
  const server = await startServer((_req, res) => res.writeHead(204).end());
  t.after(server.close);
  const calls = installBrowser(server.baseUrl);

  for (const segment of ["..", "%2e%2E", ".%2e", "%2E."]) {
    const path = `/api/v1/${segment}/session`;
    assert.equal(new URL(path, server.baseUrl).pathname, "/api/session");
    await assert.rejects(sameOriginRequest({ method: "GET", path }), TypeError);
  }
  for (const path of [
    "https://evil.example/api/v1/x",
    "//evil.example/api/v1/x",
    "/other",
    "/api/v1//x",
    "/api/v1/./session",
    "/api/v1/%2E/session",
    "/api/v1/x\\session",
    "/api/v1/x\t/session",
    "/api/v1/x%2Fsession",
    "/api/v1/x%5csession",
    "/api/v1/x%00session",
    "/api/v1/x%0Asession",
    "/api/v1/%252e/session",
  ]) {
    await assert.rejects(
      sameOriginRequest({ method: "GET", path }),
      TypeError,
      path,
    );
  }
  assert.equal(calls.length, 0);
  assert.equal(server.requests.length, 0);

  const path =
    "/api/v1/tenants/3c3be9ea-d885-4c66-a1c1-ee07d529085d/me?next=/api/v1/x//y&label=a%2Fb";
  const response = await sameOriginRequest({ method: "GET", path });
  assert.equal(response?.status, 204);
  assert.equal(calls.length, 1);
  assert.equal(server.requests[0].url, path);
});

test("primitive rejects misuse and reports network failure as null without retry", async () => {
  globalThis.location = new URL(ORIGIN);
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new TypeError("network down");
  };
  const bad = [
    { method: "PUT", path: "/api/v1/x" }, // missing CSRF
    { method: "DELETE", path: "/api/v1/x", csrfToken: "" },
    { method: "GET", path: "/api/v1/x", json: {} },
    {
      method: "PATCH",
      path: "/api/v1/x",
      csrfToken: "c",
      idempotencyKey: "short",
    },
  ];
  for (const request of bad) {
    await assert.rejects(sameOriginRequest(request), TypeError, request.path);
  }
  assert.equal(calls, 0);
  assert.equal(
    await sameOriginRequest({ method: "GET", path: "/api/v1/session" }),
    null,
  );
  assert.equal(calls, 1);
});

test("live ACC-01 session methods through the primitive: 0/N, logout, revoke-others", async (t) => {
  const handler = createMockSessionHandler({ publicOrigin: ORIGIN });
  const server = await startServer((req, res) => {
    void handler.handle(req, res, { requireCookieForMe: false });
  });
  t.after(server.close);
  const calls = installBrowser(server.baseUrl);

  assert.deepEqual(await fetchCurrentSession(), { kind: "unauthenticated" });

  const invalid = await signInBrowser("unknown@example.com", "wrong");
  assert.equal(invalid.kind, "invalid_credentials");

  const zero = await signInBrowser("sin-negocio@example.com", PASSWORD);
  assert.equal(zero.kind, "authenticated");
  assert.equal(zero.session.memberships.length, 0);
  assert.equal(
    (await signOutBrowser(zero.session.csrfToken)).kind,
    "signed_out",
  );
  assert.equal((await fetchCurrentSession()).kind, "unauthenticated");

  const many = await signInBrowser("ana@example.com", PASSWORD);
  assert.equal(many.kind, "authenticated");
  assert.equal(many.session.memberships.length, 2);
  assert.equal((await fetchCurrentSession()).kind, "authenticated");

  const wrong = await revokeOtherSessionsBrowser(
    "wrong",
    many.session.csrfToken,
  );
  assert.equal(wrong.kind, "reauthentication_failed");
  const revoked = await revokeOtherSessionsBrowser(
    PASSWORD,
    many.session.csrfToken,
  );
  assert.equal(revoked.kind, "revoked");

  // Wrong CSRF is a forbidden logout, not a silent sign-out.
  const forbidden = await signOutBrowser("not-the-token");
  assert.equal(forbidden.kind, "forbidden");
  assert.equal((await fetchCurrentSession()).kind, "authenticated");
  assert.equal(
    (await signOutBrowser(many.session.csrfToken)).kind,
    "signed_out",
  );

  for (const { init } of calls) {
    assert.equal(init.cache, "no-store");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.redirect, "manual");
  }
});

test("sign-in: 503 is unavailable with one POST and never a session; uncertain outcome is explicit, never success", async (t) => {
  const handler = createMockSessionHandler({ publicOrigin: ORIGIN });
  const server = await startServer((req, res) => {
    void handler.handle(req, res, { requireCookieForMe: false });
  });
  t.after(server.close);
  const calls = installBrowser(server.baseUrl);

  // Existing session in the browser.
  const first = await signInBrowser("uno@example.com", PASSWORD);
  assert.equal(first.kind, "authenticated");

  // 503 on the attempt: unavailable, exactly one POST, no reconcile identity.
  handler.setUnavailable(true);
  const before = calls.length;
  const unavailable = await signInBrowser("ana@example.com", PASSWORD);
  assert.equal(unavailable.kind, "unavailable");
  const posts = calls.slice(before).filter((c) => c.init.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(calls.length - before, 1);
  handler.setUnavailable(false);

  // Network failure on the attempt: reconciles by GET and reports the
  // existing identity as uncertain, never as `authenticated`.
  const base = globalThis.fetch;
  let postCount = 0;
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === "POST") {
      postCount += 1;
      throw new TypeError("connection reset");
    }
    return base(url, init);
  };
  const uncertain = await signInBrowser("ana@example.com", PASSWORD);
  assert.equal(postCount, 1);
  assert.equal(uncertain.kind, "uncertain_active_session");
  assert.equal(uncertain.session.user.email, "uno@example.com");
});
