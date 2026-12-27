import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import {
  problemSchema,
  resourceListSchema,
  tenantContextViewSchema,
} from "@agendoxa/shared";
import {
  isConnectionLabel,
  isConnectionNumber,
  isConnectionScope,
  reconnectBlocked,
  isWhatsAppRecord,
  whatsappDemoTenants,
} from "../src/lib/api/whatsapp-contract.mjs";

const {
  admin: adminId,
  staff: staffId,
  otherAdmin: otherAdminId,
} = whatsappDemoTenants;
const roomA = "00000000-0000-4000-8000-000000001082";
const roomB = "00000000-0000-4000-8000-000000001083";
const generalId = "00000000-0000-4000-8000-000000001084";
const limitedId = "00000000-0000-4000-8000-000000001085";
const demoMembershipId = "00000000-0000-4000-8000-000000001086";
const demoQr = readFileSync(
  new URL("./fixtures/waha-demo-qr.png", import.meta.url),
).toString("base64");
const resources = resourceListSchema.parse({
  items: [
    {
      id: roomA,
      name: "Cabina Norte",
      kind: "PHYSICAL",
      isActive: true,
      preferenceOrder: null,
    },
    {
      id: roomB,
      name: "Cabina Sur",
      kind: "PHYSICAL",
      isActive: true,
      preferenceOrder: null,
    },
  ],
});
const editor = {
  resources,
  aiEnabled: true,
  connections: new Map([
    [
      generalId,
      {
        id: generalId,
        label: "Recepción",
        number: "+12025550101",
        scope: { kind: "GENERAL" },
        lifecycle: "ACTIVE",
        status: "CONNECTED",
        error: null,
      },
    ],
    [
      limitedId,
      {
        id: limitedId,
        label: "Tratamientos",
        number: "+12025550102",
        scope: { kind: "RESOURCES", resourceIds: [roomA] },
        lifecycle: "ACTIVE",
        status: "FAILED",
        error: "PROVIDER_UNAVAILABLE",
      },
    ],
  ]),
  challenges: new Map(),
};
// Optional demo of delivery A notices on the general connection:
// MOCK_WHATSAPP_RESTRICTION=relink|disconnected|banned|active|ended|capped
const restrictionDemos = {
  relink: {
    status: "DISCONNECTED",
    error: "PROVIDER_RESTRICTED",
    requiresRelink: true,
  },
  // The logout notice was lost: WhatsApp only shows the session as down.
  disconnected: {
    status: "DISCONNECTED",
    error: "PROVIDER_RESTRICTED",
    requiresRelink: false,
  },
  // Temporary ban: no reconnection before the reported end.
  banned: {
    status: "DISCONNECTED",
    error: "PROVIDER_RESTRICTED",
    requiresRelink: false,
    restrictedUntil: null,
    bannedUntil: new Date(Date.now() + 6 * 3_600_000).toISOString(),
  },
  active: { error: "PROVIDER_RESTRICTED", requiresRelink: false },
  ended: {
    restrictionEndedAt: new Date().toISOString(),
    hasPendingReplies: true,
  },
  capped: { newContactsCapped: true },
};
const restrictionDemo = restrictionDemos[process.env.MOCK_WHATSAPP_RESTRICTION];
if (restrictionDemo) {
  editor.connections.set(generalId, {
    ...editor.connections.get(generalId),
    aiEnabled: true,
    ...(restrictionDemo.error && {
      restrictedUntil: new Date(Date.now() + 6 * 3_600_000).toISOString(),
    }),
    ...restrictionDemo,
  });
}

const secondTenant = {
  aiEnabled: false,
  resources: { items: [] },
  connections: new Map(),
  challenges: new Map(),
};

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
  const data = problemSchema.parse({
    type: "urn:agendoxa:problem:" + code.replaceAll("_", "-"),
    status,
    code,
    title,
    reason,
    requestId: "mock-whatsapp-" + randomUUID(),
  });
  return send(response, status, data, {
    "Content-Type": "application/problem+json",
    "X-Request-Id": data.requestId,
  });
}

const invalid = (response) =>
  problem(response, 400, "validation", "Invalid connection configuration");
const missing = (response) =>
  problem(response, 404, "not_found", "Connection not found");
const forbidden = (response) =>
  problem(
    response,
    403,
    "forbidden",
    "Only Admin can manage WhatsApp settings",
    "admin_only",
  );
const conflict = (response, reason) =>
  problem(response, 409, "conflict", "WhatsApp settings conflict", reason);

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 16384) chunks.push(chunk);
  }
  return size <= 16384
    ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
    : null;
}

function validScope(scope, catalog) {
  return (
    isConnectionScope(scope) &&
    (scope.kind === "GENERAL" ||
      scope.resourceIds.every((id) =>
        catalog.items.some((resource) => resource.id === id),
      ))
  );
}

const connectionPath =
  /^\/channel-connections\/([^/]+)(?:\/(pause|resume|retire|qr|demo-link))?$/;

function operate(response, demo, connection, operation) {
  const { id, lifecycle, status } = connection;
  switch (operation) {
    case "qr": {
      if (lifecycle !== "ACTIVE" || status === "CONNECTED")
        return conflict(response, "connection_state_changed");
      if (reconnectBlocked(connection))
        return conflict(response, "connection_temporarily_banned");
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      demo.challenges.set(id, expiresAt);
      // Asking for a QR never clears a restriction; an issued QR proves that the
      // number has to be linked again.
      const restricted = connection.error === "PROVIDER_RESTRICTED";
      demo.connections.set(id, {
        ...connection,
        status: "AWAITING_QR",
        error: restricted ? connection.error : null,
        ...(restricted && { requiresRelink: true }),
      });
      return send(response, 200, { imageBase64: demoQr, expiresAt });
    }
    case "demo-link": {
      if (lifecycle !== "ACTIVE" || status === "CONNECTED")
        return conflict(response, "connection_state_changed");
      const challenge = demo.challenges.get(id);
      if (!challenge || Date.parse(challenge) <= Date.now())
        return conflict(response, "qr_expired");
      demo.challenges.delete(id);
      const linked = {
        ...connection,
        status: "CONNECTED",
        error: null,
        // A new pairing releases a restriction that required relinking.
        ...(connection.requiresRelink && {
          requiresRelink: false,
          restrictedUntil: null,
          restrictionEndedAt: new Date().toISOString(),
        }),
      };
      demo.connections.set(id, linked);
      return send(response, 200, linked);
    }
    case "pause":
    case "resume":
    case "retire": {
      const next =
        operation === "pause"
          ? "PAUSED"
          : operation === "resume"
            ? "ACTIVE"
            : "RETIRED";
      if (lifecycle === next) return send(response, 200, connection);
      if (lifecycle === "RETIRED")
        return conflict(response, "connection_state_changed");
      demo.challenges.delete(id);
      const updated =
        next === "RETIRED"
          ? {
              ...connection,
              lifecycle: next,
              status: "DISCONNECTED",
              error: null,
            }
          : { ...connection, lifecycle: next };
      demo.connections.set(id, updated);
      return send(response, 200, updated);
    }
    default:
      return false;
  }
}

export async function handleMockWhatsAppSettings(request, response) {
  const path = (request.url ?? "").split("?", 1)[0];
  const match = /^\/api\/v1\/tenants\/([^/]+)(\/.*)$/.exec(path);
  if (!match) return false;
  const [, tenantId, endpoint] = match;
  const demo =
    tenantId === adminId
      ? editor
      : tenantId === staffId || tenantId === otherAdminId
        ? secondTenant
        : undefined;
  if (!demo) return false;
  const canManage = tenantId !== staffId;
  const { method } = request;

  if (method === "GET" && endpoint === "/me") {
    return send(
      response,
      200,
      tenantContextViewSchema.parse({
        tenantId,
        membershipId: demoMembershipId,
        role: {
          id: demoMembershipId,
          name: canManage ? "Admin" : "Staff",
          systemKey: canManage ? "ADMIN" : "STAFF",
        },
        permissions: ["schedule.view"],
      }),
    );
  }

  const route = connectionPath.exec(endpoint);
  const connectionId = route?.[1];
  const operation = route?.[2];
  if (
    method === "GET" &&
    ["/channel-connections", "/resources", "/settings/ai"].includes(endpoint)
  ) {
    if (!canManage) return forbidden(response);
    if (endpoint === "/resources") return send(response, 200, demo.resources);
    if (endpoint === "/settings/ai")
      return send(response, 200, { enabled: demo.aiEnabled });
    await setTimeout(400);
    return send(response, 200, { items: [...demo.connections.values()] });
  }

  if (method === "PUT" && endpoint === "/settings/ai") {
    if (!canManage) return forbidden(response);
    const data = await readBody(request).catch(() => null);
    if (
      !isWhatsAppRecord(data) ||
      Object.keys(data).length !== 1 ||
      typeof data.enabled !== "boolean"
    )
      return invalid(response);
    demo.aiEnabled = data.enabled;
    return send(response, 200, { enabled: demo.aiEnabled });
  }

  if (method === "POST" && operation) {
    if (!canManage) return forbidden(response);
    const connection = demo.connections.get(connectionId);
    return connection
      ? operate(response, demo, connection, operation)
      : missing(response);
  }

  const creating = method === "POST" && endpoint === "/channel-connections";
  const editing = method === "PATCH" && connectionId && !operation;
  if (!creating && !editing) return false;
  if (!canManage) return forbidden(response);
  const data = await readBody(request).catch(() => null);
  if (
    !isWhatsAppRecord(data) ||
    Object.keys(data).length !== (creating ? 3 : 2) ||
    !isConnectionLabel(data.label) ||
    !validScope(data.scope, demo.resources)
  )
    return invalid(response);
  const label = data.label.trim();
  if (editing) {
    const current = demo.connections.get(connectionId);
    if (!current) return missing(response);
    if (current.lifecycle === "RETIRED")
      return conflict(response, "connection_state_changed");
    const updated = { ...current, label, scope: data.scope };
    demo.connections.set(connectionId, updated);
    return send(response, 200, updated);
  }

  if (!isConnectionNumber(data.number)) return invalid(response);
  for (const state of [editor, secondTenant]) {
    if (
      [...state.connections.values()].some(
        (item) => item.number === data.number && item.lifecycle !== "RETIRED",
      )
    ) {
      return conflict(response, "number_in_use");
    }
  }

  const created = {
    id: randomUUID(),
    label,
    number: data.number,
    scope: data.scope,
    lifecycle: "ACTIVE",
    status: "AWAITING_QR",
    error: null,
  };
  demo.connections.set(created.id, created);
  return send(response, 201, created);
}
