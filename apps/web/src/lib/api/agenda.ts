import "server-only";

import {
  agendaViewSchema,
  tenantContextViewSchema,
  uuidSchema,
  type AgendaView,
  type TenantContextView,
} from "@agendoxa/shared";
import { ApiHttpError, requestJson } from "./http-client";
import { getTenantAccess, isLegacyUnauthenticatedDemo } from "./session";

// OPE-01 agenda reads over the real API paths. Until RES-03 (#92) ships
// GET /agenda, the screen only runs against the local mock: with the flag
// off, the page calls notFound() and this adapter refuses to call the API.
// Besides removing the flag, the real API needs getAgenda to forward the
// session cookie (requestAuthenticatedJson), as permissions already do.
export function agendaMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.OPE_01_MOCK_AGENDA === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

function tenantPath(
  tenantId: string,
  endpoint: string,
): `/api/v1/tenants/${string}` {
  if (!agendaMockEnabled()) throw new ApiHttpError(404, undefined);
  if (!uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

const requestOptions = () =>
  ({ cache: "no-store", signal: AbortSignal.timeout(5_000) }) as const;

// Which agenda actions to offer. Hiding one is usability only: the API checks
// the permission again on every command (API-DM-08).
export type AgendaPermissions = {
  canCreate: boolean;
  canCancel: boolean;
  canReschedule: boolean;
  canRecordOutcome: boolean;
};

const accessStatus = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  unavailable: 503,
} as const;

// With a session (ACC-01), the caller's grants come from the cookie-bound
// /me, like the CRM layout's. The legacy demo without login has no cookie.
async function readTenantContext(tenantId: string): Promise<TenantContextView> {
  if (isLegacyUnauthenticatedDemo())
    return tenantContextViewSchema.parse(
      await requestJson(tenantPath(tenantId, "/me"), requestOptions()),
    );
  tenantPath(tenantId, "/me"); // Same guards as every read: flag and UUID.
  const access = await getTenantAccess(tenantId);
  if (access.kind !== "ok")
    throw new ApiHttpError(accessStatus[access.kind], undefined);
  return access.context;
}

export async function getAgendaPermissions(
  tenantId: string,
): Promise<AgendaPermissions> {
  const context = await readTenantContext(tenantId);
  const granted = new Set(context.permissions);
  if (context.tenantId !== tenantId || !granted.has("schedule.view"))
    throw new ApiHttpError(403, undefined);
  return {
    canCreate: granted.has("bookings.create"),
    canCancel: granted.has("bookings.cancel"),
    canReschedule: granted.has("bookings.reschedule"),
    canRecordOutcome: granted.has("bookings.record_outcome"),
  };
}

// `from` and `to` are local dates in the tenant timezone, both inclusive.
// The API validates the range (at most 14 days) and answers 400 otherwise.
export async function getAgenda(
  tenantId: string,
  {
    from,
    to,
    resourceIds = [],
  }: {
    from: string;
    to: string;
    resourceIds?: readonly string[];
  },
): Promise<AgendaView> {
  const query = new URLSearchParams({ from, to });
  for (const id of resourceIds) query.append("resourceId", id);
  return agendaViewSchema.parse(
    await requestJson(
      tenantPath(tenantId, `/agenda?${query}`),
      requestOptions(),
    ),
  );
}
