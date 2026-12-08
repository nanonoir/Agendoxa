import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import {
  idempotencyKeySchema,
  instantSchema,
  problemSchema,
  resourceListSchema,
  tenantContextViewSchema,
  uuidSchema,
} from "@agendoxa/shared";
import {
  isExceptionInput,
  isObject,
  weeklyRulesError,
} from "../src/lib/api/calendar-contract.mjs";

const tenantId = "00000000-0000-4000-8000-000000000105";
const viewerId = "00000000-0000-4000-8000-000000000106";
const baseId = "00000000-0000-4000-8000-000000001051";
const ownId = "00000000-0000-4000-8000-000000001052";
const northId = "00000000-0000-4000-8000-000000001053";
const southId = "00000000-0000-4000-8000-000000001054";
const bookedOpeningId = "00000000-0000-4000-8000-000000001055";
const membershipId = "00000000-0000-4000-8000-000000001056";
const resources = resourceListSchema.parse({
  items: [
    {
      id: northId,
      name: "Sillón Norte",
      kind: "PHYSICAL",
      isActive: true,
      preferenceOrder: null,
    },
    {
      id: southId,
      name: "Sillón Sur",
      kind: "PHYSICAL",
      isActive: true,
      preferenceOrder: null,
    },
  ],
});

function createDemo() {
  const day = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  return {
    calendars: new Map([
      [baseId, { id: baseId, scope: "TENANT", resourceId: null }],
      [ownId, { id: ownId, scope: "RESOURCE", resourceId: southId }],
    ]),
    rules: new Map([
      [baseId, [{ weekday: "MONDAY", startTime: "09:00", endTime: "13:00" }]],
      [ownId, [{ weekday: "MONDAY", startTime: "10:00", endTime: "14:00" }]],
    ]),
    exceptions: new Map([
      [
        bookedOpeningId,
        {
          id: bookedOpeningId,
          calendarId: ownId,
          kind: "OPENING",
          startAt: day + "T20:00:00.000Z",
          endAt: day + "T21:00:00.000Z",
          reason: "Apertura con reserva de prueba",
          createdByMembershipId: membershipId,
        },
      ],
    ]),
    requests: new Map(),
  };
}

const demos = new Map([
  [tenantId, createDemo()],
  [viewerId, createDemo()],
]);

function send(response, status, data, headers = {}) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json",
    ...headers,
  });
  response.end(data === undefined ? undefined : JSON.stringify(data));
  return true;
}

function problem(response, status, code, title, reason) {
  const body = problemSchema.parse({
    type: "urn:agendoxa:problem:" + code.replaceAll("_", "-"),
    status,
    code,
    title,
    reason,
    requestId: "mock-calendar-" + randomUUID(),
  });
  return send(response, status, body, {
    "Content-Type": "application/problem+json",
    "X-Request-Id": body.requestId,
  });
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 32768) chunks.push(chunk);
  }
  if (size > 32768) return null;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function handleMockCalendars(request, response) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const path = /^\/api\/v1\/tenants\/([^/]+)(\/.*)?$/.exec(url.pathname);
  if (!path) return false;
  const [, id, endpoint = ""] = path;
  const demo = demos.get(id);
  if (!demo) return false;

  const { method } = request;
  const canEdit = id === tenantId;
  const invalid = () =>
    problem(response, 400, "validation", "Invalid calendar data");
  const missing = () =>
    problem(
      response,
      404,
      "not_found",
      "Calendar, resource or exception not found",
    );
  const conflict = (reason) =>
    problem(response, 409, "conflict", "Calendar conflict", reason);

  if (method === "GET" && !endpoint) {
    return send(response, 200, {
      id,
      name: "Barbería demo",
      slug: "demo-calendar",
      timezone: "America/Argentina/Buenos_Aires",
      currency: "ARS",
      branding: null,
    });
  }
  if (method === "GET" && endpoint === "/me") {
    return send(
      response,
      200,
      tenantContextViewSchema.parse({
        tenantId: id,
        membershipId,
        role: {
          id: membershipId,
          name: canEdit ? "Admin" : "Staff",
          systemKey: canEdit ? "ADMIN" : "STAFF",
        },
        permissions: canEdit
          ? ["schedule.view", "availability.manage"]
          : ["schedule.view"],
      }),
    );
  }
  if (method === "GET" && endpoint === "/resources")
    return send(response, 200, resources);
  if (method === "GET" && endpoint === "/calendars") {
    await setTimeout(400);
    return send(response, 200, { items: [...demo.calendars.values()] });
  }

  const resource = /^\/resources\/([^/]+)\/calendar$/.exec(endpoint)?.[1];
  const calendar = /^\/calendars\/([^/]+)\/rules$/.exec(endpoint)?.[1];
  const exception = /^\/availability-exceptions\/([^/]+)$/.exec(endpoint)?.[1];

  if (
    !canEdit &&
    ((resource && (method === "PUT" || method === "DELETE")) ||
      (calendar && method === "PUT") ||
      (exception && method === "DELETE") ||
      (endpoint === "/availability-exceptions" && method === "POST"))
  ) {
    return problem(
      response,
      403,
      "forbidden",
      "Availability management permission required",
    );
  }

  if (resource && (method === "PUT" || method === "DELETE")) {
    if (!resources.items.some(({ id }) => id === resource)) return missing();
    const existing = [...demo.calendars.values()].find(
      ({ resourceId }) => resourceId === resource,
    );
    if (method === "PUT") {
      if (existing) return send(response, 200, existing);
      const created = {
        id: randomUUID(),
        scope: "RESOURCE",
        resourceId: resource,
      };
      demo.calendars.set(created.id, created);
      demo.rules.set(created.id, []);
      return send(response, 201, created);
    }
    if (!existing) return missing();
    if (
      [...demo.exceptions.values()].some(
        (item) => item.calendarId === existing.id,
      )
    ) {
      return conflict("calendar_has_exceptions");
    }
    demo.calendars.delete(existing.id);
    demo.rules.delete(existing.id);
    return send(response, 204);
  }

  if (calendar && (method === "GET" || method === "PUT")) {
    if (!demo.calendars.has(calendar)) return missing();
    if (method === "GET")
      return send(response, 200, { rules: demo.rules.get(calendar) });
    const body = await readBody(request).catch(() => null);
    if (
      !isObject(body) ||
      Object.keys(body).length !== 1 ||
      weeklyRulesError(body.rules)
    )
      return invalid();
    if (!demo.calendars.has(calendar)) return missing();
    demo.rules.set(calendar, body.rules);
    return send(response, 200, { rules: body.rules });
  }

  if (endpoint === "/availability-exceptions" && method === "GET") {
    const from = instantSchema.safeParse(url.searchParams.get("from"));
    const to = instantSchema.safeParse(url.searchParams.get("to"));
    const calendarId = url.searchParams.get("calendarId");
    if (
      !from.success ||
      !to.success ||
      Date.parse(from.data) >= Date.parse(to.data) ||
      (calendarId !== null && !uuidSchema.safeParse(calendarId).success)
    )
      return invalid();
    if (calendarId !== null && !demo.calendars.has(calendarId))
      return missing();
    const items = [...demo.exceptions.values()]
      .filter(
        (item) =>
          (calendarId === null || item.calendarId === calendarId) &&
          Date.parse(item.startAt) < Date.parse(to.data) &&
          Date.parse(item.endAt) > Date.parse(from.data),
      )
      .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
    return send(response, 200, { items });
  }

  if (endpoint === "/availability-exceptions" && method === "POST") {
    const key = idempotencyKeySchema.safeParse(
      request.headers["idempotency-key"],
    );
    const body = await readBody(request).catch(() => null);
    if (!key.success || !isExceptionInput(body)) return invalid();
    const { calendarId, kind, startAt, endAt, reason = null } = body;
    const data = { calendarId, kind, startAt, endAt, reason };
    const signature = JSON.stringify(data);
    const previous = demo.requests.get(key.data);
    if (previous) {
      return previous.signature === signature
        ? send(response, 201, previous.created)
        : conflict("idempotency_key_reused");
    }
    if (!demo.calendars.has(calendarId)) return missing();
    const created = {
      ...data,
      id: randomUUID(),
      createdByMembershipId: membershipId,
    };
    demo.exceptions.set(created.id, created);
    demo.requests.set(key.data, { signature, created });
    return send(response, 201, created);
  }

  if (exception && method === "DELETE") {
    if (!demo.exceptions.has(exception)) return missing();
    if (exception === bookedOpeningId) return conflict("opening_in_use");
    demo.exceptions.delete(exception);
    return send(response, 204);
  }
  return false;
}
