import { setTimeout } from "node:timers/promises";
import { problemSchema, tenantContextViewSchema } from "@agendoxa/shared";

const profilePath = /^\/api\/v1\/tenants\/([^/]+)(\/me)?$/;

// Each synthetic tenant represents a different permission scenario.
const tenants = new Map(
  [
    {
      id: "00000000-0000-4000-8000-000000000103",
      name: "Barbería demo",
      slug: "demo-barber",
      branding: "Barbería de barrio",
      canEdit: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000104",
      name: "Club demo",
      slug: "demo-club",
      branding: null,
      canEdit: false,
    },
  ].map(({ canEdit, ...profile }) => [
    profile.id,
    {
      profile: {
        ...profile,
        timezone: "America/Argentina/Buenos_Aires",
        currency: "ARS",
      },
      context: tenantContextViewSchema.parse({
        tenantId: profile.id,
        membershipId: "00000000-0000-4000-8000-000000000201",
        role: {
          id: "00000000-0000-4000-8000-000000000202",
          name: canEdit ? "Admin" : "Staff",
          systemKey: canEdit ? "ADMIN" : "STAFF",
        },
        permissions: canEdit
          ? ["schedule.view", "tenant.manage"]
          : ["schedule.view"],
      }),
    },
  ]),
);

function sendJson(response, data, status = 200, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(data));
}

function sendProblem(response, status, code, title) {
  const problem = problemSchema.parse({
    type: `urn:agendoxa:problem:${code.replaceAll("_", "-")}`,
    title,
    status,
    code,
    requestId: `mock-business-profile-${code}`,
  });
  sendJson(response, problem, status, {
    "Content-Type": "application/problem+json",
    "X-Request-Id": problem.requestId,
  });
}

async function readUpdate(request) {
  const chunks = [];
  let size = 0;
  const maxSize = 16 * 1024;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= maxSize) chunks.push(chunk);
  }
  if (size > maxSize) return null;

  const update = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (update === null || typeof update !== "object" || Array.isArray(update)) {
    return null;
  }
  const keys = Object.keys(update);
  if (
    !keys.length ||
    keys.some((key) => key !== "name" && key !== "branding")
  ) {
    return null;
  }
  const { name, branding } = update;
  if (
    name !== undefined &&
    (typeof name !== "string" || !name.trim() || name.length > 120)
  ) {
    return null;
  }
  if (
    branding !== undefined &&
    branding !== null &&
    (typeof branding !== "string" || branding.length > 2000)
  ) {
    return null;
  }
  return update;
}

export async function handleMockBusinessProfile(request, response) {
  const match = profilePath.exec((request.url ?? "").split("?", 1)[0]);
  if (!match) return false;
  const [, tenantId, contextPath] = match;
  const { method } = request;
  if (method !== "GET" && (method !== "PATCH" || contextPath)) return false;

  const tenant = tenants.get(tenantId);
  if (!tenant) {
    sendProblem(response, 404, "not_found", "Not found");
  } else if (method === "GET") {
    // Give the loading state time to appear during a local browser check.
    if (!contextPath) await setTimeout(600);
    sendJson(response, contextPath ? tenant.context : tenant.profile);
  } else if (!tenant.context.permissions.includes("tenant.manage")) {
    sendProblem(response, 403, "forbidden", "Forbidden");
  } else {
    const update = await readUpdate(request).catch(() => null);
    if (!update) {
      sendProblem(response, 400, "validation", "Invalid profile update");
    } else {
      tenant.profile = { ...tenant.profile, ...update };
      sendJson(response, tenant.profile);
    }
  }
  return true;
}
