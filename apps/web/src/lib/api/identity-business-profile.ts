import "server-only";

import {
  sessionViewSchema,
  tenantContextViewSchema,
  tenantProfileSchema,
  uuidSchema,
} from "@agendoxa/shared";
import { ApiHttpError, requestAuthenticatedJson } from "./http-client";
import { readSingleSessionCookie } from "./session";

// Server read of CFG-01 against the real API. Only the one session cookie is
// forwarded. The API decides every answer; `/me`
// permissions only drive the UX and grant nothing.
export async function getIdentityBusinessProfile(tenantId: string) {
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
  if (
    context.tenantId !== tenantId ||
    !context.permissions.includes("schedule.view")
  ) {
    throw new ApiHttpError(403, undefined);
  }
  // Bind the form to the user confirmed for the same cookie as these reads.
  const [session, profile] = await Promise.all([
    get("/session").then((body) => sessionViewSchema.parse(body)),
    get(tenant).then((body) => tenantProfileSchema.parse(body)),
  ]);
  if (profile.id !== tenantId) throw new Error("Invalid business profile");
  return {
    profile,
    canEdit: context.permissions.includes("tenant.manage"),
    expectedUserId: session.user.id,
  };
}
