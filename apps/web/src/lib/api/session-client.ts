"use client";

import {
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

function parseRetryAfterSeconds(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

async function parseProblem(response: Response): Promise<Problem | null> {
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
  let response: Response;
  try {
    response = await fetch("/api/v1/session", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { kind: "unavailable" };
  }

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

  let response: Response;
  try {
    response = await fetch("/api/v1/session", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    return reconcileUncertainSignIn();
  }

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
  let response: Response;
  try {
    response = await fetch("/api/v1/session", {
      method: "DELETE",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "X-CSRF-Token": csrfToken },
    });
  } catch {
    return { kind: "unavailable" };
  }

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

  let response: Response;
  try {
    response = await fetch("/api/v1/session/revoke-others", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ password }),
    });
  } catch {
    return { kind: "uncertain" };
  }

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
