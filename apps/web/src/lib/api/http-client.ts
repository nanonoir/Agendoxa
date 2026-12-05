import "server-only";

const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:3001";

export class ApiNetworkError extends Error {
  constructor(cause: unknown) {
    super("Could not complete the API request", { cause });
    this.name = "ApiNetworkError";
  }
}

export class ApiHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
  ) {
    super(`API request failed with status ${status}`);
    this.name = "ApiHttpError";
  }
}

export class ApiInvalidJsonError extends Error {
  constructor(cause: SyntaxError) {
    super("API returned invalid JSON in a successful response", { cause });
    this.name = "ApiInvalidJsonError";
  }
}

// Endpoints own schema validation and the meaning of each status.
export async function requestJson(
  path: `/${string}`,
  options?: Omit<RequestInit, "credentials" | "redirect">,
): Promise<unknown> {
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
    throw new ApiHttpError(response.status, body);
  }

  try {
    return await response.json();
  } catch (cause) {
    if (cause instanceof SyntaxError) throw new ApiInvalidJsonError(cause);
    throw new ApiNetworkError(cause);
  }
}
