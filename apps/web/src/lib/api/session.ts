import "server-only";

import {
  sessionViewSchema,
  tenantContextViewSchema,
  uuidSchema,
  type SessionView,
  type TenantContextView,
} from "@agendoxa/shared";
import { cookies } from "next/headers";
import {
  ApiHttpError,
  ApiInvalidJsonError,
  ApiNetworkError,
  getSessionCookieName,
  requestAuthenticatedJson,
} from "./http-client";

const SESSION_TIMEOUT_MS = 5_000;

export type CurrentSessionResult =
  | { kind: "authenticated"; session: SessionView }
  | { kind: "unauthenticated"; hadCookie: boolean }
  | { kind: "unavailable" };

export type TenantAccessResult =
  | { kind: "ok"; context: TenantContextView }
  | { kind: "unauthenticated"; hadCookie: boolean }
  | { kind: "not_found" }
  | { kind: "forbidden" }
  | { kind: "unavailable" };

/**
 * Legacy standalone mock demos (CFG-01..06, OPE-01, OPE-02) hit `/crm/[tenantId]`
 * directly against `mock:api` without logging in yet. Keep them working in
 * local development unless ACC-01 session protection is explicitly requested.
 * In production or against any non-mock API, session protection is always on.
 */
export function isLegacyUnauthenticatedDemo(): boolean {
  if (
    process.env.NODE_ENV !== "development" ||
    process.env.API_BASE_URL !== "http://127.0.0.1:3101" ||
    process.env.ACC_01_MOCK_SESSION === "1"
  ) {
    return false;
  }

  return (
    process.env.CFG_01_MOCK_PROFILE === "1" ||
    process.env.CFG_02_MOCK_CATALOG === "1" ||
    process.env.CFG_03_MOCK_CALENDAR === "1" ||
    process.env.CFG_04_MOCK_POLICIES === "1" ||
    process.env.CFG_05_MOCK_STAFF === "1" ||
    process.env.CFG_06_MOCK_WHATSAPP === "1" ||
    process.env.OPE_01_MOCK_AGENDA === "1" ||
    process.env.OPE_04_MOCK_CUSTOMERS === "1" ||
    process.env.OPE_02_MOCK_BOOKINGS === "1"
  );
}

/**
 * The one SSR cookie selection (G-6): server adapters of any lane (staff,
 * profile, ...) must take the token from here and pass it to
 * `requestAuthenticatedJson`; none may read cookies on its own.
 */
export async function readSingleSessionCookie(): Promise<{
  present: boolean;
  token: string | null;
}> {
  const cookieStore = await cookies();
  const matches = cookieStore.getAll(getSessionCookieName());
  if (matches.length === 0) return { present: false, token: null };
  // Mirror API SessionHttp.readToken: only accept the configured cookie when
  // it arrives exactly once with a non-empty value.
  if (matches.length !== 1 || !matches[0]?.value) {
    return { present: true, token: null };
  }
  return { present: true, token: matches[0].value };
}

/**
 * Resolves the current global CRM session from `GET /api/v1/session`
 * forwarding only the single configured session cookie (CON-02 §7.1, G-6).
 * Temporary failures (`503` / network) never translate to logout.
 */
export async function getCurrentSession(): Promise<CurrentSessionResult> {
  const cookie = await readSingleSessionCookie();
  if (!cookie.token) {
    return { kind: "unauthenticated", hadCookie: cookie.present };
  }

  try {
    const data = await requestAuthenticatedJson(
      "/api/v1/session",
      cookie.token,
      { signal: AbortSignal.timeout(SESSION_TIMEOUT_MS) },
    );
    return { kind: "authenticated", session: sessionViewSchema.parse(data) };
  } catch (error) {
    if (error instanceof ApiHttpError) {
      if (error.status === 401) {
        return { kind: "unauthenticated", hadCookie: true };
      }
      if (error.status === 503 || error.status >= 500) {
        return { kind: "unavailable" };
      }
      return { kind: "unavailable" };
    }
    if (
      error instanceof ApiNetworkError ||
      error instanceof ApiInvalidJsonError
    ) {
      return { kind: "unavailable" };
    }
    return { kind: "unavailable" };
  }
}

/**
 * Resolves the caller's role and effective permissions inside one business via
 * `GET /api/v1/tenants/{tenantId}/me` (CON-02 §7.1, API-DM-07).
 * Never caches grants across requests; `503` denies access temporarily without
 * discarding the session.
 */
export async function getTenantAccess(
  tenantId: string,
): Promise<TenantAccessResult> {
  const cookie = await readSingleSessionCookie();
  if (!cookie.token) {
    return { kind: "unauthenticated", hadCookie: cookie.present };
  }

  if (!uuidSchema.safeParse(tenantId).success) {
    return { kind: "not_found" };
  }

  try {
    const data = await requestAuthenticatedJson(
      `/api/v1/tenants/${tenantId}/me`,
      cookie.token,
      { signal: AbortSignal.timeout(SESSION_TIMEOUT_MS) },
    );
    const context = tenantContextViewSchema.parse(data);
    if (context.tenantId !== tenantId) {
      return { kind: "unavailable" };
    }
    return { kind: "ok", context };
  } catch (error) {
    if (error instanceof ApiHttpError) {
      if (error.status === 401) {
        return { kind: "unauthenticated", hadCookie: true };
      }
      if (error.status === 404) {
        return { kind: "not_found" };
      }
      if (error.status === 403) {
        return { kind: "forbidden" };
      }
      return { kind: "unavailable" };
    }
    if (
      error instanceof ApiNetworkError ||
      error instanceof ApiInvalidJsonError
    ) {
      return { kind: "unavailable" };
    }
    return { kind: "unavailable" };
  }
}
