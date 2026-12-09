"use client";

import {
  idempotencyKeySchema,
  problemSchema,
  revokeOtherSessionsRequestSchema,
  SESSION_FORBIDDEN_REASONS,
  sessionViewSchema,
  signInRequestSchema,
  type Problem,
  type SessionView,
} from "@agendoxa/shared";

export type SignInResult =
  | { kind: "authenticated"; session: SessionView }
  | {
      kind: "validation";
      fieldErrors: { email?: string; password?: string };
      message?: string;
    }
  | { kind: "invalid_credentials" }
  | { kind: "origin_not_allowed" }
  | { kind: "rate_limited"; retryAfterSeconds: number | null }
  | { kind: "unavailable" }
  | { kind: "uncertain_active_session"; session: SessionView }
  | { kind: "uncertain_no_session" };

export type SignOutResult =
  | { kind: "signed_out" }
  | { kind: "already_signed_out" }
  | { kind: "forbidden"; reason?: string }
  | { kind: "unavailable" };

export type RevokeOthersResult =
  | { kind: "revoked" }
  | { kind: "validation"; message: string }
  | { kind: "session_expired" }
  | { kind: "reauthentication_failed" }
  | { kind: "forbidden"; reason?: string }
  | { kind: "rate_limited"; retryAfterSeconds: number | null }
  | { kind: "uncertain" };

export type SameOriginMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type SameOriginRequest = {
  method: SameOriginMethod;
  /** Same-origin API path; never an absolute URL. */
  path: `/api/v1/${string}`;
  /** Live session CSRF token; required for PUT, PATCH and DELETE. */
  csrfToken?: string;
  /** JSON body; not allowed on GET. */
  json?: unknown;
  /** Optional `Idempotency-Key` (`idempotencyKeySchema`); not allowed on GET. */
  idempotencyKey?: string;
  signal?: AbortSignal;
};

const CSRF_REQUIRED_METHODS: ReadonlySet<SameOriginMethod> = new Set([
  "PUT",
  "PATCH",
  "DELETE",
]);

export function newIdempotencyKey(): string {
  // This also works on HTTP development origins without randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function assertSameOriginApiPath(path: string): URL {
  const origin = globalThis.location.origin;
  const url = new URL(path, origin);
  const pathname = path.split(/[?#]/, 1)[0]!;

  // Literal, unreserved segments keep ingress from decoding the path differently.
  if (
    url.origin !== origin ||
    !url.pathname.startsWith("/api/v1/") ||
    url.pathname !== pathname ||
    pathname.includes("//") ||
    /[^A-Za-z0-9._~/-]/.test(pathname)
  ) {
    throw new TypeError("Invalid same-origin API path");
  }
  return url;
}

/**
 * The single browser HTTP primitive for same-origin API calls (G-6): session
 * cookie via `credentials: "same-origin"`, `no-store`, redirects never
 * followed, CSRF and `Idempotency-Key` headers from explicit arguments.
 * Returns the `Response`, or `null` on network failure or any redirect, so
 * callers can only report a safe, uncertain outcome. Never retries. Misuse
 * (bad path, missing CSRF on PUT/PATCH/DELETE, body on GET, invalid key) throws.
 */
export async function sameOriginRequest(
  request: SameOriginRequest,
): Promise<Response | null> {
  const url = assertSameOriginApiPath(request.path);
  const isGet = request.method === "GET";
  if (
    CSRF_REQUIRED_METHODS.has(request.method) &&
    (typeof request.csrfToken !== "string" || request.csrfToken === "")
  ) {
    throw new TypeError(`${request.method} requires a CSRF token`);
  }
  if (isGet && (request.json !== undefined || request.idempotencyKey)) {
    throw new TypeError("GET cannot carry a body or Idempotency-Key");
  }
  if (
    request.idempotencyKey !== undefined &&
    !idempotencyKeySchema.safeParse(request.idempotencyKey).success
  ) {
    throw new TypeError("Invalid Idempotency-Key");
  }

  const headers: Record<string, string> = {};
  if (request.csrfToken) headers["X-CSRF-Token"] = request.csrfToken;
  if (request.idempotencyKey) {
    headers["Idempotency-Key"] = request.idempotencyKey;
  }
  if (request.json !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(url, {
      method: request.method,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "manual",
      headers,
      ...(request.json !== undefined
        ? { body: JSON.stringify(request.json) }
        : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    });
  } catch {
    return null;
  }

  if (
    response.type === "opaqueredirect" ||
    response.redirected ||
    (response.status >= 300 && response.status < 400)
  ) {
    return null;
  }
  return response;
}

export function parseRetryAfterSeconds(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

export async function parseProblem(
  response: Response,
): Promise<Problem | null> {
  const json: unknown = await response.json().catch(() => undefined);
  const parsed = problemSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

function mapValidationFieldErrors(problem: Problem | null): {
  email?: string;
  password?: string;
} {
  const fieldErrors: { email?: string; password?: string } = {};
  for (const item of problem?.errors ?? []) {
    if (item.path === "/email" && !fieldErrors.email) {
      fieldErrors.email = "Ingresá un correo electrónico válido.";
    }
    if (item.path === "/password" && !fieldErrors.password) {
      fieldErrors.password =
        "La contraseña debe tener entre 1 y 72 bytes UTF-8.";
    }
  }
  return fieldErrors;
}

/**
 * Checks the current browser session via `GET /api/v1/session` (no-store).
 * Used after an uncertain sign-in before asking the user to send credentials
 * again (CU-17 A6 / API-DM-06).
 */
export async function fetchCurrentSession(): Promise<
  | { kind: "authenticated"; session: SessionView }
  | { kind: "unauthenticated" }
  | { kind: "unavailable" }
> {
  const response = await sameOriginRequest({
    method: "GET",
    path: "/api/v1/session",
  });
  if (!response) return { kind: "unavailable" };

  if (response.status === 200) {
    const body: unknown = await response.json().catch(() => undefined);
    const parsed = sessionViewSchema.safeParse(body);
    if (parsed.success) {
      return { kind: "authenticated", session: parsed.data };
    }
    return { kind: "unavailable" };
  }

  if (response.status === 401) {
    return { kind: "unauthenticated" };
  }

  return { kind: "unavailable" };
}

/**
 * Submits credentials to same-origin `POST /api/v1/session`.
 * Never trims, normalizes, or truncates the password (API-DM-06).
 * On network or indeterminate failure, checks `GET /api/v1/session` first
 * without automatically resending credentials (CU-17 A6).
 */
export async function signInBrowser(
  email: string,
  password: string,
): Promise<SignInResult> {
  const validation = signInRequestSchema.safeParse({ email, password });
  if (!validation.success) {
    const fieldErrors: { email?: string; password?: string } = {};
    for (const issue of validation.error.issues) {
      const key = issue.path[0];
      if (key === "email" && !fieldErrors.email) {
        fieldErrors.email = "Ingresá un correo electrónico válido.";
      }
      if (key === "password" && !fieldErrors.password) {
        fieldErrors.password =
          password.length === 0
            ? "Ingresá tu contraseña."
            : "La contraseña no puede superar los 72 bytes UTF-8.";
      }
    }
    return { kind: "validation", fieldErrors };
  }

  // Exactly one POST per submit: nothing below ever resends credentials.
  const response = await sameOriginRequest({
    method: "POST",
    path: "/api/v1/session",
    json: { email, password },
  });
  if (!response) return reconcileUncertainSignIn();

  if (response.status === 200) {
    const body: unknown = await response.json().catch(() => undefined);
    const parsed = sessionViewSchema.safeParse(body);
    if (parsed.success) {
      return { kind: "authenticated", session: parsed.data };
    }
    return reconcileUncertainSignIn();
  }

  const problem = await parseProblem(response);

  if (response.status === 400) {
    return {
      kind: "validation",
      fieldErrors: mapValidationFieldErrors(problem),
      message: "Revisá los datos ingresados.",
    };
  }

  if (response.status === 401) {
    return { kind: "invalid_credentials" };
  }

  if (response.status === 403) {
    if (problem?.reason === SESSION_FORBIDDEN_REASONS.originNotAllowed) {
      return { kind: "origin_not_allowed" };
    }
    return { kind: "origin_not_allowed" };
  }

  if (response.status === 429) {
    return {
      kind: "rate_limited",
      retryAfterSeconds: parseRetryAfterSeconds(
        response.headers.get("retry-after"),
      ),
    };
  }

  if (response.status === 503) {
    return { kind: "unavailable" };
  }

  return reconcileUncertainSignIn();
}

async function reconcileUncertainSignIn(): Promise<SignInResult> {
  const current = await fetchCurrentSession();
  if (current.kind === "authenticated") {
    return { kind: "uncertain_active_session", session: current.session };
  }
  if (current.kind === "unauthenticated") {
    return { kind: "uncertain_no_session" };
  }
  return { kind: "unavailable" };
}

/**
 * Revokes only the current browser session via `DELETE /api/v1/session` with
 * the live session CSRF token (CON-02 §7.1).
 */
export async function signOutBrowser(
  csrfToken: string,
): Promise<SignOutResult> {
  const response = await sameOriginRequest({
    method: "DELETE",
    path: "/api/v1/session",
    csrfToken,
  });
  if (!response) return { kind: "unavailable" };

  if (response.status === 204) {
    return { kind: "signed_out" };
  }

  if (response.status === 401) {
    return { kind: "already_signed_out" };
  }

  if (response.status === 403) {
    const problem = await parseProblem(response);
    return { kind: "forbidden", reason: problem?.reason };
  }

  return { kind: "unavailable" };
}

/**
 * Closes every other session of the signed-in global user via
 * `POST /api/v1/session/revoke-others` (CU-17 A8 / CON-02 §7.1).
 * Keeps the current session. Never sends Idempotency-Key and never auto-retries.
 */
export async function revokeOtherSessionsBrowser(
  password: string,
  csrfToken: string,
): Promise<RevokeOthersResult> {
  const validation = revokeOtherSessionsRequestSchema.safeParse({ password });
  if (!validation.success) {
    return {
      kind: "validation",
      message:
        password.length === 0
          ? "Ingresá tu contraseña actual para confirmar."
          : "La contraseña no puede superar los 72 bytes UTF-8.",
    };
  }

  const response = await sameOriginRequest({
    method: "POST",
    path: "/api/v1/session/revoke-others",
    csrfToken,
    json: { password },
  });
  if (!response) return { kind: "uncertain" };

  if (response.status === 204) {
    return { kind: "revoked" };
  }

  const problem = await parseProblem(response);

  if (response.status === 400) {
    return {
      kind: "validation",
      message: "La contraseña debe tener entre 1 y 72 bytes UTF-8.",
    };
  }

  if (response.status === 401) {
    return { kind: "session_expired" };
  }

  if (response.status === 403) {
    if (problem?.reason === SESSION_FORBIDDEN_REASONS.reauthenticationFailed) {
      return { kind: "reauthentication_failed" };
    }
    return { kind: "forbidden", reason: problem?.reason };
  }

  if (response.status === 429) {
    return {
      kind: "rate_limited",
      retryAfterSeconds: parseRetryAfterSeconds(
        response.headers.get("retry-after"),
      ),
    };
  }

  return { kind: "uncertain" };
}
