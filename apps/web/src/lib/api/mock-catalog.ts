import "server-only";

import {
  catalogIdempotencyKeySchema,
  createResourceRequestSchema,
  createServiceRequestSchema,
  resourceListSchema,
  resourceSchema,
  serviceListSchema,
  serviceSchema,
  sessionViewSchema,
  tenantContextViewSchema,
  updateResourceRequestSchema,
  updateServiceRequestSchema,
  uuidSchema,
  type CreateResourceRequest,
  type CreateServiceRequest,
  type Resource,
  type Service,
  type UpdateResourceRequest,
  type UpdateServiceRequest,
} from "@agendoxa/shared";
import { headers as incomingHeaders } from "next/headers";
import {
  ApiHttpError,
  getSessionCookieName,
  requestAuthenticatedJson,
  requestJson,
  requestNoContent,
} from "./http-client";
import {
  isLegacyUnauthenticatedDemo,
  readSingleSessionCookie,
} from "./session";

const CATALOG_TIMEOUT_MS = 5_000;

export function catalogMockEnabled(): boolean {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.CFG_02_MOCK_CATALOG === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

export function catalogEnabled(): boolean {
  return catalogMockEnabled() || !isLegacyUnauthenticatedDemo();
}

function tenantPath(
  tenantId: string,
  endpoint: string,
): `/api/v1/tenants/${string}` {
  if (!catalogEnabled()) throw new ApiHttpError(404, undefined);
  if (!uuidSchema.safeParse(tenantId).success) {
    throw new ApiHttpError(404, undefined);
  }
  return `/api/v1/tenants/${tenantId}${endpoint}`;
}

function baseOptions() {
  return {
    cache: "no-store",
    signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
  } as const;
}

async function requireSessionToken() {
  const { token } = await readSingleSessionCookie();
  if (!token) throw new ApiHttpError(401, undefined);
  return token;
}

async function readCatalog(tenantId: string, endpoint: string) {
  const path = tenantPath(tenantId, endpoint);
  if (catalogMockEnabled()) return requestJson(path, baseOptions());
  return requestAuthenticatedJson(
    path,
    await requireSessionToken(),
    baseOptions(),
  );
}

function readSession(token: string) {
  return requestAuthenticatedJson("/api/v1/session", token, baseOptions()).then(
    (data) => sessionViewSchema.parse(data),
  );
}

export type CatalogMutation = { userId: string | null; key: string };

async function mutationOptions(
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  { userId, key }: CatalogMutation,
  body?: object,
) {
  const headers = new Headers({
    "Idempotency-Key": catalogIdempotencyKeySchema.parse(key),
  });
  if (body) headers.set("Content-Type", "application/json");
  if (!catalogMockEnabled()) {
    const token = await requireSessionToken();
    const origin = (await incomingHeaders()).get("origin");
    if (!origin) throw new ApiHttpError(403, undefined);
    const session = await readSession(token);
    if (session.user.id !== userId) throw new ApiHttpError(403, undefined);
    headers.set("Cookie", `${getSessionCookieName()}=${token}`);
    headers.set("Origin", origin);
    headers.set("X-CSRF-Token", session.csrfToken);
  }
  return {
    ...baseOptions(),
    method,
    headers,
    body: body && JSON.stringify(body),
  };
}

export async function getCatalogPermissions(tenantId: string): Promise<{
  canManage: boolean;
  userId: string | null;
}> {
  const data = await readCatalog(tenantId, "/me");
  const context = tenantContextViewSchema.parse(data);
  if (
    context.tenantId !== tenantId ||
    !context.permissions.includes("schedule.view")
  ) {
    throw new ApiHttpError(403, undefined);
  }
  const canManage = context.permissions.includes("catalog.manage");
  if (!canManage || catalogMockEnabled()) return { canManage, userId: null };
  return {
    canManage,
    userId: (await readSession(await requireSessionToken())).user.id,
  };
}

export type CatalogScreenData = {
  canManage: boolean;
  userId: string | null;
  services: Service[];
  resources: Resource[];
  allResources: Resource[];
  compatibleByService: Record<string, Resource[]>;
};

export async function getCatalogData(
  tenantId: string,
  includeInactive: boolean,
): Promise<CatalogScreenData> {
  const query = `?includeInactive=${includeInactive ? "true" : "false"}`;
  const [{ canManage, userId }, servicesRaw, resourcesRaw, allResourcesRaw] =
    await Promise.all([
      getCatalogPermissions(tenantId),
      readCatalog(tenantId, `/services${query}`),
      readCatalog(tenantId, `/resources${query}`),
      includeInactive
        ? Promise.resolve(undefined)
        : readCatalog(tenantId, "/resources?includeInactive=true"),
    ]);

  const services = serviceListSchema.parse(servicesRaw).items;
  const resources = resourceListSchema.parse(resourcesRaw).items;
  const allResources = allResourcesRaw
    ? resourceListSchema.parse(allResourcesRaw).items
    : resources;

  const compatibilityEntries = await Promise.all(
    services.map(async (service) => {
      const linkedRaw = await readCatalog(
        tenantId,
        `/services/${service.id}/resources`,
      );
      return [service.id, resourceListSchema.parse(linkedRaw).items] as const;
    }),
  );

  return {
    canManage,
    userId,
    services,
    resources,
    allResources,
    compatibleByService: Object.fromEntries(compatibilityEntries),
  };
}

export async function createCatalogService(
  tenantId: string,
  input: CreateServiceRequest,
  mutation: CatalogMutation,
): Promise<Service> {
  const body = createServiceRequestSchema.parse(input);
  const data = await requestJson(
    tenantPath(tenantId, "/services"),
    await mutationOptions("POST", mutation, body),
  );
  return serviceSchema.parse(data);
}

export async function updateCatalogService(
  tenantId: string,
  serviceId: string,
  patch: UpdateServiceRequest,
  mutation: CatalogMutation,
): Promise<Service> {
  const id = uuidSchema.parse(serviceId);
  const body = updateServiceRequestSchema.parse(patch);
  const data = await requestJson(
    tenantPath(tenantId, `/services/${id}`),
    await mutationOptions("PATCH", mutation, body),
  );
  return serviceSchema.parse(data);
}

export async function createCatalogResource(
  tenantId: string,
  input: CreateResourceRequest,
  mutation: CatalogMutation,
): Promise<Resource> {
  const body = createResourceRequestSchema.parse(input);
  const data = await requestJson(
    tenantPath(tenantId, "/resources"),
    await mutationOptions("POST", mutation, body),
  );
  return resourceSchema.parse(data);
}

export async function updateCatalogResource(
  tenantId: string,
  resourceId: string,
  patch: UpdateResourceRequest,
  mutation: CatalogMutation,
): Promise<Resource> {
  const id = uuidSchema.parse(resourceId);
  const body = updateResourceRequestSchema.parse(patch);
  const data = await requestJson(
    tenantPath(tenantId, `/resources/${id}`),
    await mutationOptions("PATCH", mutation, body),
  );
  return resourceSchema.parse(data);
}

export async function linkCatalogServiceResource(
  tenantId: string,
  serviceId: string,
  resourceId: string,
  mutation: CatalogMutation,
): Promise<void> {
  const sid = uuidSchema.parse(serviceId);
  const rid = uuidSchema.parse(resourceId);
  await requestNoContent(
    tenantPath(tenantId, `/services/${sid}/resources/${rid}`),
    await mutationOptions("PUT", mutation),
  );
}

export async function unlinkCatalogServiceResource(
  tenantId: string,
  serviceId: string,
  resourceId: string,
  mutation: CatalogMutation,
): Promise<void> {
  const sid = uuidSchema.parse(serviceId);
  const rid = uuidSchema.parse(resourceId);
  await requestNoContent(
    tenantPath(tenantId, `/services/${sid}/resources/${rid}`),
    await mutationOptions("DELETE", mutation),
  );
}
