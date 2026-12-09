import { readFileSync } from "node:fs";
import {
  bookingDetailSchema,
  bookingEventListSchema,
  bookingListQuerySchema,
  bookingPageSchema,
  problemSchema,
} from "@agendoxa/shared";

// OPE-02 booking mock over the shared proposal fixture, kept on its fixed
// day (`now`) so its queries return its pages exactly. Each instance keeps
// its own bookings in memory.
const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/bookings.examples.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const { responses, problems } = fixture;
const reference = responses.detail.value;
const membershipId = reference.createdByMembershipId;

export const bookingsTenantId = fixture.tenantId;
export const foreignTenantId = fixture.foreignTenantId;

const bookingsPath =
  /^\/api\/v1\/tenants\/([^/]+)\/bookings(?:\/([^/]+)(\/events)?)?$/;
const instant = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const shiftId = (id, n) => `${id.slice(0, -2)}e${n}`;

// Bookings the fixture lists without a detail get a plausible one: created a
// day before by its channel, and one later change when its status moved on.
function derivedHistory(booking) {
  const initial = booking.origin === "CRM" ? "CONFIRMED" : "HOLD";
  const createdAt = instant(Date.parse(booking.startAt) - 86_400_000);
  const actor = (kind) => ({
    actorKind: kind,
    actorMembershipId: kind === "MEMBER" ? membershipId : null,
  });
  const event = (n, eventType, fromStatus, toStatus, kind, occurredAt) => ({
    id: shiftId(booking.id, n),
    eventType,
    fromStatus,
    toStatus,
    ...actor(kind),
    reason: null,
    lateChangeKind: null,
    occurredAt,
  });
  const events = [
    event(
      1,
      "CREATED",
      null,
      initial,
      initial === "HOLD" ? "AI" : "MEMBER",
      createdAt,
    ),
  ];
  const change = {
    PENDING_PAYMENT_REVIEW: ["EVIDENCE_RECEIVED", "CUSTOMER"],
    CONFIRMED: ["DEPOSIT_MET", "MEMBER"],
    CANCELLED: ["CANCELLED", "MEMBER"],
    EXPIRED: ["EXPIRED", "SYSTEM"],
    COMPLETED: ["OUTCOME_RECORDED", "MEMBER"],
    NO_SHOW: ["OUTCOME_RECORDED", "MEMBER"],
  }[booking.status];
  if (booking.status !== initial && change) {
    const outcome = change[0] === "OUTCOME_RECORDED";
    const at = outcome
      ? booking.endAt
      : instant(Date.parse(createdAt) + 1_800_000);
    events.push(event(2, change[0], initial, booking.status, change[1], at));
  }
  const detail = {
    booking,
    attendeePhone: null,
    noticeMinutes: reference.noticeMinutes,
    depositRefundPolicy: booking.requiredDeposit ? "NO_MONEY_BACK" : null,
    blockedException: false,
    depositException: false,
    createdByMembershipId: booking.origin === "CRM" ? membershipId : null,
    cancelReason: null,
    createdAt,
    updatedAt: events.at(-1).occurredAt,
  };
  return { detail, events };
}

function seed() {
  const records = new Map();
  for (const page of [responses.firstPage, responses.lastPage])
    for (const booking of page.value.items)
      records.set(booking.id, derivedHistory(booking));
  for (const [detail, events] of [
    [responses.detail, responses.events],
    [responses.whatsappDetail, responses.whatsappEvents],
  ])
    records.set(detail.value.booking.id, {
      detail: bookingDetailSchema.parse(detail.value),
      events: bookingEventListSchema.parse(events.value).items,
    });
  for (const { detail, events } of records.values()) {
    bookingDetailSchema.parse(detail);
    bookingEventListSchema.parse({ items: events });
  }
  return records;
}

function send(response, status, body) {
  const isProblem = status >= 400;
  response.writeHead(status, {
    "Content-Type": isProblem ? "application/problem+json" : "application/json",
    "Cache-Control": "no-store",
    ...(isProblem ? { "X-Request-Id": body.requestId } : {}),
  });
  response.end(JSON.stringify(body));
  return true;
}

const problem = (response, name) =>
  send(response, problems[name].value.status, problems[name].value);

const validation = (issues) => ({
  status: 400,
  body: problemSchema.parse({
    ...problems.validation.value,
    errors: issues.map(({ path, message }) => ({
      path: `/${path.join("/")}`,
      message,
    })),
  }),
});

// The cursor names the first booking of the next page. The fixture's cursor
// has no id: it resumes at the first booking starting at that instant.
const encodeCursor = ({ startAt, id }) =>
  Buffer.from(JSON.stringify({ startAt, id })).toString("base64url");
function decodeCursor(cursor) {
  try {
    const { startAt, id } = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (
      !Number.isNaN(Date.parse(startAt)) &&
      ["string", "undefined"].includes(typeof id)
    )
      return { startAt, id };
  } catch {
    // An unreadable cursor is a validation problem below.
  }
  return undefined;
}

function listBookings(records, url) {
  const status = url.searchParams.getAll("status");
  const parsed = bookingListQuerySchema.safeParse({
    ...Object.fromEntries(url.searchParams),
    ...(status.length > 0 ? { status } : {}),
  });
  if (!parsed.success) return validation(parsed.error.issues);
  const query = parsed.data;
  const position = query.cursor && decodeCursor(query.cursor);
  if (query.cursor && !position)
    return validation([{ path: ["cursor"], message: "Invalid cursor" }]);

  const sign = query.sort === "-startAt" ? -1 : 1;
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const compare = (a, b) =>
    sign *
    (order(Date.parse(a.startAt), Date.parse(b.startAt)) ||
      (b.id === undefined ? 0 : order(a.id, b.id)));
  const matching = [...records.values()]
    .map(({ detail }) => detail.booking)
    .filter(
      (booking) =>
        (!query.customerId || booking.customer.id === query.customerId) &&
        (query.status.length === 0 || query.status.includes(booking.status)) &&
        (!query.from ||
          Date.parse(booking.startAt) >= Date.parse(query.from)) &&
        (!query.to || Date.parse(booking.startAt) < Date.parse(query.to)) &&
        (!position || compare(booking, position) >= 0),
    )
    .sort(compare);
  const next = matching[query.limit];
  return {
    status: 200,
    body: bookingPageSchema.parse({
      items: matching.slice(0, query.limit),
      nextCursor: next ? encodeCursor(next) : null,
    }),
  };
}

export function createMockBookings() {
  const state = { records: seed() };
  return async function handleMockBookings(request, response) {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const match = bookingsPath.exec(url.pathname);
    if (!match) return false;

    const [, tenantId, bookingId, events] = match;
    if (tenantId !== bookingsTenantId) return problem(response, "notFound");
    if (request.method !== "GET") return problem(response, "notFound");
    if (!bookingId) {
      const { status, body } = listBookings(state.records, url);
      return send(response, status, body);
    }
    const record = state.records.get(bookingId);
    if (!record) return problem(response, "notFound");
    return send(
      response,
      200,
      events
        ? bookingEventListSchema.parse({ items: record.events })
        : record.detail,
    );
  };
}

export const handleMockBookings = createMockBookings();
