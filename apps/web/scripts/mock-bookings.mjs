import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  bookingDetailSchema,
  bookingEventListSchema,
  bookingListQuerySchema,
  bookingPageSchema,
  cancelBookingRequestSchema,
  confirmedCrmBookingWithoutDepositSchema,
  correctOutcomeRequestSchema,
  createCrmBookingWithoutDepositRequestSchema,
  idempotencyKeySchema,
  problemSchema,
  recordOutcomeRequestSchema,
} from "@agendoxa/shared";

// OPE-02 booking mock over the shared proposal fixture, kept on its fixed
// day (`now`) so its queries return its pages exactly. Each instance keeps
// its own bookings, idempotency keys and new customers' phones in memory.
const read = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../packages/shared/fixtures/${name}`, import.meta.url),
      "utf8",
    ),
  );
const fixture = read("bookings.examples.json");
const { responses, createRequests, createResponses, problems } = fixture;
// A `newCustomer` needs only bookings.create and gets a minimal record (name,
// optional phone). A phone of an OPE-04 fixture customer, or of one created
// here, answers 409 phone_already_registered and leaves that record as is.
// With a customer directory (OPE-04 mock), its phones also answer 409 and
// each new record is added to it under the booking's customer id.
const customers = read("customers.json");
const phoneAlreadyRegistered = customers.problems.phoneAlreadyRegistered;
const customerPhones = [
  customers.customer,
  customers.blockedCustomer,
  ...customers.page.items,
  ...customers.lastPage.items,
].flatMap(({ phone }) => (phone ? [phone] : []));
const reference = responses.detail.value;
const membershipId = reference.createdByMembershipId;
// A creation copies the fixture's 201, including the resource it names when
// the request leaves `resourceId` null (any resource).
const template = createResponses.anyResource.value;
const blockedCustomerId =
  createRequests.blockedCustomer.value.customer.customerId;

export const bookingsTenantId = fixture.tenantId;
export const foreignTenantId = fixture.foreignTenantId;

const bookingsPath =
  /^\/api\/v1\/tenants\/([^/]+)\/bookings(?:\/([^/]+)(\/events)?)?$/;
// Create problems a demo reaches by typing their reason as the attendee name.
// `resource_busy` fails only the first attempt of a key, like a lock timeout.
const attendeeProblems = {
  deposit_required: "depositRequired",
  booking_lead_not_met: "bookingLeadNotMet",
  outside_open_hours: "outsideOpenHours",
  slot_unavailable: "slotUnavailable",
};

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

function send(response, status, body, headers = {}) {
  const isProblem = status >= 400;
  response.writeHead(status, {
    "Content-Type": isProblem ? "application/problem+json" : "application/json",
    "Cache-Control": "no-store",
    ...(isProblem ? { "X-Request-Id": body.requestId } : {}),
    ...headers,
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

async function readJson(request) {
  let text = "";
  for await (const chunk of request) text += chunk;
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function createBooking(state, tenantId, input, retried) {
  const { records, phones, directory } = state;
  const known = [...records.values()].map(({ detail }) => detail.booking);
  const find = (pick, id) => known.find((booking) => pick(booking).id === id);
  const fresh = "newCustomer" in input.customer && input.customer.newCustomer;
  if (
    fresh &&
    fresh.phone &&
    (phones.has(fresh.phone) || directory?.phoneTaken(tenantId, fresh.phone))
  )
    return { status: 409, body: phoneAlreadyRegistered };
  const customer = fresh
    ? { id: randomUUID(), fullName: fresh.fullName }
    : find((b) => b.customer, input.customer.customerId)?.customer;
  const serviceBooking = find((b) => b.service, input.serviceId);
  const resource = input.resourceId
    ? find((b) => b.resource, input.resourceId)?.resource
    : template.booking.resource;
  if (!customer || !serviceBooking || !resource)
    return { status: 404, body: problems.notFound.value };

  const blocked = customer.id === blockedCustomerId;
  if (blocked && !input.acknowledgeBlockedCustomer)
    return { status: 422, body: problems.customerBlocked.value };
  const named = attendeeProblems[input.attendeeName];
  if (named)
    return {
      status: problems[named].value.status,
      body: problems[named].value,
    };
  if (input.attendeeName === "resource_busy" && !retried)
    return { status: 409, body: problems.resourceBusy.value, transient: true };

  const duration =
    Date.parse(serviceBooking.endAt) - Date.parse(serviceBooking.startAt);
  const now = instant(Date.now());
  const detail = confirmedCrmBookingWithoutDepositSchema.parse({
    ...template,
    booking: {
      ...template.booking,
      id: randomUUID(),
      customer,
      attendeeName: input.attendeeName ?? null,
      service: serviceBooking.service,
      resource,
      startAt: input.startAt,
      endAt: instant(Date.parse(input.startAt) + duration),
      agreedPrice: serviceBooking.agreedPrice,
    },
    attendeePhone: input.attendeePhone ?? null,
    blockedException: blocked,
    createdAt: now,
    updatedAt: now,
  });
  const { id } = detail.booking;
  if (fresh && fresh.phone) phones.add(fresh.phone);
  if (fresh) directory?.add(tenantId, { ...customer, phone: fresh.phone });
  records.set(id, {
    detail,
    events: [
      {
        id: randomUUID(),
        eventType: "CREATED",
        fromStatus: null,
        toStatus: "CONFIRMED",
        actorKind: "MEMBER",
        actorMembershipId: membershipId,
        reason: null,
        lateChangeKind: null,
        occurredAt: now,
      },
    ],
  });
  return {
    status: 201,
    body: detail,
    headers: { Location: `/api/v1/tenants/${tenantId}/bookings/${id}` },
  };
}

async function postBooking(state, request, tenantId) {
  const key = idempotencyKeySchema.safeParse(
    request.headers["idempotency-key"],
  );
  const body = await readJson(request);
  if (!key.success)
    return validation([
      {
        path: ["Idempotency-Key"],
        message: "Missing or invalid Idempotency-Key",
      },
    ]);
  if (!body.ok) return validation([{ path: [], message: "Invalid JSON body" }]);

  // A key replays its stored answer for the same body (API-DM-10).
  const stored = state.keys.get(key.data);
  if (stored)
    return isDeepStrictEqual(stored.input, body.value)
      ? stored.result
      : { status: 409, body: problems.idempotencyKeyReused.value };

  const parsed = createCrmBookingWithoutDepositRequestSchema.safeParse(
    body.value,
  );
  const result = parsed.success
    ? createBooking(state, tenantId, parsed.data, state.busy.has(key.data))
    : validation(parsed.error.issues);
  // A transient resource_busy is not stored, so the same key may retry.
  if (result.transient) state.busy.add(key.data);
  else state.keys.set(key.data, { input: body.value, result });
  return result;
}

// RES-04 commands on one booking, with the API's state and time rules on the
// real clock (CancelBooking, BookingOutcomes). A demo creates its own booking
// (POST /bookings) at the time it needs; the fixture's ones stay on their day.
const commandPath =
  /^\/api\/v1\/tenants\/([^/]+)\/bookings\/([^/]+)\/(cancel|outcome|outcome-correction)$/;
const commandSchemas = {
  cancel: cancelBookingRequestSchema,
  outcome: recordOutcomeRequestSchema,
  "outcome-correction": correctOutcomeRequestSchema,
};
const outcomeProblems = read("booking-outcomes.examples.json").problems;
const changeExamples = read("booking-changes.examples.json").valid;
const refusal = ({ value }) => ({ status: value.status, body: value });
const noShowGraceMs = 15 * 60_000;

function applyCommand(record, command, input) {
  const { booking } = record.detail;
  const now = Date.now();
  const start = Date.parse(booking.startAt);
  const event = (eventType, toStatus, extra) => ({
    id: randomUUID(),
    eventType,
    fromStatus: booking.status,
    toStatus,
    actorKind: "MEMBER",
    actorMembershipId: membershipId,
    reason: null,
    lateChangeKind: null,
    occurredAt: instant(now),
    ...extra,
  });
  let status, cancelReason, change;
  if (command === "cancel") {
    const hold = booking.status === "HOLD";
    const customer = input.cause === "CUSTOMER_REQUEST";
    const slot = input.expectedSourceSlot;
    if (
      !["CONFIRMED", "PENDING_PAYMENT_REVIEW", "HOLD"].includes(
        booking.status,
      ) ||
      (hold &&
        (!booking.holdExpiresAt ||
          now >= Date.parse(booking.holdExpiresAt) ||
          now >= start)) ||
      (customer && now >= start) ||
      (slot &&
        (slot.resourceId.toLowerCase() !== booking.resource.id ||
          Date.parse(slot.startAt) !== start))
    )
      return refusal(changeExamples.staleSource);
    const { noticeMinutes, depositRefundPolicy } = record.detail;
    const late = customer && !hold && now > start - noticeMinutes * 60_000;
    if (late && !input.acceptLateConsequence && !input.adminException)
      return {
        status: 422,
        body: problemSchema.parse({
          ...changeExamples.lateChange.value,
          lateChange: {
            noticeMinutes,
            startAt: booking.startAt,
            depositRefundPolicy,
          },
        }),
      };
    status = "CANCELLED";
    cancelReason = input.reason?.trim() || null;
    change = event("CANCELLED", status, {
      reason: cancelReason ?? input.cause,
      lateChangeKind: late ? "LATE_CANCELLATION" : null,
    });
  } else {
    const correction = command === "outcome-correction";
    const from = !correction
      ? "CONFIRMED"
      : input.outcome === "COMPLETED"
        ? "NO_SHOW"
        : "COMPLETED";
    if (booking.status !== from)
      return refusal(outcomeProblems.outcomeAlreadyRecorded);
    if (now < start + (input.outcome === "NO_SHOW" ? noShowGraceMs : 0))
      return refusal(outcomeProblems.tooEarly);
    status = input.outcome;
    cancelReason = record.detail.cancelReason;
    change = event(
      correction ? "OUTCOME_CORRECTED" : "OUTCOME_RECORDED",
      status,
      { reason: correction ? input.reason : null },
    );
  }
  record.detail = bookingDetailSchema.parse({
    ...record.detail,
    booking: {
      ...booking,
      status,
      pendingOperationalClose: false,
      holdExpiresAt: status === "CANCELLED" ? null : booking.holdExpiresAt,
    },
    cancelReason,
    updatedAt: instant(now),
  });
  record.events.push(change);
  return { status: 200, body: record.detail };
}

// Only an applied command is stored for its key: a refusal rolls back, so the
// same key may try again (PLT-01).
async function postCommand(state, request, bookingId, command) {
  const key = idempotencyKeySchema.safeParse(
    request.headers["idempotency-key"],
  );
  const body = await readJson(request);
  if (!key.success)
    return validation([
      {
        path: ["Idempotency-Key"],
        message: "Missing or invalid Idempotency-Key",
      },
    ]);
  if (!body.ok) return validation([{ path: [], message: "Invalid JSON body" }]);
  const sent = { bookingId, command, body: body.value };
  const stored = state.keys.get(key.data);
  if (stored)
    return isDeepStrictEqual(stored.input, sent)
      ? stored.result
      : { status: 409, body: problems.idempotencyKeyReused.value };
  const parsed = commandSchemas[command].safeParse(body.value);
  if (!parsed.success) return validation(parsed.error.issues);
  const record = state.records.get(bookingId);
  if (!record) return { status: 404, body: problems.notFound.value };
  const result = applyCommand(record, command, parsed.data);
  if (result.status === 200) state.keys.set(key.data, { input: sent, result });
  return result;
}

export function createMockBookings(directory) {
  const state = {
    directory,
    records: seed(),
    keys: new Map(),
    busy: new Set(),
    phones: new Set(customerPhones),
  };
  return async function handleMockBookings(request, response) {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const commandMatch = commandPath.exec(url.pathname);
    if (commandMatch && request.method === "POST") {
      const [, tenantId, bookingId, command] = commandMatch;
      if (tenantId !== bookingsTenantId) return problem(response, "notFound");
      const { status, body } = await postCommand(
        state,
        request,
        bookingId,
        command,
      );
      return send(response, status, body);
    }
    const match = bookingsPath.exec(url.pathname);
    if (!match) return false;

    const [, tenantId, bookingId, events] = match;
    if (tenantId !== bookingsTenantId) return problem(response, "notFound");
    if (!bookingId && request.method === "POST") {
      const { status, body, headers } = await postBooking(
        state,
        request,
        tenantId,
      );
      return send(response, status, body, headers);
    }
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
