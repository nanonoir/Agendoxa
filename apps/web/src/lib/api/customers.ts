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
  sessionViewSchema,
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
import { headers as incomingHeaders } from "next/headers";
import {
  ApiHttpError,
  requestAuthenticatedJson,
  requestJson,
} from "./http-client";
import {
  getCurrentSession,
  getTenantAccess,
  isLegacyUnauthenticatedDemo,
  readSingleSessionCookie,
} from "./session";

const CUSTOMERS_TIMEOUT_MS = 5_000;

export function customersMockEnabled(): boolean {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.OPE_04_MOCK_CUSTOMERS === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

export function customersEnabled(): boolean {
  return customersMockEnabled() || !isLegacyUnauthenticatedDemo();
}
function tenantPath(
  tenantId: string,
  endpoint: string,
  enabled = customersEnabled(),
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

async function requestTenantJson(
  tenantId: string,
  endpoint: string,
  init?: Omit<RequestInit, "credentials" | "redirect" | "cache">,
  enabled?: boolean,
  userId?: string | null,
): Promise<unknown> {
  const path = tenantPath(tenantId, endpoint, enabled);
  const options = requestOptions(init);
  if (isLegacyUnauthenticatedDemo()) {
    return requestJson(path, { ...options, cache: "no-store" });
  }
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  if (init?.method && !customersMockEnabled()) {
    const origin = (await incomingHeaders()).get("origin");
    if (!origin) throw new ApiHttpError(403, undefined);
    const session = sessionViewSchema.parse(
      await requestAuthenticatedJson(
        "/api/v1/session",
        token,
        requestOptions(),
      ),
    );
    if (session.user.id !== userId) throw new ApiHttpError(403, undefined);
    const headers = new Headers(options.headers);
    headers.set("Origin", origin);
    headers.set("X-CSRF-Token", session.csrfToken);
    return requestAuthenticatedJson(path, token, { ...options, headers });
  }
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
  userId: string | null;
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
  const canManage = granted.has("customers.manage");
  const canRestrict = granted.has("customers.restrict");
  const canCreateBooking = granted.has("bookings.create");
  if (customersMockEnabled() || (!canManage && !canRestrict)) {
    return { canManage, canRestrict, canCreateBooking, userId: null };
  }
  const session = await getCurrentSession();
  if (session.kind !== "authenticated") {
    throw new ApiHttpError(accessStatus[session.kind], undefined);
  }
  return {
    canManage,
    canRestrict,
    canCreateBooking,
    userId: session.session.user.id,
  };
}

export type CustomerMutation = { key: string; userId: string | null };

function writeCustomer(
  tenantId: string,
  endpoint: string,
  method: "POST" | "PATCH",
  body: object,
  mutation: CustomerMutation,
) {
  return requestTenantJson(
    tenantId,
    endpoint,
    {
      method,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKeySchema.parse(mutation.key),
      },
      body: JSON.stringify(body),
    },
    undefined,
    mutation.userId,
  );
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
  mutation: CustomerMutation,
): Promise<CustomerDetail> {
  const data = await writeCustomer(
    tenantId,
    "/customers",
    "POST",
    createCustomerRequestSchema.parse(input),
    mutation,
  );
  return customerDetailSchema.parse(data);
}

export async function updateCustomer(
  tenantId: string,
  customerId: string,
  patch: UpdateCustomerRequest,
  mutation: CustomerMutation,
): Promise<CustomerDetail> {
  const id = uuidSchema.parse(customerId);
  const data = await writeCustomer(
    tenantId,
    `/customers/${id}`,
    "PATCH",
    updateCustomerRequestSchema.parse(patch),
    mutation,
  );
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
  mutation: CustomerMutation,
): Promise<Restriction> {
  const id = uuidSchema.parse(customerId);
  const data = await writeCustomer(
    tenantId,
    `/customers/${id}/restrictions`,
    "POST",
    applyRestrictionRequestSchema.parse(input),
    mutation,
  );
  return restrictionSchema.parse(data);
}

export async function removeCustomerRestriction(
  tenantId: string,
  customerId: string,
  input: RemoveRestrictionRequest,
  mutation: CustomerMutation,
): Promise<Restriction> {
  const id = uuidSchema.parse(customerId);
  const data = await writeCustomer(
    tenantId,
    `/customers/${id}/restrictions/current/removal`,
    "POST",
    removeRestrictionRequestSchema.parse(input),
    mutation,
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
