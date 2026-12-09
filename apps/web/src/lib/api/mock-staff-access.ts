import "server-only";

import { tenantContextViewSchema, uuidSchema } from "@agendoxa/shared";
import { ApiHttpError, requestJson } from "./http-client";
import {
  isStaffMembership,
  isStaffPermission,
  isStaffRecord,
  isStaffRole,
} from "./staff-access-contract.mjs";

export function staffMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.CFG_05_MOCK_STAFF === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

async function staffRequest(
  tenantId: string,
  path: string,
  options?: RequestInit,
) {
  if (!staffMockEnabled()) throw new ApiHttpError(403, undefined);
  if (!uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);

  return requestJson(`/api/v1/tenants/${tenantId}${path}`, {
    ...options,
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
  });
}

export async function requireStaffAdmin(tenantId: string) {
  const context = tenantContextViewSchema.parse(
    await staffRequest(tenantId, "/me"),
  );
  if (context.tenantId !== tenantId || context.role.systemKey !== "ADMIN") {
    throw new ApiHttpError(403, undefined);
  }
}

async function listStaffItems<T>(
  tenantId: string,
  path: string,
  isItem: (value: unknown) => value is T,
): Promise<T[]> {
  const data = await staffRequest(tenantId, path);
  if (
    !isStaffRecord(data) ||
    !Array.isArray(data.items) ||
    !data.items.every(isItem)
  ) {
    throw new Error("Invalid staff access response");
  }
  return data.items;
}

export async function getStaffAccess(tenantId: string) {
  await requireStaffAdmin(tenantId);
  const [roles, permissions, memberships] = await Promise.all([
    listStaffItems(tenantId, "/roles", isStaffRole),
    listStaffItems(tenantId, "/permissions", isStaffPermission),
    listStaffItems(tenantId, "/memberships", isStaffMembership),
  ]);
  return { roles, permissions, memberships };
}

export async function writeStaffAccess(
  tenantId: string,
  path: string,
  method: "POST" | "PUT" | "PATCH",
  body: object,
) {
  const updated = await staffRequest(tenantId, path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!isStaffRole(updated) && !isStaffMembership(updated)) {
    throw new Error("Invalid staff access update response");
  }
}
