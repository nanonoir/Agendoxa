import "server-only";

import {
  applyRestrictionRequestSchema,
  bookingPageSchema,
  createCustomerRequestSchema,
  customerDetailSchema,
  customerPageSchema,
  idempotencyKeySchema,
  removeRestrictionRequestSchema,
  restrictionListSchema,
  restrictionSchema,
  tenantContextViewSchema,
  updateCustomerRequestSchema,
  uuidSchema,
  type ApplyRestrictionRequest,
  type BookingPage,
  type CreateCustomerRequest,
  type CustomerDetail,
  type CustomerPage,
  type RemoveRestrictionRequest,
  type Restriction,
  type RestrictionList,
  type TenantContextView,
  type UpdateCustomerRequest,
} from "@agendoxa/shared";
import { cookies } from "next/headers";
import {
  ApiHttpError,
  getSessionCookieName,
  requestAuthenticatedJson,
  requestJson,
} from "./http-client";
import { getTenantAccess, isLegacyUnauthenticatedDemo } from "./session";

const CUSTOMERS_TIMEOUT_MS = 5_000;

// OPE-04 runs over the real CON-02 §7.6 (/customers*) and §7.5 (/bookings) paths.
// Until CLI-01 (#96) and RES-03 (#92) ship in @agendoxa/api, the screen is gated
// to the local mock API; removing this flag enables the real backend directly.
export function customersMockEnabled(): boolean {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.OPE_04_MOCK_CUSTOMERS === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

// `enabled` lets another demo gate a read it shares, such as the customer
// search of the OPE-02 booking form under its own flag.
function tenantPath(
  tenantId: string,
  endpoint: string,
  enabled = customersMockEnabled(),
): `/api/v1/tenants/${string}` {
  if (!enabled) throw new ApiHttpError(404, undefined);
  if (!uuidSchema.safeParse(tenantId).success) {
    throw new ApiHttpError(404, undefined);
  }
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

function requestOptions(
  init?: Omit<RequestInit, "credentials" | "redirect" | "cache">,
) {
  return {
    ...init,
    signal: AbortSignal.timeout(CUSTOMERS_TIMEOUT_MS),
  } as const;
}

async function readSingleSessionToken(): Promise<string | null> {
  const cookieStore = await cookies();
  const matches = cookieStore.getAll(getSessionCookieName());
  if (matches.length !== 1 || !matches[0]?.value) return null;
  return matches[0].value;
}

async function requestTenantJson(
  tenantId: string,
  endpoint: string,
  init?: Omit<RequestInit, "credentials" | "redirect" | "cache">,
  enabled?: boolean,
): Promise<unknown> {
  const path = tenantPath(tenantId, endpoint, enabled);
  const options = requestOptions(init);
  if (isLegacyUnauthenticatedDemo()) {
    return requestJson(path, { ...options, cache: "no-store" });
  }
  const token = await readSingleSessionToken();
  if (!token) throw new ApiHttpError(401, undefined);
  return requestAuthenticatedJson(path, token, options);
}

const accessStatus = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  unavailable: 503,
} as const;

export type CustomerPermissions = {
  canManage: boolean;
  canRestrict: boolean;
  canCreateBooking: boolean;
};

async function readTenantContext(tenantId: string): Promise<TenantContextView> {
  if (isLegacyUnauthenticatedDemo()) {
    return tenantContextViewSchema.parse(
      await requestJson(tenantPath(tenantId, "/me"), {
        cache: "no-store",
        signal: AbortSignal.timeout(CUSTOMERS_TIMEOUT_MS),
      }),
    );
  }
  tenantPath(tenantId, "/me");
  const access = await getTenantAccess(tenantId);
  if (access.kind !== "ok") {
    throw new ApiHttpError(accessStatus[access.kind], undefined);
  }
  return access.context;
}

// Usability only: hiding controls never replaces backend permission checks (API-DM-08).
export async function getCustomerPermissions(
  tenantId: string,
): Promise<CustomerPermissions> {
  const context = await readTenantContext(tenantId);
  const granted = new Set(context.permissions);
  if (context.tenantId !== tenantId || !granted.has("schedule.view")) {
    throw new ApiHttpError(403, undefined);
  }
  return {
    canManage: granted.has("customers.manage"),
    canRestrict: granted.has("customers.restrict"),
    canCreateBooking: granted.has("bookings.create"),
  };
}

export async function listCustomers(
  tenantId: string,
  {
    query,
    cursor,
    limit = 25,
    enabled,
  }: {
    query?: string;
    cursor?: string;
    limit?: number;
    enabled?: boolean;
  } = {},
): Promise<CustomerPage> {
  const params = new URLSearchParams();
  if (query) params.set("query", query);
  if (cursor) params.set("cursor", cursor);
  params.set("limit", String(limit));
  const data = await requestTenantJson(
    tenantId,
    `/customers?${params}`,
    undefined,
    enabled,
  );
  return customerPageSchema.parse(data);
}

export async function getCustomer(
  tenantId: string,
  customerId: string,
): Promise<CustomerDetail> {
  if (!uuidSchema.safeParse(customerId).success) {
    throw new ApiHttpError(404, undefined);
  }
  const data = await requestTenantJson(tenantId, `/customers/${customerId}`);
  return customerDetailSchema.parse(data);
}

export async function createCustomer(
  tenantId: string,
  input: CreateCustomerRequest,
  idempotencyKey: string,
): Promise<CustomerDetail> {
  const body = createCustomerRequestSchema.parse(input);
  const key = idempotencyKeySchema.parse(idempotencyKey);
  const data = await requestTenantJson(tenantId, "/customers", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });
  return customerDetailSchema.parse(data);
}

export async function updateCustomer(
  tenantId: string,
  customerId: string,
  patch: UpdateCustomerRequest,
): Promise<CustomerDetail> {
  const id = uuidSchema.parse(customerId);
  const body = updateCustomerRequestSchema.parse(patch);
  const data = await requestTenantJson(tenantId, `/customers/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return customerDetailSchema.parse(data);
}

export async function listCustomerRestrictions(
  tenantId: string,
  customerId: string,
): Promise<RestrictionList> {
  if (!uuidSchema.safeParse(customerId).success) {
    throw new ApiHttpError(404, undefined);
  }
  const data = await requestTenantJson(
    tenantId,
    `/customers/${customerId}/restrictions`,
  );
  return restrictionListSchema.parse(data);
}

export async function applyCustomerRestriction(
  tenantId: string,
  customerId: string,
  input: ApplyRestrictionRequest,
  idempotencyKey: string,
): Promise<Restriction> {
  const id = uuidSchema.parse(customerId);
  const body = applyRestrictionRequestSchema.parse(input);
  const key = idempotencyKeySchema.parse(idempotencyKey);
  const data = await requestTenantJson(
    tenantId,
    `/customers/${id}/restrictions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    },
  );
  return restrictionSchema.parse(data);
}

export async function removeCustomerRestriction(
  tenantId: string,
  customerId: string,
  input: RemoveRestrictionRequest,
  idempotencyKey: string,
): Promise<Restriction> {
  const id = uuidSchema.parse(customerId);
  const body = removeRestrictionRequestSchema.parse(input);
  const key = idempotencyKeySchema.parse(idempotencyKey);
  const data = await requestTenantJson(
    tenantId,
    `/customers/${id}/restrictions/current/removal`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    },
  );
  return restrictionSchema.parse(data);
}

export async function listCustomerBookings(
  tenantId: string,
  customerId: string,
  {
    cursor,
    limit = 10,
  }: {
    cursor?: string;
    limit?: number;
  } = {},
): Promise<BookingPage> {
  if (!uuidSchema.safeParse(customerId).success) {
    throw new ApiHttpError(404, undefined);
  }
  const params = new URLSearchParams({
    customerId,
    sort: "-startAt",
    limit: String(limit),
  });
  if (cursor) params.set("cursor", cursor);
  const data = await requestTenantJson(tenantId, `/bookings?${params}`);
  return bookingPageSchema.parse(data);
}
