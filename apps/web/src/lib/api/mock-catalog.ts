import "server-only";

import {
  catalogIdempotencyKeySchema,
  createResourceRequestSchema,
  createServiceRequestSchema,
  resourceListSchema,
  resourceSchema,
  serviceListSchema,
  serviceSchema,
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
import { ApiHttpError, requestJson, requestNoContent } from "./http-client";

const CATALOG_TIMEOUT_MS = 5_000;

export function catalogMockEnabled(): boolean {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.CFG_02_MOCK_CATALOG === "1" &&
    process.env.API_BASE_URL === "http://127.0.0.1:3101"
  );
}

function tenantPath(
  tenantId: string,
  endpoint: string,
): `/api/v1/tenants/${string}` {
  if (!catalogMockEnabled()) throw new ApiHttpError(403, undefined);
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

export async function getCatalogPermissions(tenantId: string): Promise<{
  canManage: boolean;
}> {
  const data = await requestJson(tenantPath(tenantId, "/me"), baseOptions());
  const context = tenantContextViewSchema.parse(data);
  if (
    context.tenantId !== tenantId ||
    !context.permissions.includes("schedule.view")
  ) {
    throw new ApiHttpError(403, undefined);
  }
  return { canManage: context.permissions.includes("catalog.manage") };
}

export type CatalogScreenData = {
  canManage: boolean;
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
  const [{ canManage }, servicesRaw, resourcesRaw, allResourcesRaw] =
    await Promise.all([
      getCatalogPermissions(tenantId),
      requestJson(tenantPath(tenantId, `/services${query}`), baseOptions()),
      requestJson(tenantPath(tenantId, `/resources${query}`), baseOptions()),
      includeInactive
        ? Promise.resolve(undefined)
        : requestJson(
            tenantPath(tenantId, "/resources?includeInactive=true"),
            baseOptions(),
          ),
    ]);

  const services = serviceListSchema.parse(servicesRaw).items;
  const resources = resourceListSchema.parse(resourcesRaw).items;
  const allResources = allResourcesRaw
    ? resourceListSchema.parse(allResourcesRaw).items
    : resources;

  const compatibilityEntries = await Promise.all(
    services.map(async (service) => {
      const linkedRaw = await requestJson(
        tenantPath(tenantId, `/services/${service.id}/resources`),
        baseOptions(),
      );
      return [service.id, resourceListSchema.parse(linkedRaw).items] as const;
    }),
  );

  return {
    canManage,
    services,
    resources,
    allResources,
    compatibleByService: Object.fromEntries(compatibilityEntries),
  };
}

export async function createCatalogService(
  tenantId: string,
  input: CreateServiceRequest,
  idempotencyKey: string,
): Promise<Service> {
  const body = createServiceRequestSchema.parse(input);
  const key = catalogIdempotencyKeySchema.parse(idempotencyKey);
  const data = await requestJson(tenantPath(tenantId, "/services"), {
    ...baseOptions(),
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });
  return serviceSchema.parse(data);
}

export async function updateCatalogService(
  tenantId: string,
  serviceId: string,
  patch: UpdateServiceRequest,
): Promise<Service> {
  const id = uuidSchema.parse(serviceId);
  const body = updateServiceRequestSchema.parse(patch);
  const data = await requestJson(tenantPath(tenantId, `/services/${id}`), {
    ...baseOptions(),
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return serviceSchema.parse(data);
}

export async function createCatalogResource(
  tenantId: string,
  input: CreateResourceRequest,
  idempotencyKey: string,
): Promise<Resource> {
  const body = createResourceRequestSchema.parse(input);
  const key = catalogIdempotencyKeySchema.parse(idempotencyKey);
  const data = await requestJson(tenantPath(tenantId, "/resources"), {
    ...baseOptions(),
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });
  return resourceSchema.parse(data);
}

export async function updateCatalogResource(
  tenantId: string,
  resourceId: string,
  patch: UpdateResourceRequest,
): Promise<Resource> {
  const id = uuidSchema.parse(resourceId);
  const body = updateResourceRequestSchema.parse(patch);
  const data = await requestJson(tenantPath(tenantId, `/resources/${id}`), {
    ...baseOptions(),
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return resourceSchema.parse(data);
}

export async function linkCatalogServiceResource(
  tenantId: string,
  serviceId: string,
  resourceId: string,
): Promise<void> {
  const sid = uuidSchema.parse(serviceId);
  const rid = uuidSchema.parse(resourceId);
  await requestNoContent(
    tenantPath(tenantId, `/services/${sid}/resources/${rid}`),
    {
      ...baseOptions(),
      method: "PUT",
    },
  );
}

export async function unlinkCatalogServiceResource(
  tenantId: string,
  serviceId: string,
  resourceId: string,
): Promise<void> {
  const sid = uuidSchema.parse(serviceId);
  const rid = uuidSchema.parse(resourceId);
  await requestNoContent(
    tenantPath(tenantId, `/services/${sid}/resources/${rid}`),
    {
      ...baseOptions(),
      method: "DELETE",
    },
  );
}
