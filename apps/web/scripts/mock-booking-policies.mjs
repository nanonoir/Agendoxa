import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import {
  bookingPolicyListSchema,
  effectiveBookingPolicySchema,
  overridePolicyFieldsSchema,
  problemSchema,
  resourceAssignmentSchema,
  tenantPolicyFieldsSchema,
  resourceListSchema,
  serviceListSchema,
  tenantContextViewSchema,
} from "@agendoxa/shared";
import {
  emptyPolicyFields,
  policyKeys,
} from "../src/lib/api/policy-contract.mjs";

const editor = "00000000-0000-4000-8000-000000001060";
const reader = "00000000-0000-4000-8000-000000001061";
const haircut = "00000000-0000-4000-8000-000000001062";
const beard = "00000000-0000-4000-8000-000000001063";
const north = "00000000-0000-4000-8000-000000001064";
const south = "00000000-0000-4000-8000-000000001065";
const membership = "00000000-0000-4000-8000-000000001066";
const services = serviceListSchema.parse({
  items: [
    {
      id: haircut,
      name: "Corte clásico",
      durationMinutes: 30,
      price: "7000.00",
      description: null,
      isActive: true,
    },
    {
      id: beard,
      name: "Perfilado de barba",
      durationMinutes: 20,
      price: "4000.00",
      description: null,
      isActive: true,
    },
  ],
}).items;
const resources = resourceListSchema.parse({
  items: [
    {
      id: north,
      name: "Sillón Norte",
      kind: "PHYSICAL",
      isActive: true,
      preferenceOrder: 1,
    },
    {
      id: south,
      name: "Sillón Sur",
      kind: "PHYSICAL",
      isActive: true,
      preferenceOrder: 2,
    },
  ],
}).items;
const compatibility = new Map([
  [haircut, resources],
  [beard, resources.filter(({ id }) => id === south)],
]);

function policy(scope, id, fields, policyId = randomUUID()) {
  return {
    id: policyId,
    scope,
    serviceId: scope === "SERVICE" ? id : null,
    resourceId: scope === "RESOURCE" ? id : null,
    fields,
  };
}

const fixtures = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/booking-policies.examples.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const seedPolicies = bookingPolicyListSchema.parse(fixtures.policyList).items;
const defaultAssignment = resourceAssignmentSchema.parse(
  fixtures.assignmentPreference,
).mode;
const baseFields = seedPolicies.find(({ scope }) => scope === "TENANT").fields;

function createDemo() {
  return {
    assignment: defaultAssignment,
    tenant: policy("TENANT", null, baseFields),
    services: new Map(
      seedPolicies
        .filter(({ scope }) => scope === "SERVICE")
        .map(({ serviceId, fields }) => [
          serviceId,
          policy("SERVICE", serviceId, fields),
        ]),
    ),
    resources: new Map(
      seedPolicies
        .filter(({ scope }) => scope === "RESOURCE")
        .map(({ resourceId, fields }) => [
          resourceId,
          policy("RESOURCE", resourceId, fields),
        ]),
    ),
  };
}

const demos = new Map([
  [editor, createDemo()],
  [reader, createDemo()],
]);
const defaults = {
  ...emptyPolicyFields(true),
  noticeMinutes: 600,
  bookingLeadMinutes: 0,
  deposit: { mode: "DISABLED", value: null },
};

function effectivePolicy(demo, serviceId, resourceId) {
  const priority = [
    demo.resources.get(resourceId),
    demo.services.get(serviceId),
    demo.tenant,
  ];
  const values = {};
  const sources = {};
  for (const key of policyKeys) {
    const source = priority.find((rule) => rule?.fields[key] != null);
    values[key] = source ? source.fields[key] : defaults[key];
    sources[key] = source?.scope ?? "DEFAULT";
  }
  return effectiveBookingPolicySchema.parse({
    serviceId,
    resourceId,
    ...values,
    sources,
  });
}

function send(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(body));
  return true;
}

function problem(response, status, code, title, reason) {
  const body = problemSchema.parse({
    type: "urn:agendoxa:problem:" + code.replaceAll("_", "-"),
    status,
    code,
    title,
    reason,
    requestId: "mock-booking-policy-" + randomUUID(),
  });
  return send(response, status, body, {
    "Content-Type": "application/problem+json",
    "X-Request-Id": body.requestId,
  });
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 16384) chunks.push(chunk);
  }
  if (size > 16384) return null;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function handleMockBookingPolicies(request, response) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const match = /^\/api\/v1\/tenants\/([^/]+)(\/.*)$/.exec(url.pathname);
  if (!match) return false;

  const [, tenantId, endpoint] = match;
  const demo = demos.get(tenantId);
  if (!demo) return false;
  const { method } = request;
  const canEdit = tenantId === editor;
  const invalid = () =>
    problem(response, 400, "validation", "Invalid booking policy");
  const missing = () =>
    problem(response, 404, "not_found", "Policy or catalog item not found");
  const forbidden = () =>
    problem(
      response,
      403,
      "forbidden",
      "Policies management permission required",
    );

  if (method === "GET") {
    if (endpoint === "/me") {
      return send(
        response,
        200,
        tenantContextViewSchema.parse({
          tenantId,
          membershipId: membership,
          role: {
            id: membership,
            name: canEdit ? "Admin" : "Staff",
            systemKey: canEdit ? "ADMIN" : "STAFF",
          },
          permissions: canEdit
            ? ["schedule.view", "policies.manage"]
            : ["schedule.view"],
        }),
      );
    }
    if (endpoint === "/services")
      return send(response, 200, { items: services });
    const service = /^\/services\/([^/]+)\/resources$/.exec(endpoint)?.[1];
    if (service) {
      const items = compatibility.get(service);
      return items ? send(response, 200, { items }) : missing();
    }
    if (endpoint === "/booking-policies") {
      await setTimeout(450);
      return send(response, 200, {
        items: [
          demo.tenant,
          ...demo.services.values(),
          ...demo.resources.values(),
        ],
      });
    }
    if (endpoint === "/booking-policies/effective") {
      const serviceId = url.searchParams.get("serviceId");
      const resourceId = url.searchParams.get("resourceId");
      if (!serviceId || !resourceId) return invalid();
      if (!compatibility.get(serviceId)?.some(({ id }) => id === resourceId))
        return missing();
      return send(response, 200, effectivePolicy(demo, serviceId, resourceId));
    }
    if (endpoint === "/settings/resource-assignment")
      return send(response, 200, { mode: demo.assignment });
  }

  if (method === "PUT" && endpoint === "/settings/resource-assignment") {
    if (!canEdit) return forbidden();
    const body = await readBody(request).catch(() => null);
    const assignment = resourceAssignmentSchema.safeParse(body);
    if (!assignment.success) return invalid();
    demo.assignment = assignment.data.mode;
    return send(response, 200, { mode: demo.assignment });
  }

  const override = /^\/booking-policies\/(services|resources)\/([^/]+)$/.exec(
    endpoint,
  );
  const tenant = endpoint === "/booking-policies/tenant";
  if ((method !== "PUT" && method !== "DELETE") || (!tenant && !override))
    return false;
  if (!canEdit) return forbidden();

  // This demo edits only the non-payment fields. A whole-policy delete could remove a deposit.
  if (method === "DELETE") {
    return problem(
      response,
      409,
      "conflict",
      "Whole policy removal is unavailable in this demo",
      "state_changed",
    );
  }

  const id = override?.[2];
  const scope = tenant
    ? "TENANT"
    : override?.[1] === "services"
      ? "SERVICE"
      : "RESOURCE";
  const stored = scope === "SERVICE" ? demo.services : demo.resources;
  const catalog = scope === "SERVICE" ? services : resources;
  if (!tenant && !catalog.some((item) => item.id === id)) return missing();

  const body = await readBody(request).catch(() => null);
  const schema = tenant ? tenantPolicyFieldsSchema : overridePolicyFieldsSchema;
  const replacement = schema.safeParse(body);
  if (!replacement.success) return invalid();
  const fields = replacement.data;
  const current = tenant ? demo.tenant : stored.get(id);
  const { deposit, depositRefundPolicy } =
    current?.fields ?? emptyPolicyFields(tenant);
  if (
    fields.deposit?.mode !== deposit?.mode ||
    fields.deposit?.value !== deposit?.value ||
    fields.depositRefundPolicy !== depositRefundPolicy
  ) {
    return problem(
      response,
      409,
      "conflict",
      "Deposit policy must be preserved",
      "state_changed",
    );
  }
  const saved = policy(scope, id, fields, current?.id);
  if (tenant) demo.tenant = saved;
  else stored.set(id, saved);
  return send(response, 200, saved);
}
