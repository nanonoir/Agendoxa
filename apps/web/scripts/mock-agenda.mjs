import { readFileSync } from "node:fs";
import {
  agendaQuerySchema,
  agendaViewSchema,
  problemSchema,
  SESSION_COOKIE_PROFILES,
  tenantContextViewSchema,
} from "@agendoxa/shared";

// OPE-01 agenda mock over the shared RES-03 proposal fixture. The fixture
// has fixed dates; the mock moves its day (`now`) to today in the tenant
// timezone, so the demo always shows a busy today and an empty tomorrow.
const read = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../packages/shared/fixtures/${name}`, import.meta.url),
      "utf8",
    ),
  );
const fixture = read("agenda.json");
const context = tenantContextViewSchema.parse(
  read("tenant-context.success.json"),
);

// A member of this tenant lacks schedule.view: /me answers, /agenda is 403.
export const noAgendaTenantId = "00000000-0000-4000-8000-000000000097";
export const agendaTenantId = fixture.tenantId;
// Club Norte has no bookings; the agenda of Barbería Sin Servicio answers 503.
const emptyAgendaTenantId = "7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b";
const unavailableAgendaTenantId = "00000000-0000-4000-8000-000000000504";

const agendaPath = /^\/api\/v1\/tenants\/([^/]+)\/(me|agenda)$/;
const day = 86_400_000;
const localDate = (instant) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: fixture.timezone }).format(
    instant,
  );
// The tenant zone (UTC-3) has no daylight saving, so one offset converts
// local midnights to instants.
const zoneOffset =
  Date.parse(
    new Date(fixture.now).toLocaleString("sv-SE", {
      timeZone: fixture.timezone,
    }) + "Z",
  ) - Date.parse(fixture.now);
const startOfDay = (date) => Date.parse(`${date}T00:00:00Z`) - zoneOffset;

function shifted() {
  const offset =
    Date.parse(localDate(Date.now())) -
    Date.parse(localDate(Date.parse(fixture.now)));
  const move = (instant) =>
    instant &&
    new Date(Date.parse(instant) + offset).toISOString().replace(".000Z", "Z");
  const agenda = agendaViewSchema.parse(fixture.agenda);
  return {
    resources: agenda.resources,
    bookings: agenda.bookings.map((booking) => ({
      ...booking,
      startAt: move(booking.startAt),
      endAt: move(booking.endAt),
      holdExpiresAt: move(booking.holdExpiresAt),
    })),
    exceptions: agenda.exceptions.map((exception) => ({
      ...exception,
      startAt: move(exception.startAt),
      endAt: move(exception.endAt),
    })),
  };
}

function send(response, status, body) {
  const isProblem = status >= 400;
  const headers = {
    "Content-Type": isProblem ? "application/problem+json" : "application/json",
    "Cache-Control": "no-store",
  };
  if (isProblem) headers["X-Request-Id"] = body.requestId;
  response.writeHead(status, headers);
  response.end(JSON.stringify(body));
  return true;
}

const problem = (response, name) =>
  send(response, fixture.problems[name].status, fixture.problems[name]);

function invalidQuery(response, issues) {
  const reason = issues.find(({ params }) => params?.reason)?.params.reason;
  if (reason === "range_too_large") return problem(response, "rangeTooLarge");
  return send(
    response,
    400,
    problemSchema.parse({
      type: "urn:agendoxa:problem:validation",
      title: "The request does not match the contract",
      status: 400,
      code: "validation",
      requestId: "ope-01-mock-validation",
      errors: issues.map(({ path, message }) => ({
        path: `/${path.join("/")}`,
        message,
      })),
    }),
  );
}

function getAgenda(response, url) {
  const ids = url.searchParams.getAll("resourceId");
  const parsed = agendaQuerySchema.safeParse({
    ...Object.fromEntries(url.searchParams),
    ...(ids.length > 0 ? { resourceId: ids } : {}),
  });
  if (!parsed.success) return invalidQuery(response, parsed.error.issues);

  const { from, to, resourceId } = parsed.data;
  const start = startOfDay(from);
  const end = startOfDay(to) + day;
  const { resources, bookings, exceptions } = shifted();
  const selected = resources.filter(({ id, isActive }) =>
    resourceId.length === 0 ? isActive : resourceId.includes(id),
  );
  const shown = new Set(selected.map(({ id }) => id));
  const overlaps = ({ startAt, endAt }) =>
    Date.parse(startAt) < end && Date.parse(endAt) > start;

  return send(
    response,
    200,
    agendaViewSchema.parse({
      from,
      to,
      timezone: fixture.timezone,
      resources: selected,
      bookings: bookings
        .filter(
          (booking) => shown.has(booking.resource.id) && overlaps(booking),
        )
        .sort((a, b) => a.startAt.localeCompare(b.startAt)),
      exceptions: exceptions.filter(
        (exception) =>
          (exception.resourceId === null || shown.has(exception.resourceId)) &&
          overlaps(exception),
      ),
    }),
  );
}

// The mock session (ACC-01) uses the http cookie profile.
const sessionCookiePrefix = `${SESSION_COOKIE_PROFILES.http.name}=`;
const hasSessionCookie = (request) =>
  (request.headers.cookie ?? "")
    .split(";")
    .some((pair) => pair.trim().startsWith(sessionCookiePrefix));

// GET /me and GET /agenda for the agenda demo tenants. Other tenants' /me
// belongs to the other mocks, so it is left unanswered here. A /me with a
// session cookie goes to mock-session too, which checks the membership and
// grants the role's permissions; without one, the legacy demo (no login)
// keeps a read-only context.
export async function handleMockAgenda(request, response) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const match = agendaPath.exec(url.pathname);
  if (!match) return false;

  const [, tenantId, endpoint] = match;
  if (endpoint === "agenda" && tenantId === unavailableAgendaTenantId)
    return send(response, 503, {
      type: "urn:agendoxa:problem:unavailable",
      title: "The service is temporarily unavailable",
      status: 503,
      code: "unavailable",
      requestId: "ope-01-mock-unavailable",
    });
  if (endpoint === "agenda" && tenantId === emptyAgendaTenantId) {
    const parsed = agendaQuerySchema.safeParse(
      Object.fromEntries(url.searchParams),
    );
    if (!parsed.success) return invalidQuery(response, parsed.error.issues);
    const { from, to } = parsed.data;
    const empty = { resources: [], bookings: [], exceptions: [] };
    return send(response, 200, {
      from,
      to,
      timezone: fixture.timezone,
      ...empty,
    });
  }
  const known = tenantId === agendaTenantId || tenantId === noAgendaTenantId;
  if (endpoint === "me" && (!known || hasSessionCookie(request))) return false;
  if (request.method !== "GET" || !known) return problem(response, "notFound");

  if (endpoint === "me")
    return send(response, 200, {
      ...context,
      tenantId,
      permissions: tenantId === agendaTenantId ? ["schedule.view"] : [],
    });
  if (tenantId === noAgendaTenantId)
    return problem(response, "missingPermission");
  return getAgenda(response, url);
}
