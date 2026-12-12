import "server-only";

import {
  availabilityExceptionListSchema,
  calendarListSchema,
  resourceListSchema,
  sessionViewSchema,
  tenantContextViewSchema,
  uuidSchema,
  weeklyRulesSchema,
} from "@agendoxa/shared";
import { headers as incomingHeaders } from "next/headers";
import { isObject } from "./calendar-contract.mjs";
import {
  ApiHttpError,
  getSessionCookieName,
  requestAuthenticatedJson,
  requestJson,
  requestNoContent,
} from "./http-client";
import { readSingleSessionCookie } from "./session";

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
  if (!uuidSchema.safeParse(tenantId).success)
    throw new ApiHttpError(404, undefined);
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

export function calendarRequestOptions() {
  return { cache: "no-store", signal: AbortSignal.timeout(5_000) } as const;
}

async function readCalendarData(tenantId: string, endpoint: string) {
  const path = calendarPath(tenantId, endpoint);
  if (calendarMockEnabled()) return requestJson(path, calendarRequestOptions());
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  return requestAuthenticatedJson(path, token, calendarRequestOptions());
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
  const canEdit = data.permissions.includes("availability.manage");
  if (!canEdit || calendarMockEnabled()) return { canEdit, userId: null };
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  const session = sessionViewSchema.parse(
    await requestAuthenticatedJson(
      "/api/v1/session",
      token,
      calendarRequestOptions(),
    ),
  );
  return { canEdit, userId: session.user.id };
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
  return calendarListSchema.parse(
    await readCalendarData(tenantId, "/calendars"),
  ).items;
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
  return weeklyRulesSchema.parse(data).rules;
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
  const { items } = availabilityExceptionListSchema.parse(data);
  if (items.some((item) => item.calendarId !== calendarId)) {
    throw new Error("Invalid calendar exceptions response");
  }
  return items;
}

export async function changeCalendar(
  tenantId: string,
  endpoint: string,
  method: "PUT" | "POST" | "DELETE",
  userId: string | null,
  idempotencyKey: string,
  body?: object,
) {
  const path = calendarPath(tenantId, endpoint);
  const headers = new Headers();
  if (body) headers.set("Content-Type", "application/json");
  headers.set("Idempotency-Key", idempotencyKey);
  if (!calendarMockEnabled()) {
    const { token } = await readSingleSessionCookie();
    const origin = (await incomingHeaders()).get("origin");
    if (!token) throw new ApiHttpError(401, undefined);
    if (!origin) throw new ApiHttpError(403, undefined);
    const session = sessionViewSchema.parse(
      await requestAuthenticatedJson(
        "/api/v1/session",
        token,
        calendarRequestOptions(),
      ),
    );
    if (session.user.id !== userId) throw new ApiHttpError(403, undefined);
    headers.set("Cookie", `${getSessionCookieName()}=${token}`);
    headers.set("Origin", origin);
    headers.set("X-CSRF-Token", session.csrfToken);
  }
  const options = {
    ...calendarRequestOptions(),
    method,
    headers,
    body: body && JSON.stringify(body),
  };
  if (method === "DELETE") await requestNoContent(path, options);
  else await requestJson(path, options);
}
