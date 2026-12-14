import "server-only";

import {
  SESSION_COOKIE_PROFILES,
  type SessionCookieProfile,
} from "@agendoxa/shared";

const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:3001";

export class ApiNetworkError extends Error {
  constructor(cause: unknown) {
    super("Could not complete the API request", { cause });
    this.name = "ApiNetworkError";
  }
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly retryAfter: string | null;

  // Explicit fields (no parameter properties) keep this file loadable by
  // Node's type stripping in scripts/public-catalog.test.mjs.
  constructor(status: number, body: unknown, retryAfter: string | null = null) {
    super(`API request failed with status ${status}`);
    this.name = "ApiHttpError";
    this.status = status;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

export class ApiInvalidJsonError extends Error {
  constructor(cause: SyntaxError) {
    super("API returned invalid JSON in a successful response", { cause });
    this.name = "ApiInvalidJsonError";
  }
}

/**
 * Selects the installation's single session cookie profile (G-6 / API-DM-06).
 * Fails closed on invalid configuration and never falls back to the other name.
 */
export function getSessionCookieProfile(): SessionCookieProfile {
  const configured = process.env.SESSION_COOKIE_PROFILE;
  if (configured !== undefined && configured !== "") {
    if (configured === "http" || configured === "https") {
      return configured;
    }
    throw new RangeError(
      'SESSION_COOKIE_PROFILE must be either "http" or "https"',
    );
  }
  return process.env.NODE_ENV === "development" ? "http" : "https";
}

export function getSessionCookieName(): string {
  return SESSION_COOKIE_PROFILES[getSessionCookieProfile()].name;
}

async function request(
  path: `/${string}`,
  options?: Omit<RequestInit, "credentials" | "redirect">,
) {
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl.replace(/\/+$/, "")}${path}`, {
      ...options,
      credentials: "omit",
      redirect: "manual",
    });
  } catch (cause) {
    throw new ApiNetworkError(cause);
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    throw new ApiHttpError(
      response.status,
      body,
      response.headers.get("retry-after"),
    );
  }

  return response;
}

// Endpoints own schema validation and the meaning of each status.
export async function requestJson(
  path: `/${string}`,
  options?: Omit<RequestInit, "credentials" | "redirect">,
): Promise<unknown> {
  const response = await request(path, options);

  try {
    return await response.json();
  } catch (cause) {
    if (cause instanceof SyntaxError) throw new ApiInvalidJsonError(cause);
    throw new ApiNetworkError(cause);
  }
}

/**
 * Authenticated server-side JSON read. Forwards only the installation's single
 * configured session cookie (never any other cookie, never across redirects,
 * and never cached). Public reads must keep using `requestJson`.
 */
export async function requestAuthenticatedJson(
  path: `/${string}`,
  sessionToken: string,
  options?: Omit<RequestInit, "credentials" | "redirect" | "cache">,
): Promise<unknown> {
  const headers = new Headers(options?.headers);
  headers.set("Cookie", `${getSessionCookieName()}=${sessionToken}`);
  return requestJson(path, {
    ...options,
    headers,
    cache: "no-store",
  });
}

export async function requestNoContent(
  path: `/${string}`,
  options?: Omit<RequestInit, "credentials" | "redirect">,
) {
  const response = await request(path, options);
  if (response.status !== 204)
    throw new Error("Expected an empty API response");
}
