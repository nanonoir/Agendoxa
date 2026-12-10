import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  bookingListQuerySchema,
  bookingPageSchema,
  bookingSummarySchema,
  problemSchema,
} from "@agendoxa/shared";

// OPE-04 booking history mock over the shared RES-03/agenda fixture
// (`GET /api/v1/tenants/:tenantId/bookings?customerId=...`, CON-02 §7.5).
const agendaFixture = JSON.parse(
  readFileSync(
    new URL("../../../packages/shared/fixtures/agenda.json", import.meta.url),
    "utf8",
  ),
);
const customersFixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/customers.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

const NO_PERMISSION_TENANT_ID = "00000000-0000-4000-8000-000000000097";
const CLUB_NORTE_TENANT_ID = "7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b";
const bookingsPath = /^\/api\/v1\/tenants\/([^/]+)\/bookings$/;

const primaryBookings = [
  ...agendaFixture.agenda.bookings,
  ...agendaFixture.excludedBookings,
].map((item) => bookingSummarySchema.parse(item));

const bookingsByTenant = new Map([
  [agendaFixture.tenantId, primaryBookings],
  [customersFixture.emptyTenantId, []],
  [CLUB_NORTE_TENANT_ID, []],
]);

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

function sendProblem(response, name) {
  const problem = problemSchema.parse(agendaFixture.problems[name]);
  return send(response, problem.status, problem);
}

function sendValidationProblem(response, issues) {
  return send(
    response,
    400,
    problemSchema.parse({
      type: "urn:agendoxa:problem:validation",
      title: "The request does not match the contract",
      status: 400,
      code: "validation",
      requestId: "ope-04-mock-bookings-validation",
      errors: issues.map(({ path, message }) => ({
        path: `/${path.join("/")}`,
        message,
      })),
    }),
  );
}

export function handleMockBookingsList(request, response) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const match = bookingsPath.exec(url.pathname);
  if (!match || request.method !== "GET") return false;

  const [, tenantId] = match;
  if (tenantId === NO_PERMISSION_TENANT_ID) {
    return sendProblem(response, "missingPermission");
  }

  const tenantBookings = bookingsByTenant.get(tenantId);
  if (!tenantBookings) {
    return sendProblem(response, "notFound");
  }

  const statuses = url.searchParams.getAll("status");
  const parsed = bookingListQuerySchema.safeParse({
    ...Object.fromEntries(url.searchParams),
    ...(statuses.length > 0 ? { status: statuses } : {}),
  });
  if (!parsed.success) {
    return sendValidationProblem(response, parsed.error.issues);
  }

  const { customerId, status, from, to, sort, cursor, limit } = parsed.data;
  const filtered = tenantBookings
    .filter((booking) => {
      if (customerId && booking.customer.id !== customerId) return false;
      if (status.length > 0 && !status.includes(booking.status)) return false;
      if (from && booking.startAt < from) return false;
      if (to && booking.startAt >= to) return false;
      return true;
    })
    .sort((a, b) => {
      const order =
        sort === "-startAt"
          ? b.startAt.localeCompare(a.startAt)
          : a.startAt.localeCompare(b.startAt);
      return order || a.id.localeCompare(b.id);
    });

  const cursorKey = JSON.stringify([
    customerId ?? "",
    status,
    from ?? "",
    to ?? "",
    sort,
  ]);
  const cursorFor = (id) =>
    createHash("sha256").update(`${cursorKey}:${id}`).digest("base64url");
  const after = filtered.findIndex(({ id }) => cursorFor(id) === cursor);
  if (cursor !== undefined && after < 0) {
    return sendValidationProblem(response, [
      { path: ["cursor"], message: "Invalid cursor" },
    ]);
  }

  const items = filtered.slice(after + 1, after + 1 + limit);
  const nextCursor =
    filtered.length > after + 1 + limit ? cursorFor(items.at(-1).id) : null;

  return send(response, 200, bookingPageSchema.parse({ items, nextCursor }));
}
