import "server-only";

import {
  bookingDetailSchema,
  bookingEventListSchema,
  bookingPageSchema,
  cancelBookingRequestSchema,
  correctOutcomeRequestSchema,
  createCrmBookingWithoutDepositRequestSchema,
  customerListQuerySchema,
  freeSlotListSchema,
  freeSlotsQuerySchema,
  idempotencyKeySchema,
  recordOutcomeRequestSchema,
  resourceListSchema,
  serviceListSchema,
  sessionViewSchema,
  tenantContextViewSchema,
  tenantProfileSchema,
  uuidSchema,
  type BookingDetail,
  type BookingEvent,
  type BookingPage,
  type CancelBookingRequest,
  type CorrectOutcomeRequest,
  type CreateCrmBookingWithoutDepositRequest,
  type CustomerSummary,
  type FreeSlotsQuery,
  type RecordOutcomeRequest,
  type TenantContextView,
} from "@agendoxa/shared";
import { headers as incomingHeaders } from "next/headers";
import {
  bookingFailure,
  bookingListSearch,
  type BookingFailure,
  type BookingListInput,
} from "./bookings-contract.mjs";
import { listCustomers } from "./customers";
import {
  ApiHttpError,
  ApiNetworkError,
  requestAuthenticatedJson,
  requestJson,
} from "./http-client";
import {
  getTenantAccess,
  isLegacyUnauthenticatedDemo,
  readSingleSessionCookie,
} from "./session";

export type { BookingFailure, BookingListInput };
export type BookingResult<T> =
  { ok: true; value: T } | { ok: false; failure: BookingFailure };

export function bookingsMockEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.OPE_02_MOCK_BOOKINGS === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

export function bookingsEnabled() {
  return bookingsMockEnabled() || !isLegacyUnauthenticatedDemo();
}

const notFound = { ok: false, failure: { kind: "not_found" } } as const;

function tenantPath(
  tenantId: string,
  endpoint: string,
): `/api/v1/tenants/${string}` | undefined {
  if (!bookingsEnabled() || !uuidSchema.safeParse(tenantId).success)
    return undefined;
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

const requestOptions = () =>
  ({ cache: "no-store", signal: AbortSignal.timeout(5_000) }) as const;

async function requestBooking(
  path: `/${string}`,
  options: RequestInit,
  userId?: string | null,
) {
  if (bookingsMockEnabled()) return requestJson(path, options);
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  if (options.method !== "POST")
    return requestAuthenticatedJson(path, token, options);

  const origin = (await incomingHeaders()).get("origin");
  if (!origin) throw new ApiHttpError(403, undefined);
  const session = sessionViewSchema.parse(
    await requestAuthenticatedJson("/api/v1/session", token, requestOptions()),
  );
  if (session.user.id !== userId) throw new ApiHttpError(403, undefined);
  const headers = new Headers(options.headers);
  headers.set("Origin", origin);
  headers.set("X-CSRF-Token", session.csrfToken);
  return requestAuthenticatedJson(path, token, { ...options, headers });
}

// Statuses become a typed failure; a success that breaks the contract still
// throws, since no screen can recover from it.
async function run<T>(
  path: `/${string}` | undefined,
  parse: (data: unknown) => T,
  options: RequestInit = requestOptions(),
  userId?: string | null,
): Promise<BookingResult<T>> {
  if (!path) return notFound;
  try {
    return {
      ok: true,
      value: parse(await requestBooking(path, options, userId)),
    };
  } catch (cause) {
    return failed(cause);
  }
}

export function getBookingTimezone(
  tenantId: string,
): Promise<BookingResult<string>> {
  if (bookingsMockEnabled())
    return Promise.resolve({
      ok: true,
      value: "America/Argentina/Buenos_Aires",
    });
  return run(
    tenantPath(tenantId, ""),
    (data) => tenantProfileSchema.parse(data).timezone,
  );
}

function failed(cause: unknown): { ok: false; failure: BookingFailure } {
  if (cause instanceof ApiHttpError)
    return { ok: false, failure: bookingFailure(cause.status, cause.body) };
  if (cause instanceof ApiNetworkError)
    return {
      ok: false,
      failure: { kind: "unavailable", retryWithSameKey: true },
    };
  throw cause;
}

// Which booking actions to offer. Hiding one is usability only: the API
// checks the permission again on every command (API-DM-08).
export type BookingPermissions = {
  canCreate: boolean;
  canCancel: boolean;
  canRecordOutcome: boolean;
  canCorrectOutcome: boolean;
};

// With a session (ACC-01), the grants come from the cookie-bound /me, like
// the agenda's. The legacy demo without login reads the mock /me.
export async function getBookingPermissions(
  tenantId: string,
): Promise<BookingResult<BookingPermissions>> {
  const path = tenantPath(tenantId, "/me");
  let context: BookingResult<TenantContextView>;
  if (!path || isLegacyUnauthenticatedDemo()) {
    context = await run(path, (data) => tenantContextViewSchema.parse(data));
  } else {
    const access = await getTenantAccess(tenantId);
    context =
      access.kind === "ok"
        ? { ok: true, value: access.context }
        : {
            ok: false,
            failure:
              access.kind === "unavailable"
                ? { kind: "unavailable", retryWithSameKey: true }
                : { kind: access.kind },
          };
  }
  if (!context.ok) return context;
  const granted = new Set(context.value.permissions);
  if (context.value.tenantId !== tenantId || !granted.has("schedule.view"))
    return { ok: false, failure: { kind: "forbidden" } };
  return {
    ok: true,
    value: {
      canCreate: granted.has("bookings.create"),
      canCancel: granted.has("bookings.cancel"),
      canRecordOutcome: granted.has("bookings.record_outcome"),
      canCorrectOutcome: granted.has("bookings.correct_outcome"),
    },
  };
}

// `from` is inclusive and `to` exclusive, both instants on the start. A
// cursor is valid only with the filters that produced it (API-DM-05).
export function listBookings(
  tenantId: string,
  query: BookingListInput = {},
): Promise<BookingResult<BookingPage>> {
  const search = bookingListSearch(query);
  return run(
    tenantPath(tenantId, `/bookings${search ? `?${search}` : ""}`),
    (data) => bookingPageSchema.parse(data),
  );
}

const bookingPath = (tenantId: string, bookingId: string, endpoint = "") =>
  uuidSchema.safeParse(bookingId).success
    ? tenantPath(tenantId, `/bookings/${bookingId}${endpoint}`)
    : undefined;

export function getBooking(
  tenantId: string,
  bookingId: string,
): Promise<BookingResult<BookingDetail>> {
  return run(bookingPath(tenantId, bookingId), (data) =>
    bookingDetailSchema.parse(data),
  );
}

// Ordered by occurrence and never empty: the first event is CREATED.
export function getBookingEvents(
  tenantId: string,
  bookingId: string,
): Promise<BookingResult<BookingEvent[]>> {
  return run(
    bookingPath(tenantId, bookingId, "/events"),
    (data) => bookingEventListSchema.parse(data).items,
  );
}

// Reads of the manual booking form (CON-02 §7.3, §7.5). The free slots never
// reserve (BR-DISP-04): the create command checks the choice again.
export const listBookableServices = (tenantId: string) =>
  run(tenantPath(tenantId, "/services"), (data) =>
    serviceListSchema.parse(data).items.filter(({ isActive }) => isActive),
  );

export const listServiceResources = (tenantId: string, serviceId: string) =>
  run(
    uuidSchema.safeParse(serviceId).success
      ? tenantPath(tenantId, `/services/${serviceId}/resources`)
      : undefined,
    (data) => resourceListSchema.parse(data).items,
  );

export function listFreeSlots(tenantId: string, query: FreeSlotsQuery) {
  const valid = freeSlotsQuerySchema.safeParse(query);
  const search = valid.success
    ? new URLSearchParams(
        Object.entries(valid.data).filter(([, v]) => v !== undefined),
      )
    : undefined;
  return run(
    search ? tenantPath(tenantId, `/free-slots?${search}`) : undefined,
    (data) => freeSlotListSchema.parse(data).items,
  );
}

export async function searchBookingCustomers(
  tenantId: string,
  query: string,
): Promise<BookingResult<CustomerSummary[]>> {
  if (!bookingsEnabled()) return notFound;
  // The form checks it first; an out-of-range search never reaches the API.
  const trimmed = query.trim() || undefined;
  if (!customerListQuerySchema.safeParse({ query: trimmed }).success)
    return { ok: false, failure: { kind: "validation", errors: [] } };
  try {
    const page = await listCustomers(tenantId, {
      query: trimmed,
      limit: 10,
      enabled: true,
    });
    return { ok: true, value: page.items };
  } catch (cause) {
    return failed(cause);
  }
}

// Needs bookings.create (API-DM-08), which getBookingPermissions reports as
// canCreate. With `resourceId: null`, the API assigns a compatible resource
// and the 201 names it. The caller generates the key once per intended
// booking and reuses it only when the failure says `retryWithSameKey`; a
// changed request needs a new one.
export function createBooking(
  tenantId: string,
  input: CreateCrmBookingWithoutDepositRequest,
  idempotencyKey: string,
  userId: string | null,
): Promise<BookingResult<BookingDetail>> {
  return run(
    tenantPath(tenantId, "/bookings"),
    (data) => bookingDetailSchema.parse(data),
    {
      ...requestOptions(),
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKeySchema.parse(idempotencyKey),
      },
      body: JSON.stringify(
        createCrmBookingWithoutDepositRequestSchema.parse(input),
      ),
    },
    userId,
  );
}

// Commands on one booking (RES-04): each answers the updated detail. Like
// createBooking, the caller keeps one key per intended change and reuses it
// only when the failure says `retryWithSameKey`.
function postBookingCommand(
  tenantId: string,
  bookingId: string,
  endpoint: string,
  body: unknown,
  idempotencyKey: string,
  userId: string | null,
): Promise<BookingResult<BookingDetail>> {
  return run(
    bookingPath(tenantId, bookingId, endpoint),
    (data) => bookingDetailSchema.parse(data),
    {
      ...requestOptions(),
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKeySchema.parse(idempotencyKey),
      },
      body: JSON.stringify(body),
    },
    userId,
  );
}

// Needs bookings.cancel (canCancel).
export const cancelBooking = (
  tenantId: string,
  bookingId: string,
  input: CancelBookingRequest,
  idempotencyKey: string,
  userId: string | null,
) =>
  postBookingCommand(
    tenantId,
    bookingId,
    "/cancel",
    cancelBookingRequestSchema.parse(input),
    idempotencyKey,
    userId,
  );

// Needs bookings.record_outcome (canRecordOutcome).
export const recordBookingOutcome = (
  tenantId: string,
  bookingId: string,
  input: RecordOutcomeRequest,
  idempotencyKey: string,
  userId: string | null,
) =>
  postBookingCommand(
    tenantId,
    bookingId,
    "/outcome",
    recordOutcomeRequestSchema.parse(input),
    idempotencyKey,
    userId,
  );

// Needs bookings.correct_outcome (canCorrectOutcome).
export const correctBookingOutcome = (
  tenantId: string,
  bookingId: string,
  input: CorrectOutcomeRequest,
  idempotencyKey: string,
  userId: string | null,
) =>
  postBookingCommand(
    tenantId,
    bookingId,
    "/outcome-correction",
    correctOutcomeRequestSchema.parse(input),
    idempotencyKey,
    userId,
  );
