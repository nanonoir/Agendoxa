import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync } from "node:fs";
import {
  problemSchema,
  revokeOtherSessionsRequestSchema,
  selectSessionCookie,
  SESSION_ABSOLUTE_LIFETIME_SECONDS,
  SESSION_COOKIE_PROFILES,
  SESSION_FORBIDDEN_REASONS,
  SESSION_UNAUTHORIZED_REASONS,
  sessionClearCookieSchema,
  sessionSetCookieSchema,
  sessionViewSchema,
  signInRequestSchema,
  tenantContextViewSchema,
} from "@agendoxa/shared";
import { whatsappDemoTenants } from "../src/lib/api/whatsapp-contract.mjs";

const sessionPath = "/api/v1/session";
const revokeOthersPath = "/api/v1/session/revoke-others";
const tenantMePath = /^\/api\/v1\/tenants\/([^/]+)\/me$/;

const UNAVAILABLE_DEMO_TENANT_ID = "00000000-0000-4000-8000-000000000503";

function readFixture(name) {
  const url = new URL(
    `../../../packages/shared/fixtures/${name}`,
    import.meta.url,
  );
  return JSON.parse(readFileSync(url, "utf8"));
}

// Validate canonical shared fixtures on load so the mock stays locked to CON-02.
const sessionViewsFixture = readFixture("session-views.json");
const zeroView = sessionViewSchema.parse(sessionViewsFixture.zero);
const oneView = sessionViewSchema.parse(sessionViewsFixture.one);
const manyView = sessionViewSchema.parse(sessionViewsFixture.many);

const cookiesFixture = readFixture("session-cookies.json");
sessionSetCookieSchema.parse(cookiesFixture.http.set);
sessionClearCookieSchema.parse(cookiesFixture.http.clear);

const problemsFixture = readFixture("session-problems.json");
for (const problem of Object.values(problemsFixture)) {
  problemSchema.parse(problem);
}

const tenantContextFixture = tenantContextViewSchema.parse(
  readFixture("tenant-context.success.json"),
);

const DEFAULT_DEMO_PASSWORD = "correct horse battery";

const ADMIN_PERMISSIONS = [
  "schedule.view",
  "tenant.manage",
  "catalog.manage",
  "policies.manage",
  "availability.manage",
  "bookings.create",
  "bookings.cancel",
  "bookings.reschedule",
  "bookings.record_outcome",
  "bookings.correct_outcome",
  "customers.manage",
  "customers.restrict",
];

const STAFF_PERMISSIONS = ["schedule.view"];
// A role without schedule.view, for the CRM screens' no-permission state.
const ROLE_PERMISSIONS = { Invitado: [] };

function buildTenantContexts(memberships) {
  const contexts = new Map();
  for (const membership of memberships) {
    const isAdmin = membership.roleName === "Admin";
    contexts.set(
      membership.tenantId,
      tenantContextViewSchema.parse({
        tenantId: membership.tenantId,
        membershipId: membership.membershipId,
        role: isAdmin
          ? tenantContextFixture.role
          : {
              id: "2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f",
              name: membership.roleName,
              systemKey: "STAFF",
            },
        permissions: isAdmin
          ? ADMIN_PERMISSIONS
          : (ROLE_PERMISSIONS[membership.roleName] ?? STAFF_PERMISSIONS),
      }),
    );
  }
  return contexts;
}

function demoAccount(email, fullName, memberships) {
  const items = memberships.map(([tenantId, tenantName, roleName], n) => ({
    membershipId: `00000000-0000-4000-8000-00000000050${n + 5}`,
    tenantId,
    tenantName,
    tenantSlug: tenantName.toLowerCase().replaceAll(" ", "-"),
    roleName,
  }));
  const user = { id: "00000000-0000-4000-8000-000000000500", email, fullName };
  return [
    email,
    {
      user,
      password: DEFAULT_DEMO_PASSWORD,
      memberships: items,
      contexts: buildTenantContexts(items),
    },
  ];
}

function createInitialAccounts() {
  return new Map([
    [
      "ana@example.com",
      {
        user: { ...manyView.user },
        password: DEFAULT_DEMO_PASSWORD,
        memberships: manyView.memberships.map((item) => ({ ...item })),
        contexts: buildTenantContexts(manyView.memberships),
      },
    ],
    [
      "uno@example.com",
      {
        user: {
          id: "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e",
          email: "uno@example.com",
          fullName: "Bruno Único",
        },
        password: DEFAULT_DEMO_PASSWORD,
        memberships: oneView.memberships.map((item) => ({ ...item })),
        contexts: buildTenantContexts(oneView.memberships),
      },
    ],
    [
      "sin-negocio@example.com",
      {
        user: {
          id: "9f8e7d6c-5b4a-4321-8765-43210fedcba9",
          email: "sin-negocio@example.com",
          fullName: "Sofía Sin Negocio",
        },
        password: DEFAULT_DEMO_PASSWORD,
        memberships: zeroView.memberships.map((item) => ({ ...item })),
        contexts: buildTenantContexts(zeroView.memberships),
      },
    ],
    // Failure demos of the Operation home: a business whose agenda answers
    // 503 (mock-agenda) and one where the role lacks schedule.view.
    demoAccount("fallas@example.com", "Fabián Fallas", [
      [
        "00000000-0000-4000-8000-000000000504",
        "Barbería Sin Servicio",
        "Admin",
      ],
      [
        "00000000-0000-4000-8000-000000000097",
        "Barbería Sin Permisos",
        "Invitado",
      ],
    ]),
    // RES-04: a role that sees the agenda and bookings of Barbería Centro
    // but cannot cancel or record outcomes.
    (() => {
      const memberships = [
        {
          membershipId: "00000000-0000-4000-8000-000000000611",
          tenantId: manyView.memberships[0].tenantId,
          tenantName: manyView.memberships[0].tenantName,
          tenantSlug: manyView.memberships[0].tenantSlug,
          roleName: "Agenda",
        },
      ];
      return [
        "agenda@example.com",
        {
          user: {
            id: "00000000-0000-4000-8000-000000000610",
            email: "agenda@example.com",
            fullName: "Andrea Agenda",
          },
          password: DEFAULT_DEMO_PASSWORD,
          memberships,
          contexts: buildTenantContexts(memberships),
        },
      ];
    })(),
    // CFG-06: keep the WhatsApp demo separate from Ana's business picker.
    (() => {
      const email = "whatsapp@example.com";
      const memberships = [
        {
          membershipId: "00000000-0000-4000-8000-000000000621",
          tenantId: whatsappDemoTenants.admin,
          tenantName: "WhatsApp Demo",
          tenantSlug: "whatsapp-demo",
          roleName: "Admin",
        },
      ];
      return [
        email,
        {
          user: {
            id: "00000000-0000-4000-8000-000000000620",
            email,
            fullName: "Admin WhatsApp",
          },
          password: DEFAULT_DEMO_PASSWORD,
          memberships,
          contexts: buildTenantContexts(memberships),
        },
      ];
    })(),
  ]);
}

function digest(value) {
  return createHash("sha256").update(value).digest();
}

function formatCookie(profile, token, maxAgeSeconds) {
  const cookie = selectSessionCookie(profile, maxAgeSeconds);
  return [
    `${cookie.name}=${token}`,
    "HttpOnly",
    ...(cookie.secure ? ["Secure"] : []),
    `SameSite=${cookie.sameSite}`,
    `Path=${cookie.path}`,
    `Max-Age=${cookie.maxAgeSeconds}`,
  ].join("; ");
}

function readSingleCookie(request, cookieName) {
  const prefix = `${cookieName}=`;
  const matches = (request.headers.cookie ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(prefix));
  return matches.length === 1 ? matches[0].slice(prefix.length) : null;
}

function hasAnySessionCookie(request, cookieName) {
  const prefix = `${cookieName}=`;
  return (request.headers.cookie ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .some((pair) => pair.startsWith(prefix));
}

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(body));
  return true;
}

function sendNoContent(response, headers = {}) {
  response.writeHead(204, {
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end();
  return true;
}

function sendProblem(response, status, code, title, extra = {}, headers = {}) {
  const problem = problemSchema.parse({
    type: `urn:agendoxa:problem:${code.replaceAll("_", "-")}`,
    title,
    status,
    code,
    requestId: `mock-session-${randomUUID()}`,
    ...extra,
  });
  return sendJson(response, status, problem, {
    "Content-Type": "application/problem+json",
    "X-Request-Id": problem.requestId,
    ...headers,
  });
}

async function readJsonBody(request) {
  const contentType = request.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return {
      ok: false,
      errors: [{ path: "", message: "Expected a JSON body" }],
    };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 16_384) chunks.push(chunk);
  }
  if (size > 16_384) {
    return { ok: false, errors: [{ path: "", message: "Payload too large" }] };
  }
  try {
    return {
      ok: true,
      data: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    };
  } catch {
    return { ok: false, errors: [{ path: "", message: "Invalid JSON body" }] };
  }
}

function validateWithSchema(schema, value) {
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, data: result.data };
  return {
    ok: false,
    errors: result.error.issues.map(({ code, path, message }) => ({
      path: ["", ...path.map(String)].join("/"),
      message:
        code === "unrecognized_keys"
          ? "Unknown fields are not allowed"
          : message,
    })),
  };
}

/**
 * Stateful CON-02 §7.1 mock session handler.
 * Mirrors IAM-03 cookie profile, strict Origin, session-bound CSRF, 0/1/N
 * memberships, multi-session revocation, rate-limit, and 503 semantics.
 */
export function createMockSessionHandler(options = {}) {
  const publicOrigin =
    options.publicOrigin ??
    process.env.PUBLIC_ORIGIN ??
    "http://localhost:3000";
  const cookieProfile = options.cookieProfile ?? "http";
  const cookieName = SESSION_COOKIE_PROFILES[cookieProfile].name;
  const accounts = createInitialAccounts();
  const sessions = new Map();
  const loginFailures = new Map();
  const reauthFailures = new Map();
  const loginThreshold = options.loginThreshold ?? 10;
  const reauthThreshold = options.reauthThreshold ?? 5;
  let forceUnavailable = false;

  const sessionRequired = (response) =>
    sendProblem(response, 401, "unauthorized", "Sign-in required", {
      reason: SESSION_UNAUTHORIZED_REASONS.sessionRequired,
    });

  const unavailable = (response) =>
    sendProblem(
      response,
      503,
      "external_dependency",
      "The service is temporarily unavailable",
      {
        detail:
          "The session cannot be confirmed right now. This is not an authentication failure.",
      },
    );

  const originNotAllowed = (response) =>
    sendProblem(response, 403, "forbidden", "The origin is not allowed", {
      reason: SESSION_FORBIDDEN_REASONS.originNotAllowed,
    });

  const csrfInvalid = (response) =>
    sendProblem(response, 403, "forbidden", "The CSRF token is invalid", {
      reason: SESSION_FORBIDDEN_REASONS.csrfTokenInvalid,
    });

  const rateLimited = (response, retryAfterSeconds) =>
    sendProblem(
      response,
      429,
      "rate_limited",
      "Too many attempts",
      { detail: "Wait before trying again." },
      { "Retry-After": String(retryAfterSeconds) },
    );

  function assertOrigin(request, response) {
    if (request.headers.origin !== publicOrigin) {
      originNotAllowed(response);
      return false;
    }
    return true;
  }

  function authenticate(request, response) {
    if (forceUnavailable) {
      unavailable(response);
      return null;
    }
    const token = readSingleCookie(request, cookieName);
    if (!token) {
      sessionRequired(response);
      return null;
    }
    const session = sessions.get(token);
    if (!session || session.revoked || session.expiresAt <= Date.now()) {
      sessionRequired(response);
      return null;
    }
    return { token, session };
  }

  function assertCsrf(request, response, expected) {
    const presented = request.headers["x-csrf-token"];
    const matches = timingSafeEqual(
      digest(typeof presented === "string" ? presented : ""),
      digest(expected),
    );
    if (!matches) {
      csrfInvalid(response);
      return false;
    }
    return true;
  }

  function buildSessionView(account, csrfToken) {
    return sessionViewSchema.parse({
      user: account.user,
      memberships: account.memberships,
      csrfToken,
    });
  }

  async function handleSignIn(request, response) {
    if (!assertOrigin(request, response)) return true;

    const raw = await readJsonBody(request);
    if (!raw.ok) {
      return sendProblem(
        response,
        400,
        "validation",
        "The request is invalid",
        {
          errors: raw.errors,
        },
      );
    }
    const parsed = validateWithSchema(signInRequestSchema, raw.data);
    if (!parsed.ok) {
      return sendProblem(
        response,
        400,
        "validation",
        "The request is invalid",
        {
          errors: parsed.errors,
        },
      );
    }

    if (forceUnavailable) return unavailable(response);

    const canonicalEmail = parsed.data.email.trim().toLowerCase();
    if (canonicalEmail === "unavailable@example.com") {
      return unavailable(response);
    }
    if (canonicalEmail === "throttled@example.com") {
      return rateLimited(response, 300);
    }

    const failures = loginFailures.get(canonicalEmail) ?? 0;
    if (failures >= loginThreshold) {
      return rateLimited(response, 300);
    }

    const account = accounts.get(canonicalEmail);
    if (!account || account.password !== parsed.data.password) {
      loginFailures.set(canonicalEmail, failures + 1);
      return sendProblem(response, 401, "unauthorized", "Sign-in failed", {
        reason: SESSION_UNAUTHORIZED_REASONS.invalidCredentials,
        detail: "The email or password is incorrect.",
      });
    }

    loginFailures.delete(canonicalEmail);
    const token = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(24).toString("base64url");
    const expiresAt = Date.now() + SESSION_ABSOLUTE_LIFETIME_SECONDS * 1000;
    sessions.set(token, {
      email: canonicalEmail,
      userId: account.user.id,
      csrfToken,
      expiresAt,
      revoked: false,
    });

    const view = buildSessionView(account, csrfToken);
    return sendJson(response, 200, view, {
      "Set-Cookie": formatCookie(
        cookieProfile,
        token,
        SESSION_ABSOLUTE_LIFETIME_SECONDS,
      ),
    });
  }

  function handleGetSession(request, response) {
    const auth = authenticate(request, response);
    if (!auth) return true;
    const account = accounts.get(auth.session.email);
    if (!account) return sessionRequired(response);
    return sendJson(
      response,
      200,
      buildSessionView(account, auth.session.csrfToken),
    );
  }

  function handleSignOut(request, response) {
    if (!assertOrigin(request, response)) return true;
    const auth = authenticate(request, response);
    if (!auth) return true;
    if (!assertCsrf(request, response, auth.session.csrfToken)) return true;

    auth.session.revoked = true;
    return sendNoContent(response, {
      "Set-Cookie": formatCookie(cookieProfile, "", 0),
    });
  }

  async function handleRevokeOthers(request, response) {
    if (!assertOrigin(request, response)) return true;
    const auth = authenticate(request, response);
    if (!auth) return true;
    if (!assertCsrf(request, response, auth.session.csrfToken)) return true;

    const raw = await readJsonBody(request);
    if (!raw.ok) {
      return sendProblem(
        response,
        400,
        "validation",
        "The request is invalid",
        {
          errors: raw.errors,
        },
      );
    }
    const parsed = validateWithSchema(
      revokeOtherSessionsRequestSchema,
      raw.data,
    );
    if (!parsed.ok) {
      return sendProblem(
        response,
        400,
        "validation",
        "The request is invalid",
        {
          errors: parsed.errors,
        },
      );
    }

    const account = accounts.get(auth.session.email);
    if (!account) return sessionRequired(response);

    const failures = reauthFailures.get(account.user.id) ?? 0;
    if (failures >= reauthThreshold) {
      return rateLimited(response, 300);
    }

    if (account.password !== parsed.data.password) {
      reauthFailures.set(account.user.id, failures + 1);
      return sendProblem(
        response,
        403,
        "forbidden",
        "The current password was refused",
        {
          reason: SESSION_FORBIDDEN_REASONS.reauthenticationFailed,
          detail: "The current session stays.",
        },
      );
    }

    reauthFailures.delete(account.user.id);
    for (const [token, entry] of sessions.entries()) {
      if (entry.userId === account.user.id && token !== auth.token) {
        entry.revoked = true;
      }
    }
    return sendNoContent(response);
  }

  function handleTenantMe(request, response, tenantId) {
    const auth = authenticate(request, response);
    if (!auth) return true;
    if (tenantId === UNAVAILABLE_DEMO_TENANT_ID) {
      return unavailable(response);
    }
    const account = accounts.get(auth.session.email);
    const context = account?.contexts.get(tenantId);
    if (!context) {
      return sendProblem(response, 404, "not_found", "Not found");
    }
    return sendJson(response, 200, context);
  }

  async function handle(request, response, { requireCookieForMe = true } = {}) {
    const path = (request.url ?? "").split("?", 1)[0];
    const { method } = request;

    if (path === sessionPath) {
      if (method === "POST") return handleSignIn(request, response);
      if (method === "GET") return handleGetSession(request, response);
      if (method === "DELETE") return handleSignOut(request, response);
      return false;
    }

    if (path === revokeOthersPath && method === "POST") {
      return handleRevokeOthers(request, response);
    }

    const meMatch = tenantMePath.exec(path);
    if (meMatch && method === "GET") {
      if (requireCookieForMe && !hasAnySessionCookie(request, cookieName)) {
        return false;
      }
      return handleTenantMe(request, response, meMatch[1]);
    }

    return false;
  }

  return {
    handle,
    handleFallbackMe(request, response) {
      return handle(request, response, { requireCookieForMe: false });
    },
    setUnavailable(value) {
      forceUnavailable = Boolean(value);
    },
    removeMembership(email, tenantId) {
      const account = accounts.get(email.toLowerCase());
      if (!account) return;
      account.memberships = account.memberships.filter(
        (item) => item.tenantId !== tenantId,
      );
      account.contexts.delete(tenantId);
    },
  };
}

const defaultSessionHandler = createMockSessionHandler();

export function handleMockSession(request, response) {
  return defaultSessionHandler.handle(request, response, {
    requireCookieForMe: true,
  });
}

export function handleMockSessionMeFallback(request, response) {
  return defaultSessionHandler.handleFallbackMe(request, response);
}
