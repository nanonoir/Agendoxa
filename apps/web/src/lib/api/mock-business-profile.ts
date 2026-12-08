import "server-only";

import { tenantContextViewSchema, uuidSchema } from "@agendoxa/shared";
import { ApiHttpError, requestJson } from "./http-client";

// TenantProfile from CON-02. Replace with the shared schema when IAM-05 lands.
export type BusinessProfile = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  currency: string;
  branding: string | null;
};

export type BusinessProfileUpdate = Partial<
  Pick<BusinessProfile, "name" | "branding">
>;

export function isBusinessProfileMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.CFG_01_MOCK_PROFILE === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

function profilePath(tenantId: string): `/api/v1/tenants/${string}` {
  if (!isBusinessProfileMockEnabled()) throw new ApiHttpError(403, undefined);
  if (!uuidSchema.safeParse(tenantId).success) {
    throw new ApiHttpError(404, undefined);
  }
  return `/api/v1/tenants/${tenantId}`;
}

function parseProfile(data: unknown, tenantId: string): BusinessProfile {
  if (typeof data !== "object" || data === null) {
    throw new Error("Invalid business profile response");
  }
  const { id, name, slug, timezone, currency, branding } = data as Record<
    string,
    unknown
  >;
  if (
    id !== tenantId ||
    typeof name !== "string" ||
    typeof slug !== "string" ||
    typeof timezone !== "string" ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency) ||
    (branding !== null && typeof branding !== "string")
  ) {
    throw new Error("Invalid business profile response");
  }
  return { id, name, slug, timezone, currency, branding };
}

function requestOptions() {
  return { cache: "no-store", signal: AbortSignal.timeout(5_000) } as const;
}

export async function getBusinessProfile(tenantId: string) {
  const data = await requestJson(profilePath(tenantId), requestOptions());
  return parseProfile(data, tenantId);
}

export async function getBusinessProfilePermissions(tenantId: string) {
  const data = await requestJson(
    `${profilePath(tenantId)}/me`,
    requestOptions(),
  );
  const context = tenantContextViewSchema.parse(data);
  if (context.tenantId !== tenantId) throw new Error("Invalid tenant context");
  if (!context.permissions.includes("schedule.view")) {
    throw new ApiHttpError(403, undefined);
  }
  return { canEdit: context.permissions.includes("tenant.manage") };
}

export async function updateBusinessProfile(
  tenantId: string,
  update: BusinessProfileUpdate,
) {
  const data = await requestJson(profilePath(tenantId), {
    ...requestOptions(),
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
  return parseProfile(data, tenantId);
}
