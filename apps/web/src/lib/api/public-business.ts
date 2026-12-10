import "server-only";

import {
  publicBusinessProfileSchema,
  slugSchema,
  weekdaySchema,
  type PublicBusinessProfile,
} from "@agendoxa/shared";
import {
  ApiHttpError,
  ApiInvalidJsonError,
  ApiNetworkError,
  requestJson,
} from "./http-client";

// PublicBusinessProfile from CON-02 (OpenAPI 0.5.0, MSG-01): the response
// schema and types are the shared contract (IAM-05, #84).
export const weekdays = weekdaySchema.options;

export type {
  PublicBusinessProfile,
  PublicLocation,
  PublicWhatsappLink,
  PublicWhatsappResource,
  Weekday,
  WeeklyHours,
} from "@agendoxa/shared";

class InvalidPublicBusinessError extends Error {
  constructor(field: string) {
    super(`Invalid public business response: ${field}`);
    this.name = "InvalidPublicBusinessError";
  }
}

function parseProfile(data: unknown, slug: string): PublicBusinessProfile {
  const result = publicBusinessProfileSchema.safeParse(data);
  if (!result.success || result.data.slug !== slug) {
    throw new InvalidPublicBusinessError("profile");
  }
  return result.data;
}

export type PublicBusinessResult =
  | { status: "found"; profile: PublicBusinessProfile }
  | { status: "not-found" }
  | { status: "unavailable" };

/**
 * Public landing profile of the business a slug names. The slug only selects
 * what to display; it never authorizes. `not-found` follows the contract's
 * 404; `unavailable` means the profile could not be read (network, error
 * status or a response outside the contract), never that it is empty.
 */
export async function getPublicBusiness(
  slug: string,
): Promise<PublicBusinessResult> {
  if (!slugSchema.safeParse(slug).success) return { status: "not-found" };

  try {
    const data = await requestJson(
      `/api/v1/public/businesses/${encodeURIComponent(slug)}`,
      { cache: "no-store", signal: AbortSignal.timeout(5_000) },
    );
    return { status: "found", profile: parseProfile(data, slug) };
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 404) {
      return { status: "not-found" };
    }
    if (
      error instanceof ApiHttpError ||
      error instanceof ApiNetworkError ||
      error instanceof ApiInvalidJsonError ||
      error instanceof InvalidPublicBusinessError
    ) {
      console.error(error);
      return { status: "unavailable" };
    }
    throw error;
  }
}
