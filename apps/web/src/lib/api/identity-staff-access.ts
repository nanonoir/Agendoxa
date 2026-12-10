import "server-only";

import {
  sessionViewSchema,
  staffMembershipListSchema,
  staffPermissionListSchema,
  staffRoleListSchema,
  tenantContextViewSchema,
  uuidSchema,
} from "@agendoxa/shared";
import { ApiHttpError, requestAuthenticatedJson } from "./http-client";
import { readSingleSessionCookie } from "./session";

// Server read of the staff screen against the real API. Only the one session
// cookie is forwarded. The API decides every answer; the Admin check on `/me`
// only avoids unnecessary reads; it grants nothing.
export async function getIdentityStaffAccess(tenantId: string) {
  if (!uuidSchema.safeParse(tenantId).success) {
    throw new ApiHttpError(404, undefined);
  }
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  const get = (path: string) =>
    requestAuthenticatedJson(`/api/v1${path}`, token, {
      signal: AbortSignal.timeout(5_000),
    });

  const tenant = `/tenants/${tenantId}`;
  const context = tenantContextViewSchema.parse(await get(`${tenant}/me`));
  if (context.tenantId !== tenantId || context.role.systemKey !== "ADMIN") {
    throw new ApiHttpError(403, undefined);
  }
  // Bind the forms to the user confirmed for the same cookie as these reads.
  const [session, roles, permissions, memberships] = await Promise.all([
    get("/session").then((body) => sessionViewSchema.parse(body)),
    get(`${tenant}/roles`).then(
      (body) => staffRoleListSchema.parse(body).items,
    ),
    get(`${tenant}/permissions`).then(
      (body) => staffPermissionListSchema.parse(body).items,
    ),
    get(`${tenant}/memberships`).then(
      (body) => staffMembershipListSchema.parse(body).items,
    ),
  ]);
  return { roles, permissions, memberships, expectedUserId: session.user.id };
}
