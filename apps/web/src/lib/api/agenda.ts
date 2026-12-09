import "server-only";

import {
  agendaViewSchema,
  tenantContextViewSchema,
  uuidSchema,
  type AgendaView,
} from "@agendoxa/shared";
import { ApiHttpError, requestJson } from "./http-client";

// OPE-01 agenda reads over the real API paths. Until RES-03 (#92) ships
// GET /agenda, the screen only runs against the local mock: with the flag
// off, the page calls notFound() and this adapter refuses to call the API.
// Removing the flag is the only change the real API needs.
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

export async function getAgendaPermissions(
  tenantId: string,
): Promise<AgendaPermissions> {
  const context = tenantContextViewSchema.parse(
    await requestJson(tenantPath(tenantId, "/me"), requestOptions()),
  );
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
