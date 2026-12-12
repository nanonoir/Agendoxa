import "server-only";

import {
  agendaViewSchema,
  calendarListSchema,
  tenantContextViewSchema,
  uuidSchema,
  type AgendaView,
  type TenantContextView,
} from "@agendoxa/shared";
import {
  ApiHttpError,
  requestAuthenticatedJson,
  requestJson,
} from "./http-client";
import {
  getTenantAccess,
  isLegacyUnauthenticatedDemo,
  readSingleSessionCookie,
} from "./session";

export function agendaMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.OPE_01_MOCK_AGENDA === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

export function agendaEnabled() {
  return agendaMockEnabled() || !isLegacyUnauthenticatedDemo();
}

function tenantPath(
  tenantId: string,
  endpoint: string,
): `/api/v1/tenants/${string}` {
  if (!agendaEnabled()) throw new ApiHttpError(404, undefined);
  if (!uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

const requestOptions = () =>
  ({ cache: "no-store", signal: AbortSignal.timeout(5_000) }) as const;

async function readAgendaData(tenantId: string, endpoint: string) {
  const path = tenantPath(tenantId, endpoint);
  if (isLegacyUnauthenticatedDemo()) return requestJson(path, requestOptions());
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  return requestAuthenticatedJson(path, token, requestOptions());
}

export async function getAgendaCustomCalendarResources(tenantId: string) {
  // The standalone agenda fixture only models inherited tenant openings.
  if (agendaMockEnabled()) return new Set<string>();
  const { items } = calendarListSchema.parse(
    await readAgendaData(tenantId, "/calendars"),
  );
  return new Set(
    items.flatMap((calendar) =>
      calendar.scope === "RESOURCE" ? [calendar.resourceId] : [],
    ),
  );
}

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
  tenantPath(tenantId, "/me");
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
    await readAgendaData(tenantId, `/agenda?${query}`),
  );
}
