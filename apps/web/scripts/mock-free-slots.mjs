import { readFileSync } from "node:fs";
import {
  freeSlotListSchema,
  freeSlotsQuerySchema,
  problemSchema,
  resourceListSchema,
  serviceListSchema,
} from "@agendoxa/shared";

// OPE-02 booking form reads over the RES-02 (#204) free-slots fixture: the
// slots of its fixed day, plus the bookable services and the resources
// compatible with each, for the same tenant as the bookings mock. The slots
// are fixed: a booking created in the mock does not take them.
const read = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../packages/shared/fixtures/${name}`, import.meta.url),
      "utf8",
    ),
  );
const fixture = read("free-slots.examples.json");
const catalog = read("catalog-admin.examples.json");
const agenda = read("agenda.json");

export const freeSlotsTenantId = fixture.tenantId;
const { timezone, responses, problems } = fixture;
// Every slot of the fixture; a query keeps those that fit in its days.
const slots = responses.crossMidnight.value.items;
const serviceId = responses.any.value.serviceId;
const compatible = resourceListSchema.parse({
  items: agenda.agenda.resources.filter(({ id }) =>
    slots.some((slot) => slot.resourceId === id),
  ),
});
// GET /services hides inactive services unless includeInactive=true.
const services = serviceListSchema.parse(catalog.services);
const activeServices = serviceListSchema.parse({
  items: services.items.filter(({ isActive }) => isActive),
});

const path =
  /^\/api\/v1\/tenants\/([^/]+)\/(free-slots|services(?:\/([^/]+)\/resources)?)$/;
const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: timezone });
const dayOf = (ms) => localDate.format(new Date(ms));
const notFound = { status: 404, body: problems.resourceUnavailable.value };

// A slot fits when it starts and ends within the inclusive local days.
function freeSlots(url) {
  const parsed = freeSlotsQuerySchema.safeParse(
    Object.fromEntries(url.searchParams),
  );
  if (!parsed.success) {
    const tooLarge = parsed.error.issues.some(
      (issue) => issue.params?.reason === "range_too_large",
    );
    return {
      status: 400,
      body: problemSchema.parse({
        ...problems[tooLarge ? "rangeTooLarge" : "validation"].value,
        errors: parsed.error.issues.map(({ path: at, message }) => ({
          path: `/${at.join("/")}`,
          message,
        })),
      }),
    };
  }
  const query = parsed.data;
  const knownResource =
    !query.resourceId ||
    compatible.items.some(({ id }) => id === query.resourceId);
  if (query.serviceId !== serviceId || !knownResource) return notFound;
  const items = slots.filter(
    (slot) =>
      (!query.resourceId || slot.resourceId === query.resourceId) &&
      dayOf(Date.parse(slot.startAt)) >= query.from &&
      dayOf(Date.parse(slot.endAt) - 1) <= query.to,
  );
  return { status: 200, body: freeSlotListSchema.parse({ serviceId, items }) };
}

function answer(url, endpoint, resourcesOf) {
  if (endpoint === "free-slots") return freeSlots(url);
  if (resourcesOf)
    return resourcesOf === serviceId
      ? { status: 200, body: compatible }
      : notFound;
  const all = url.searchParams.get("includeInactive") === "true";
  return { status: 200, body: all ? services : activeServices };
}

export function handleMockFreeSlots(request, response) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const match = path.exec(url.pathname);
  if (!match || match[1] !== freeSlotsTenantId || request.method !== "GET")
    return false;
  const { status, body } = answer(url, match[2], match[3]);
  const isProblem = status >= 400;
  response.writeHead(status, {
    "Content-Type": isProblem ? "application/problem+json" : "application/json",
    "Cache-Control": "no-store",
    ...(isProblem ? { "X-Request-Id": body.requestId } : {}),
  });
  response.end(JSON.stringify(body));
  return true;
}
