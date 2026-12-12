import "server-only";

import {
  bookingPolicyListSchema,
  bookingPolicySchema,
  effectiveBookingPolicySchema,
  resourceAssignmentSchema,
  resourceListSchema,
  serviceListSchema,
  sessionViewSchema,
  tenantContextViewSchema,
  uuidSchema,
  type BookingPolicy,
} from "@agendoxa/shared";
import { headers as incomingHeaders } from "next/headers";
import {
  ApiHttpError,
  getSessionCookieName,
  requestAuthenticatedJson,
  requestJson,
} from "./http-client";
import {
  isLegacyUnauthenticatedDemo,
  readSingleSessionCookie,
} from "./session";
import { type AssignmentMode, type PolicyFields } from "./policy-contract.mjs";

export type PolicyTarget =
  { scope: "TENANT" } | { scope: "SERVICE" | "RESOURCE"; id: string };

export function policyMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.CFG_04_MOCK_POLICIES === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

export function policiesEnabled() {
  return policyMockEnabled() || !isLegacyUnauthenticatedDemo();
}

function policyPath(
  tenantId: string,
  endpoint: string,
): `/api/v1/tenants/${string}` {
  if (!policiesEnabled() || !uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

function requestOptions() {
  return { cache: "no-store", signal: AbortSignal.timeout(5_000) } as const;
}

async function requireSessionToken() {
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  return token;
}

function readSession(token: string) {
  return requestAuthenticatedJson(
    "/api/v1/session",
    token,
    requestOptions(),
  ).then((data) => sessionViewSchema.parse(data));
}

async function policyRequest(tenantId: string, endpoint: string) {
  const path = policyPath(tenantId, endpoint);
  if (policyMockEnabled()) return requestJson(path, requestOptions());
  return requestAuthenticatedJson(
    path,
    await requireSessionToken(),
    requestOptions(),
  );
}

export type PolicyMutation = { userId: string | null; key: string };

async function putPolicyData(
  tenantId: string,
  endpoint: string,
  body: object,
  mutation: PolicyMutation,
) {
  const path = policyPath(tenantId, endpoint);
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": mutation.key,
  });
  if (!policyMockEnabled()) {
    const token = await requireSessionToken();
    const origin = (await incomingHeaders()).get("origin");
    if (!origin) throw new ApiHttpError(403, undefined);
    const session = await readSession(token);
    if (session.user.id !== mutation.userId)
      throw new ApiHttpError(403, undefined);
    headers.set("Cookie", `${getSessionCookieName()}=${token}`);
    headers.set("Origin", origin);
    headers.set("X-CSRF-Token", session.csrfToken);
  }
  return requestJson(path, {
    ...requestOptions(),
    method: "PUT",
    headers,
    body: JSON.stringify(body),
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
  const canEdit = context.permissions.includes("policies.manage");
  if (!canEdit || policyMockEnabled()) return { canEdit, userId: null };
  return {
    canEdit,
    userId: (await readSession(await requireSessionToken())).user.id,
  };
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
  return bookingPolicyListSchema.parse(
    await policyRequest(tenantId, "/booking-policies"),
  ).items;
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
  const data = effectiveBookingPolicySchema.parse(
    await policyRequest(tenantId, `/booking-policies/effective?${query}`),
  );
  if (data.serviceId !== serviceId || data.resourceId !== resourceId) {
    throw new Error("Invalid effective booking policy response");
  }
  return data;
}

export async function getAssignmentMode(tenantId: string) {
  return resourceAssignmentSchema.parse(
    await policyRequest(tenantId, "/settings/resource-assignment"),
  ).mode;
}

export async function putAssignmentMode(
  tenantId: string,
  mode: AssignmentMode,
  mutation: PolicyMutation,
) {
  const data = resourceAssignmentSchema.parse(
    await putPolicyData(
      tenantId,
      "/settings/resource-assignment",
      { mode },
      mutation,
    ),
  );
  if (data.mode !== mode) throw new Error("Invalid assignment mode response");
}

export async function putBookingPolicy(
  tenantId: string,
  target: PolicyTarget,
  fields: PolicyFields,
  mutation: PolicyMutation,
) {
  const level =
    target.scope === "TENANT"
      ? "/tenant"
      : `/${target.scope === "SERVICE" ? "services" : "resources"}/${uuidSchema.parse(target.id)}`;
  const data = bookingPolicySchema.parse(
    await putPolicyData(
      tenantId,
      `/booking-policies${level}`,
      fields,
      mutation,
    ),
  );
  if (!findBookingPolicy([data], target))
    throw new Error("Invalid stored policy response");
}
