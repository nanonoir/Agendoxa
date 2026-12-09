import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  catalogIdempotencyKeySchema,
  catalogIncludeInactiveSchema,
  createResourceRequestSchema,
  createServiceRequestSchema,
  problemSchema,
  resourceListSchema,
  resourceSchema,
  serviceListSchema,
  serviceSchema,
  tenantContextViewSchema,
  updateResourceRequestSchema,
  updateServiceRequestSchema,
  uuidSchema,
} from "@agendoxa/shared";

export const catalogDemoTenants = {
  editable: "00000000-0000-4000-8000-000000001040",
  readonly: "00000000-0000-4000-8000-000000001041",
};

const EXTRA_ACTIVE_RESOURCE = resourceSchema.parse({
  id: "4c6e8a0b-2d4f-4a6c-8e0a-2b4c6d8e0f12",
  name: "Sofía",
  kind: "PROFESSIONAL",
  isActive: true,
  preferenceOrder: 1,
});

function loadCatalogFixture() {
  const url = new URL(
    "../../../packages/shared/fixtures/catalog-admin.examples.json",
    import.meta.url,
  );
  const raw = JSON.parse(readFileSync(url, "utf8"));
  const services = serviceListSchema.parse(raw.services).items;
  const resources = resourceListSchema.parse(raw.resources).items;
  const serviceResources = resourceListSchema.parse(raw.serviceResources).items;
  createServiceRequestSchema.parse(raw.createService);
  updateServiceRequestSchema.parse(raw.updateService);
  createResourceRequestSchema.parse(raw.createResource);
  updateResourceRequestSchema.parse(raw.updateResource);
  return { services, resources, serviceResources };
}

const catalogFixture = loadCatalogFixture();

function createDemoTenant(tenantId, canManage) {
  const services = new Map(
    catalogFixture.services.map((item) => [item.id, { ...item }]),
  );
  const resources = new Map(
    [...catalogFixture.resources, EXTRA_ACTIVE_RESOURCE].map((item) => [
      item.id,
      { ...item },
    ]),
  );
  const links = new Map();
  for (const service of services.values()) {
    links.set(service.id, new Set());
  }
  const firstServiceId = catalogFixture.services[0].id;
  for (const linked of catalogFixture.serviceResources) {
    links.get(firstServiceId).add(linked.id);
  }

  return {
    context: tenantContextViewSchema.parse({
      tenantId,
      membershipId: canManage
        ? "00000000-0000-4000-8000-000000001042"
        : "00000000-0000-4000-8000-000000001043",
      role: {
        id: canManage
          ? "00000000-0000-4000-8000-000000001044"
          : "00000000-0000-4000-8000-000000001045",
        name: canManage ? "Admin" : "Staff",
        systemKey: canManage ? "ADMIN" : "STAFF",
      },
      permissions: canManage
        ? ["schedule.view", "catalog.manage"]
        : ["schedule.view"],
    }),
    services,
    resources,
    links,
    idempotency: new Map(),
  };
}

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(body));
  return true;
}

function sendNoContent(response) {
  response.writeHead(204, { "Cache-Control": "no-store" });
  response.end();
  return true;
}

function sendProblem(response, status, code, title, extra = {}) {
  const problem = problemSchema.parse({
    type: `urn:agendoxa:problem:${code.replaceAll("_", "-")}`,
    title,
    status,
    code,
    requestId: `mock-catalog-${randomUUID()}`,
    ...extra,
  });
  return sendJson(response, status, problem, {
    "Content-Type": "application/problem+json",
    "X-Request-Id": problem.requestId,
  });
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 16_384) chunks.push(chunk);
  }
  if (size > 16_384) return { ok: false };
  try {
    return {
      ok: true,
      data: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    };
  } catch {
    return { ok: false };
  }
}

function parseSchema(schema, value, prefix = "") {
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, data: result.data };
  return {
    ok: false,
    errors: result.error.issues.map(({ code, path, message }) => ({
      path:
        path.length > 0 ? ["", ...path.map(String)].join("/") : prefix || "",
      message:
        code === "unrecognized_keys"
          ? "Unknown fields are not allowed"
          : message,
    })),
  };
}

function canonicalFingerprint(route, payload) {
  return JSON.stringify([
    route,
    Object.keys(payload)
      .sort()
      .map((key) => [key, payload[key]]),
  ]);
}

function sortResources(items) {
  return [...items].sort((a, b) => {
    const orderA = a.preferenceOrder ?? Number.MAX_SAFE_INTEGER;
    const orderB = b.preferenceOrder ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    return a.name.localeCompare(b.name, "es");
  });
}

const routes = {
  serviceItem: /^\/services\/([^/]+)$/,
  serviceResources: /^\/services\/([^/]+)\/resources$/,
  serviceResourceLink: /^\/services\/([^/]+)\/resources\/([^/]+)$/,
  resourceItem: /^\/resources\/([^/]+)$/,
};

/**
 * Stateful CON-02 §7.3 mock handler for CFG-02 (services, resources, and
 * service-resource compatibility). Mirrors CAT-01 (#88) contracts strictly.
 */
export function createMockCatalogHandler() {
  const tenants = new Map([
    [
      catalogDemoTenants.editable,
      createDemoTenant(catalogDemoTenants.editable, true),
    ],
    [
      catalogDemoTenants.readonly,
      createDemoTenant(catalogDemoTenants.readonly, false),
    ],
  ]);

  function requireManage(tenant, response) {
    if (!tenant.context.permissions.includes("catalog.manage")) {
      sendProblem(
        response,
        403,
        "forbidden",
        "Missing permission to manage catalog",
        { reason: "missing_permission" },
      );
      return false;
    }
    return true;
  }

  return async function handleMockCatalog(request, response) {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const match = /^\/api\/v1\/tenants\/([^/]+)(\/.*)$/.exec(url.pathname);
    if (!match) return false;

    const [, tenantId, endpoint] = match;
    const tenant = tenants.get(tenantId);
    if (!tenant) return false;

    const { method } = request;

    if (method === "GET" && endpoint === "/me") {
      return sendJson(response, 200, tenant.context);
    }

    // Services collection
    if (endpoint === "/services") {
      if (method === "GET") {
        const rawInclude = url.searchParams.get("includeInactive") ?? undefined;
        const include = parseSchema(
          catalogIncludeInactiveSchema,
          rawInclude,
          "/includeInactive",
        );
        if (!include.ok) {
          return sendProblem(response, 400, "validation", "Invalid query", {
            errors: include.errors,
          });
        }
        const items = [...tenant.services.values()].filter(
          (item) => include.data || item.isActive,
        );
        return sendJson(response, 200, serviceListSchema.parse({ items }));
      }

      if (method === "POST") {
        if (!requireManage(tenant, response)) return true;
        const keyCheck = parseSchema(
          catalogIdempotencyKeySchema,
          request.headers["idempotency-key"],
          "/Idempotency-Key",
        );
        if (!keyCheck.ok) {
          return sendProblem(
            response,
            400,
            "validation",
            "Missing or invalid Idempotency-Key",
            { errors: keyCheck.errors },
          );
        }
        const raw = await readJsonBody(request);
        if (!raw.ok) {
          return sendProblem(
            response,
            400,
            "validation",
            "Invalid JSON payload",
          );
        }
        const parsed = parseSchema(createServiceRequestSchema, raw.data);
        if (!parsed.ok) {
          return sendProblem(response, 400, "validation", "Invalid service", {
            errors: parsed.errors,
          });
        }

        const fingerprint = canonicalFingerprint("POST /services", parsed.data);
        const stored = tenant.idempotency.get(keyCheck.data);
        if (stored) {
          if (stored.fingerprint !== fingerprint) {
            return sendProblem(
              response,
              409,
              "conflict",
              "Idempotency key reused with a different request",
              { reason: "idempotency_key_reused" },
            );
          }
          return sendJson(response, stored.status, stored.body);
        }

        const created = serviceSchema.parse({
          id: randomUUID(),
          name: parsed.data.name,
          description: parsed.data.description ?? null,
          durationMinutes: parsed.data.durationMinutes,
          price: parsed.data.price,
          isActive: true,
        });
        tenant.services.set(created.id, created);
        tenant.links.set(created.id, new Set());
        tenant.idempotency.set(keyCheck.data, {
          fingerprint,
          status: 201,
          body: created,
        });
        return sendJson(response, 201, created);
      }
      return false;
    }

    // Service item
    const serviceMatch = routes.serviceItem.exec(endpoint);
    if (serviceMatch) {
      const serviceId = serviceMatch[1];
      if (!uuidSchema.safeParse(serviceId).success) {
        return sendProblem(response, 400, "validation", "Invalid serviceId", {
          errors: [{ path: "/serviceId", message: "Invalid UUID" }],
        });
      }
      if (method === "DELETE") {
        // No destructive delete on services (CON-02 §7.3, BR-CAT-05).
        return sendProblem(
          response,
          405,
          "validation",
          "Services cannot be deleted; deactivate with PATCH isActive: false",
        );
      }
      const existing = tenant.services.get(serviceId);
      if (method === "GET") {
        if (!existing) {
          return sendProblem(response, 404, "not_found", "Service not found");
        }
        return sendJson(response, 200, serviceSchema.parse(existing));
      }
      if (method === "PATCH") {
        if (!requireManage(tenant, response)) return true;
        if (!existing) {
          return sendProblem(response, 404, "not_found", "Service not found");
        }
        const raw = await readJsonBody(request);
        if (!raw.ok) {
          return sendProblem(
            response,
            400,
            "validation",
            "Invalid JSON payload",
          );
        }
        const parsed = parseSchema(updateServiceRequestSchema, raw.data);
        if (!parsed.ok) {
          return sendProblem(
            response,
            400,
            "validation",
            "Invalid service update",
            { errors: parsed.errors },
          );
        }
        const updated = serviceSchema.parse({
          ...existing,
          ...parsed.data,
        });
        tenant.services.set(serviceId, updated);
        return sendJson(response, 200, updated);
      }
      return false;
    }

    // Service compatible resources list
    const serviceResourcesMatch = routes.serviceResources.exec(endpoint);
    if (serviceResourcesMatch && method === "GET") {
      const serviceId = serviceResourcesMatch[1];
      if (!uuidSchema.safeParse(serviceId).success) {
        return sendProblem(response, 400, "validation", "Invalid serviceId", {
          errors: [{ path: "/serviceId", message: "Invalid UUID" }],
        });
      }
      if (!tenant.services.has(serviceId)) {
        return sendProblem(response, 404, "not_found", "Service not found");
      }
      const linkedIds = tenant.links.get(serviceId) ?? new Set();
      const items = sortResources(
        [...linkedIds]
          .map((id) => tenant.resources.get(id))
          .filter((item) => item !== undefined),
      );
      return sendJson(response, 200, resourceListSchema.parse({ items }));
    }

    // Link / unlink compatibility
    const linkMatch = routes.serviceResourceLink.exec(endpoint);
    if (linkMatch && (method === "PUT" || method === "DELETE")) {
      if (!requireManage(tenant, response)) return true;
      const [, serviceId, resourceId] = linkMatch;
      if (
        !uuidSchema.safeParse(serviceId).success ||
        !uuidSchema.safeParse(resourceId).success
      ) {
        return sendProblem(
          response,
          400,
          "validation",
          "Invalid service or resource identifier",
        );
      }
      const service = tenant.services.get(serviceId);
      const resource = tenant.resources.get(resourceId);
      if (!service || !resource) {
        return sendProblem(
          response,
          404,
          "not_found",
          "Service or resource not found",
        );
      }
      if (method === "PUT") {
        if (!service.isActive) {
          return sendProblem(
            response,
            422,
            "rule_violation",
            "Cannot link resources to an inactive service",
            { reason: "inactive_service" },
          );
        }
        if (!resource.isActive) {
          return sendProblem(
            response,
            422,
            "rule_violation",
            "Cannot link an inactive resource",
            { reason: "inactive_resource" },
          );
        }
        const linked = tenant.links.get(serviceId) ?? new Set();
        linked.add(resourceId);
        tenant.links.set(serviceId, linked);
        return sendNoContent(response);
      }
      const linked = tenant.links.get(serviceId);
      if (linked) linked.delete(resourceId);
      return sendNoContent(response);
    }

    // Resources collection
    if (endpoint === "/resources") {
      if (method === "GET") {
        const rawInclude = url.searchParams.get("includeInactive") ?? undefined;
        const include = parseSchema(
          catalogIncludeInactiveSchema,
          rawInclude,
          "/includeInactive",
        );
        if (!include.ok) {
          return sendProblem(response, 400, "validation", "Invalid query", {
            errors: include.errors,
          });
        }
        const items = sortResources(
          [...tenant.resources.values()].filter(
            (item) => include.data || item.isActive,
          ),
        );
        return sendJson(response, 200, resourceListSchema.parse({ items }));
      }

      if (method === "POST") {
        if (!requireManage(tenant, response)) return true;
        const keyCheck = parseSchema(
          catalogIdempotencyKeySchema,
          request.headers["idempotency-key"],
          "/Idempotency-Key",
        );
        if (!keyCheck.ok) {
          return sendProblem(
            response,
            400,
            "validation",
            "Missing or invalid Idempotency-Key",
            { errors: keyCheck.errors },
          );
        }
        const raw = await readJsonBody(request);
        if (!raw.ok) {
          return sendProblem(
            response,
            400,
            "validation",
            "Invalid JSON payload",
          );
        }
        const parsed = parseSchema(createResourceRequestSchema, raw.data);
        if (!parsed.ok) {
          return sendProblem(response, 400, "validation", "Invalid resource", {
            errors: parsed.errors,
          });
        }

        const fingerprint = canonicalFingerprint(
          "POST /resources",
          parsed.data,
        );
        const stored = tenant.idempotency.get(keyCheck.data);
        if (stored) {
          if (stored.fingerprint !== fingerprint) {
            return sendProblem(
              response,
              409,
              "conflict",
              "Idempotency key reused with a different request",
              { reason: "idempotency_key_reused" },
            );
          }
          return sendJson(response, stored.status, stored.body);
        }

        const created = resourceSchema.parse({
          id: randomUUID(),
          name: parsed.data.name,
          kind: parsed.data.kind,
          isActive: true,
          preferenceOrder: parsed.data.preferenceOrder ?? null,
        });
        tenant.resources.set(created.id, created);
        tenant.idempotency.set(keyCheck.data, {
          fingerprint,
          status: 201,
          body: created,
        });
        return sendJson(response, 201, created);
      }
      return false;
    }

    // Resource item
    const resourceMatch = routes.resourceItem.exec(endpoint);
    if (resourceMatch) {
      const resourceId = resourceMatch[1];
      if (!uuidSchema.safeParse(resourceId).success) {
        return sendProblem(response, 400, "validation", "Invalid resourceId", {
          errors: [{ path: "/resourceId", message: "Invalid UUID" }],
        });
      }
      if (method === "DELETE") {
        // No destructive delete on resources (CON-02 §7.3, BR-CAT-05).
        return sendProblem(
          response,
          405,
          "validation",
          "Resources cannot be deleted; deactivate with PATCH isActive: false",
        );
      }
      const existing = tenant.resources.get(resourceId);
      if (method === "GET") {
        if (!existing) {
          return sendProblem(response, 404, "not_found", "Resource not found");
        }
        return sendJson(response, 200, resourceSchema.parse(existing));
      }
      if (method === "PATCH") {
        if (!requireManage(tenant, response)) return true;
        if (!existing) {
          return sendProblem(response, 404, "not_found", "Resource not found");
        }
        const raw = await readJsonBody(request);
        if (!raw.ok) {
          return sendProblem(
            response,
            400,
            "validation",
            "Invalid JSON payload",
          );
        }
        const parsed = parseSchema(updateResourceRequestSchema, raw.data);
        if (!parsed.ok) {
          return sendProblem(
            response,
            400,
            "validation",
            "Invalid resource update",
            { errors: parsed.errors },
          );
        }
        const updated = resourceSchema.parse({
          ...existing,
          ...parsed.data,
        });
        tenant.resources.set(resourceId, updated);
        return sendJson(response, 200, updated);
      }
      return false;
    }

    return false;
  };
}

export const handleMockCatalog = createMockCatalogHandler();
