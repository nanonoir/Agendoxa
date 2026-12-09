import "server-only";

import { slugSchema, uuidSchema } from "@agendoxa/shared";
import { ApiHttpError, requestJson } from "./http-client";

// PublicBusinessProfile from CON-02 (OpenAPI 0.5.0, MSG-01). Replace with the
// shared schema when IAM-05 (#84) publishes it.
export const weekdays = [
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
  "SUNDAY",
] as const;

export type Weekday = (typeof weekdays)[number];

export type WeeklyHours = {
  weekday: Weekday;
  startTime: string;
  endTime: string;
};

export type PublicLocation = {
  address: string;
  mapsUrl: string | null;
};

export type PublicWhatsappResource = { id: string; name: string };

// GENERAL has no resource restrictions; RESOURCE covers the listed resources.
// None of them is a default number (API-DM-27).
export type PublicWhatsappLink =
  | { url: string; scope: "GENERAL"; resources: [] }
  | { url: string; scope: "RESOURCE"; resources: PublicWhatsappResource[] };

export type PublicBusinessProfile = {
  name: string;
  slug: string;
  timezone: string;
  branding: string | null;
  location: PublicLocation | null;
  whatsappLinks: PublicWhatsappLink[];
  regularHours: WeeklyHours[];
};

// The real endpoint is not served yet: only the local mock answers it.
export function isPublicBusinessMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.WEB_01_MOCK_LANDING === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

const localTimePattern = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const whatsappUrlPattern = /^https:\/\/wa\.me\/[0-9]{8,15}$/;

class InvalidPublicBusinessError extends Error {
  constructor(field: string) {
    super(`Invalid public business response: ${field}`);
    this.name = "InvalidPublicBusinessError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= max;
}

function parseLocation(value: unknown): PublicLocation | null {
  if (value === null) return null;
  if (!isRecord(value) || !boundedText(value.address, 300)) {
    throw new InvalidPublicBusinessError("location");
  }
  const { mapsUrl } = value;
  // Rendered as a link: only https is accepted, as the contract requires.
  if (
    mapsUrl !== null &&
    !(
      typeof mapsUrl === "string" &&
      mapsUrl.length <= 500 &&
      URL.canParse(mapsUrl) &&
      new URL(mapsUrl).protocol === "https:"
    )
  ) {
    throw new InvalidPublicBusinessError("location.mapsUrl");
  }
  return { address: value.address, mapsUrl };
}

function parseResource(value: unknown): PublicWhatsappResource {
  if (
    !isRecord(value) ||
    !uuidSchema.safeParse(value.id).success ||
    !boundedText(value.name, 120)
  ) {
    throw new InvalidPublicBusinessError("whatsappLinks.resources");
  }
  return { id: value.id as string, name: value.name };
}

function parseWhatsappLink(value: unknown): PublicWhatsappLink {
  if (
    !isRecord(value) ||
    typeof value.url !== "string" ||
    !whatsappUrlPattern.test(value.url) ||
    !Array.isArray(value.resources)
  ) {
    throw new InvalidPublicBusinessError("whatsappLinks");
  }
  const resources = value.resources.map(parseResource);
  if (value.scope === "GENERAL" && resources.length === 0) {
    return { url: value.url, scope: "GENERAL", resources: [] };
  }
  if (value.scope === "RESOURCE" && resources.length > 0) {
    return { url: value.url, scope: "RESOURCE", resources };
  }
  throw new InvalidPublicBusinessError("whatsappLinks.scope");
}

function parseWeeklyHours(value: unknown): WeeklyHours {
  if (
    !isRecord(value) ||
    !weekdays.includes(value.weekday as Weekday) ||
    typeof value.startTime !== "string" ||
    typeof value.endTime !== "string" ||
    !localTimePattern.test(value.startTime) ||
    !localTimePattern.test(value.endTime)
  ) {
    throw new InvalidPublicBusinessError("regularHours");
  }
  return {
    weekday: value.weekday as Weekday,
    startTime: value.startTime,
    endTime: value.endTime,
  };
}

function parseProfile(data: unknown, slug: string): PublicBusinessProfile {
  if (
    !isRecord(data) ||
    typeof data.name !== "string" ||
    data.slug !== slug ||
    typeof data.timezone !== "string" ||
    (data.branding !== null && typeof data.branding !== "string") ||
    !Array.isArray(data.whatsappLinks) ||
    !Array.isArray(data.regularHours)
  ) {
    throw new InvalidPublicBusinessError("profile");
  }
  return {
    name: data.name,
    slug,
    timezone: data.timezone,
    branding: data.branding,
    location: parseLocation(data.location),
    whatsappLinks: data.whatsappLinks.map(parseWhatsappLink),
    regularHours: data.regularHours.map(parseWeeklyHours),
  };
}

export type PublicBusinessResult =
  | { status: "found"; profile: PublicBusinessProfile }
  | { status: "not-found" }
  | { status: "unavailable" };

/**
 * Public landing profile of the business a slug names. The slug only selects
 * what to display; it never authorizes. `not-found` follows the contract's
 * 404; `unavailable` means the endpoint is not served outside the mock yet.
 */
export async function getPublicBusiness(
  slug: string,
): Promise<PublicBusinessResult> {
  if (!slugSchema.safeParse(slug).success) return { status: "not-found" };
  if (!isPublicBusinessMockEnabled()) return { status: "unavailable" };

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
    throw error;
  }
}
