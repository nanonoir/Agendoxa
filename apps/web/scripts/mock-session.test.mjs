import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  problemSchema,
  SESSION_FORBIDDEN_REASONS,
  SESSION_UNAUTHORIZED_REASONS,
  sessionViewSchema,
  tenantContextViewSchema,
} from "@agendoxa/shared";
import { createMockSessionHandler } from "./mock-session.mjs";

const ORIGIN = "http://localhost:3000";
const BARBER_TENANT = "2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01";
const CLUB_TENANT = "7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b";
const FOREIGN_TENANT = "00000000-0000-4000-8000-000000000103";

function extractCookiePair(setCookieHeader) {
  assert.ok(setCookieHeader, "expected Set-Cookie header");
  return setCookieHeader.split(";", 1)[0];
}

async function startServer(handler) {
  const server = createServer((req, res) => {
    void handler.handle(req, res, { requireCookieForMe: false });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("CON-02 session lifecycle: 0/1/N memberships, strict origin, CSRF, tenant tampering, two tabs, and revoke-others", async (t) => {
  const handler = createMockSessionHandler({
    publicOrigin: ORIGIN,
    loginThreshold: 2,
    reauthThreshold: 2,
  });
  const { baseUrl, close } = await startServer(handler);
  t.after(close);

  // 1. Missing or wrong Origin is rejected before checking credentials.
  const badOrigin = await fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example",
    },
    body: JSON.stringify({
      email: "ana@example.com",
      password: "correct horse battery",
    }),
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.headers.get("cache-control"), "no-store");
  assert.equal(
    problemSchema.parse(await badOrigin.json()).reason,
    SESSION_FORBIDDEN_REASONS.originNotAllowed,
  );

  // 2. Password > 72 UTF-8 bytes fails with 400 validation without trimming.
  const over72 = await fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      email: "ana@example.com",
      password: "é".repeat(37), // 74 UTF-8 bytes
    }),
  });
  assert.equal(over72.status, 400);
  assert.equal(problemSchema.parse(await over72.json()).code, "validation");

  // 3. Invalid credentials return 401 invalid_credentials; hitting threshold returns 429 with Retry-After.
  for (let i = 0; i < 2; i += 1) {
    const failed = await fetch(`${baseUrl}/api/v1/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({
        email: "unknown@example.com",
        password: "wrong",
      }),
    });
    assert.equal(failed.status, 401);
    assert.equal(
      problemSchema.parse(await failed.json()).reason,
      SESSION_UNAUTHORIZED_REASONS.invalidCredentials,
    );
  }
  const throttled = await fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      email: "unknown@example.com",
      password: "wrong",
    }),
  });
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get("retry-after"), "300");
  const throttledProblem = problemSchema.parse(await throttled.json());
  assert.equal(throttledProblem.code, "rate_limited");
  assert.equal(throttledProblem.reason, undefined);

  // 4. Sign in with 0, 1, and N memberships.
  const zeroLogin = await fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      email: "sin-negocio@example.com",
      password: "correct horse battery",
    }),
  });
  assert.equal(zeroLogin.status, 200);
  const zeroBody = sessionViewSchema.parse(await zeroLogin.json());
  assert.equal(zeroBody.memberships.length, 0);

  const oneLogin = await fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      email: "uno@example.com",
      password: "correct horse battery",
    }),
  });
  assert.equal(oneLogin.status, 200);
  const oneBody = sessionViewSchema.parse(await oneLogin.json());
  assert.equal(oneBody.memberships.length, 1);

  // 5. Two concurrent sessions for ana@example.com (two tabs / devices).
  const loginA = await fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      email: "ana@example.com",
      password: "correct horse battery",
    }),
  });
  assert.equal(loginA.status, 200);
  const setCookieA = loginA.headers.get("set-cookie");
  assert.match(
    setCookieA ?? "",
    /^agendoxa_session=.+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000$/,
  );
  const cookieA = extractCookiePair(setCookieA);
  const sessionA = sessionViewSchema.parse(await loginA.json());
  assert.equal(sessionA.memberships.length, 2);

  const loginB = await fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      email: "ana@example.com",
      password: "correct horse battery",
    }),
  });
  assert.equal(loginB.status, 200);
  const cookieB = extractCookiePair(loginB.headers.get("set-cookie"));
  const sessionB = sessionViewSchema.parse(await loginB.json());

  // 6. Independent tenant contexts on two tabs + tampered tenantId returns 404.
  const meBarber = await fetch(
    `${baseUrl}/api/v1/tenants/${BARBER_TENANT}/me`,
    {
      headers: { Cookie: cookieA },
    },
  );
  assert.equal(meBarber.status, 200);
  assert.equal(meBarber.headers.get("cache-control"), "no-store");
  assert.equal(
    tenantContextViewSchema.parse(await meBarber.json()).role.systemKey,
    "ADMIN",
  );

  const meClub = await fetch(`${baseUrl}/api/v1/tenants/${CLUB_TENANT}/me`, {
    headers: { Cookie: cookieB },
  });
  assert.equal(meClub.status, 200);
  const clubContext = tenantContextViewSchema.parse(await meClub.json());
  assert.equal(clubContext.role.systemKey, "STAFF");
  assert.deepEqual(clubContext.permissions, ["schedule.view"]);

  const meTampered = await fetch(
    `${baseUrl}/api/v1/tenants/${FOREIGN_TENANT}/me`,
    { headers: { Cookie: cookieA } },
  );
  assert.equal(meTampered.status, 404);
  assert.equal(problemSchema.parse(await meTampered.json()).code, "not_found");

  // 7. Revoke other sessions: wrong password -> 403 reauthentication_failed (keeps session);
  //    correct password -> 204 with no Set-Cookie, revokes B while keeping A.
  const wrongReauth = await fetch(`${baseUrl}/api/v1/session/revoke-others`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      Cookie: cookieA,
      "X-CSRF-Token": sessionA.csrfToken,
    },
    body: JSON.stringify({ password: "wrong" }),
  });
  assert.equal(wrongReauth.status, 403);
  assert.equal(
    problemSchema.parse(await wrongReauth.json()).reason,
    SESSION_FORBIDDEN_REASONS.reauthenticationFailed,
  );

  const revokeOthers = await fetch(`${baseUrl}/api/v1/session/revoke-others`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      Cookie: cookieA,
      "X-CSRF-Token": sessionA.csrfToken,
    },
    body: JSON.stringify({ password: "correct horse battery" }),
  });
  assert.equal(revokeOthers.status, 204);
  assert.equal(revokeOthers.headers.get("set-cookie"), null);

  // Session B is now revoked (401 session_required), while Session A remains active.
  const sessionBAfter = await fetch(`${baseUrl}/api/v1/session`, {
    headers: { Cookie: cookieB },
  });
  assert.equal(sessionBAfter.status, 401);
  assert.equal(
    problemSchema.parse(await sessionBAfter.json()).reason,
    SESSION_UNAUTHORIZED_REASONS.sessionRequired,
  );

  const sessionAAfter = await fetch(`${baseUrl}/api/v1/session`, {
    headers: { Cookie: cookieA },
  });
  assert.equal(sessionAAfter.status, 200);

  // 8. Logout rejects invalid CSRF (403 csrf_token_invalid), then succeeds with valid CSRF.
  const badCsrfLogout = await fetch(`${baseUrl}/api/v1/session`, {
    method: "DELETE",
    headers: {
      Origin: ORIGIN,
      Cookie: cookieA,
      "X-CSRF-Token": sessionB.csrfToken,
    },
  });
  assert.equal(badCsrfLogout.status, 403);
  assert.equal(
    problemSchema.parse(await badCsrfLogout.json()).reason,
    SESSION_FORBIDDEN_REASONS.csrfTokenInvalid,
  );

  const logout = await fetch(`${baseUrl}/api/v1/session`, {
    method: "DELETE",
    headers: {
      Origin: ORIGIN,
      Cookie: cookieA,
      "X-CSRF-Token": sessionA.csrfToken,
    },
  });
  assert.equal(logout.status, 204);
  assert.match(
    logout.headers.get("set-cookie") ?? "",
    /^agendoxa_session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0$/,
  );

  // Subsequent /me on logged-out session returns 401 session_required.
  const afterLogoutMe = await fetch(
    `${baseUrl}/api/v1/tenants/${BARBER_TENANT}/me`,
    { headers: { Cookie: cookieA } },
  );
  assert.equal(afterLogoutMe.status, 401);
  assert.equal(
    problemSchema.parse(await afterLogoutMe.json()).reason,
    SESSION_UNAUTHORIZED_REASONS.sessionRequired,
  );
});

test("503 temporary unavailability preserves session semantics without clearing cookie or turning into 401", async (t) => {
  const handler = createMockSessionHandler({ publicOrigin: ORIGIN });
  const { baseUrl, close } = await startServer(handler);
  t.after(close);

  const login = await fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      email: "uno@example.com",
      password: "correct horse battery",
    }),
  });
  assert.equal(login.status, 200);
  const cookie = extractCookiePair(login.headers.get("set-cookie"));

  handler.setUnavailable(true);
  const session503 = await fetch(`${baseUrl}/api/v1/session`, {
    headers: { Cookie: cookie },
  });
  assert.equal(session503.status, 503);
  assert.equal(session503.headers.get("set-cookie"), null);
  const problem = problemSchema.parse(await session503.json());
  assert.equal(problem.code, "external_dependency");
  assert.equal(problem.reason, undefined);

  const me503 = await fetch(`${baseUrl}/api/v1/tenants/${BARBER_TENANT}/me`, {
    headers: { Cookie: cookie },
  });
  assert.equal(me503.status, 503);

  // Once the store recovers, the existing session still works.
  handler.setUnavailable(false);
  const recovered = await fetch(`${baseUrl}/api/v1/session`, {
    headers: { Cookie: cookie },
  });
  assert.equal(recovered.status, 200);
});
