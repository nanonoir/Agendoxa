import "server-only";

import {
  resourceListSchema,
  serviceListSchema,
  tenantContextViewSchema,
  uuidSchema,
} from "@agendoxa/shared";
import { ApiHttpError, requestJson } from "./http-client";
import {
  isAssignmentMode,
  isBookingPolicy,
  isEffectivePolicy,
  isPolicyObject,
  type AssignmentMode,
  type BookingPolicy,
  type PolicyFields,
} from "./policy-contract.mjs";

export type PolicyTarget =
  { scope: "TENANT" } | { scope: "SERVICE" | "RESOURCE"; id: string };

export function policyMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.CFG_04_MOCK_POLICIES === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

async function policyRequest(
  tenantId: string,
  endpoint: string,
  update?: object,
) {
  if (!policyMockEnabled()) throw new ApiHttpError(403, undefined);
  if (!uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);
  return requestJson(`/api/v1/tenants/${tenantId}${endpoint}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
    ...(update && {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(update),
    }),
  });
}

export async function getPolicyPermissions(tenantId: string) {
  const context = tenantContextViewSchema.parse(
    await policyRequest(tenantId, "/me"),
  );
  if (
    context.tenantId !== tenantId ||
    !context.permissions.includes("schedule.view")
  ) {
    throw new ApiHttpError(403, undefined);
  }
  return context.permissions.includes("policies.manage");
}

export async function getPolicyServices(tenantId: string) {
  return serviceListSchema.parse(await policyRequest(tenantId, "/services"))
    .items;
}

export async function getPolicyResourceOptions(
  tenantId: string,
  serviceId: string,
) {
  const id = uuidSchema.parse(serviceId);
  return resourceListSchema
    .parse(await policyRequest(tenantId, `/services/${id}/resources`))
    .items.filter((item) => item.isActive)
    .map(({ id, name }) => ({ id, name }));
}

export async function getBookingPolicies(tenantId: string) {
  const data = await policyRequest(tenantId, "/booking-policies");
  if (
    !isPolicyObject(data) ||
    !Array.isArray(data.items) ||
    !data.items.every(isBookingPolicy)
  ) {
    throw new Error("Invalid booking policies response");
  }
  return data.items;
}

export function findBookingPolicy(
  policies: BookingPolicy[],
  target: PolicyTarget,
) {
  return policies.find((policy) => {
    if (policy.scope !== target.scope) return false;
    if (target.scope === "TENANT") return true;
    return (
      (target.scope === "SERVICE" ? policy.serviceId : policy.resourceId) ===
      target.id
    );
  });
}

export async function getEffectivePolicy(
  tenantId: string,
  serviceId: string,
  resourceId: string,
) {
  const query = new URLSearchParams({ serviceId, resourceId });
  const data = await policyRequest(
    tenantId,
    `/booking-policies/effective?${query}`,
  );
  if (
    !isEffectivePolicy(data) ||
    data.serviceId !== serviceId ||
    data.resourceId !== resourceId
  ) {
    throw new Error("Invalid effective booking policy response");
  }
  return data;
}

export async function getAssignmentMode(tenantId: string) {
  const data = await policyRequest(tenantId, "/settings/resource-assignment");
  if (!isPolicyObject(data) || !isAssignmentMode(data.mode))
    throw new Error("Invalid assignment mode");
  return data.mode;
}

export async function putAssignmentMode(
  tenantId: string,
  mode: AssignmentMode,
) {
  const data = await policyRequest(tenantId, "/settings/resource-assignment", {
    mode,
  });
  if (!isPolicyObject(data) || data.mode !== mode)
    throw new Error("Invalid assignment mode response");
}

export async function putBookingPolicy(
  tenantId: string,
  target: PolicyTarget,
  fields: PolicyFields,
) {
  const level =
    target.scope === "TENANT"
      ? "/tenant"
      : `/${target.scope === "SERVICE" ? "services" : "resources"}/${uuidSchema.parse(target.id)}`;
  const data = await policyRequest(
    tenantId,
    `/booking-policies${level}`,
    fields,
  );
  if (!isBookingPolicy(data) || !findBookingPolicy([data], target))
    throw new Error("Invalid stored policy response");
}
