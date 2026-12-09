import "server-only";

import {
  resourceListSchema,
  tenantContextViewSchema,
  uuidSchema,
} from "@agendoxa/shared";
import {
  isAvailabilityException,
  isCalendar,
  isObject,
  isWeeklyRule,
  weeklyRulesError,
} from "./calendar-contract.mjs";
import { ApiHttpError, requestJson, requestNoContent } from "./http-client";

export function calendarMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.CFG_03_MOCK_CALENDAR === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

export function calendarPath(
  tenantId: string,
  endpoint = "",
): `/api/v1/tenants/${string}` {
  if (!calendarMockEnabled()) throw new ApiHttpError(403, undefined);
  if (!uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

export function calendarRequestOptions() {
  return { cache: "no-store", signal: AbortSignal.timeout(5_000) } as const;
}

async function readCalendarData(tenantId: string, endpoint: string) {
  return requestJson(
    calendarPath(tenantId, endpoint),
    calendarRequestOptions(),
  );
}

export async function getCalendarPermissions(tenantId: string) {
  const data = tenantContextViewSchema.parse(
    await readCalendarData(tenantId, "/me"),
  );
  if (
    data.tenantId !== tenantId ||
    !data.permissions.includes("schedule.view")
  ) {
    throw new ApiHttpError(403, undefined);
  }
  return { canEdit: data.permissions.includes("availability.manage") };
}

export async function getCalendarTimezone(tenantId: string) {
  const profile = await readCalendarData(tenantId, "");
  if (
    !isObject(profile) ||
    profile.id !== tenantId ||
    typeof profile.timezone !== "string"
  ) {
    throw new Error("Invalid calendar timezone");
  }
  new Intl.DateTimeFormat("es-AR", { timeZone: profile.timezone });
  return profile.timezone;
}

export async function getCalendars(tenantId: string) {
  const data = await readCalendarData(tenantId, "/calendars");
  if (
    !isObject(data) ||
    !Array.isArray(data.items) ||
    !data.items.every(isCalendar)
  ) {
    throw new Error("Invalid calendars response");
  }
  return data.items;
}

export async function getCalendarResources(tenantId: string) {
  return resourceListSchema.parse(
    await readCalendarData(tenantId, "/resources"),
  ).items;
}

export async function getWeeklyRules(tenantId: string, calendarId: string) {
  const data = await readCalendarData(
    tenantId,
    `/calendars/${uuidSchema.parse(calendarId)}/rules`,
  );
  if (
    !isObject(data) ||
    !Array.isArray(data.rules) ||
    !data.rules.every(isWeeklyRule) ||
    weeklyRulesError(data.rules)
  ) {
    throw new Error("Invalid weekly rules response");
  }
  return data.rules;
}

export async function getCalendarExceptions(
  tenantId: string,
  calendarId: string,
  from: string,
  to: string,
) {
  const query = new URLSearchParams({ calendarId, from, to });
  const data = await readCalendarData(
    tenantId,
    `/availability-exceptions?${query}`,
  );
  if (
    !isObject(data) ||
    !Array.isArray(data.items) ||
    !data.items.every(isAvailabilityException) ||
    data.items.some((item) => item.calendarId !== calendarId)
  ) {
    throw new Error("Invalid calendar exceptions response");
  }
  return data.items;
}

export async function changeCalendar(
  tenantId: string,
  endpoint: string,
  method: "PUT" | "POST" | "DELETE",
  body?: object,
  idempotencyKey?: string,
) {
  const path = calendarPath(tenantId, endpoint);
  if (method === "DELETE") {
    await requestNoContent(path, { ...calendarRequestOptions(), method });
    return;
  }
  const headers = new Headers();
  if (body) headers.set("Content-Type", "application/json");
  if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
  await requestJson(path, {
    ...calendarRequestOptions(),
    method,
    headers,
    body: body && JSON.stringify(body),
  });
}
