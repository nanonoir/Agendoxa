import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import {
  problemSchema,
  tenantContextViewSchema,
  uuidSchema,
} from "@agendoxa/shared";
import {
  isPermissionList,
  isRoleName,
  isStaffRecord,
} from "../src/lib/api/staff-access-contract.mjs";

const adminTenant = "00000000-0000-4000-8000-000000001070";
const staffTenant = "00000000-0000-4000-8000-000000001071";
const demoId = (suffix) => "00000000-0000-4000-8000-00000000" + suffix;
const permissionCatalog = [
  { key: "schedule.view", label: "Ver agenda" },
  { key: "bookings.create", label: "Crear reservas" },
  { key: "bookings.reschedule", label: "Reprogramar reservas" },
  { key: "catalog.manage", label: "Gestionar catálogo" },
  { key: "availability.manage", label: "Gestionar disponibilidad" },
  { key: "customers.manage", label: "Gestionar clientes" },
];

function createDemo(offset, canManage) {
  const adminId = demoId(offset);
  const staffId = demoId(offset + 1);
  const receptionistId = demoId(offset + 2);
  const firstId = demoId(offset + 3);
  const secondId = demoId(offset + 4);
  const receptionistMemberId = demoId(offset + 5);
  const roles = [
    {
      id: adminId,
      name: "Admin",
      systemKey: "ADMIN",
      isProtected: true,
      permissions: permissionCatalog.map(({ key }) => key),
    },
    {
      id: staffId,
      name: "Staff",
      systemKey: "STAFF",
      isProtected: false,
      permissions: ["schedule.view"],
    },
    {
      id: receptionistId,
      name: "Recepción",
      systemKey: null,
      isProtected: false,
      permissions: ["schedule.view", "bookings.create"],
    },
  ];
  const memberships = [
    {
      id: firstId,
      displayName: canManage ? "Ana Demo" : "Carla Demo",
      roleId: adminId,
      status: "ACTIVE",
    },
    {
      id: secondId,
      displayName: canManage ? "Leo Demo" : "Mauro Demo",
      roleId: canManage ? adminId : staffId,
      status: "ACTIVE",
    },
    {
      id: receptionistMemberId,
      displayName: canManage ? "Sofía Demo" : "Luz Demo",
      roleId: receptionistId,
      status: "ACTIVE",
    },
  ];
  return {
    actorId: canManage ? firstId : secondId,
    roles: new Map(roles.map((role) => [role.id, role])),
    memberships: new Map(
      memberships.map((membership) => [membership.id, membership]),
    ),
  };
}

const demos = new Map([
  [adminTenant, createDemo(1072, true)],
  [staffTenant, createDemo(1080, false)],
]);
const routes = {
  role: /^\/roles\/([^/]+)$/,
  permissions: /^\/roles\/([^/]+)\/permissions$/,
  membership: /^\/memberships\/([^/]+)$/,
};

function actorRole(demo) {
  const actor = demo.memberships.get(demo.actorId);
  return actor?.status === "ACTIVE" ? demo.roles.get(actor.roleId) : undefined;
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
  const data = problemSchema.parse({
    type: "urn:agendoxa:problem:" + code.replaceAll("_", "-"),
    status,
    code,
    title,
    reason,
    requestId: "mock-staff-" + randomUUID(),
  });
  return send(response, status, data, {
    "Content-Type": "application/problem+json",
    "X-Request-Id": data.requestId,
  });
}

const invalid = (response) =>
  problem(response, 400, "validation", "Invalid staff request");
const missing = (response) =>
  problem(response, 404, "not_found", "Role or membership not found");
const forbidden = (response) =>
  problem(
    response,
    403,
    "forbidden",
    "Only Admin can manage staff access",
    "admin_only",
  );
const conflict = (response, reason) =>
  problem(response, 409, "conflict", "Staff access conflict", reason);

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 16_384) chunks.push(chunk);
  }
  if (size > 16_384) return null;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function saveRole(response, demo, body, roleId) {
  const current = roleId ? demo.roles.get(roleId) : undefined;
  if (roleId && !current) return missing(response);
  if (current?.isProtected) return conflict(response, "protected_role");
  if (!isRoleName(body.name)) return invalid(response);
  const name = body.name.trim();
  if (
    [...demo.roles.values()].some(
      (item) =>
        item.id !== roleId &&
        item.name.toLocaleLowerCase("es") === name.toLocaleLowerCase("es"),
    )
  ) {
    return conflict(response, "role_name_taken");
  }

  const role = current
    ? { ...current, name }
    : {
        id: randomUUID(),
        name,
        systemKey: null,
        isProtected: false,
        permissions: [],
      };
  demo.roles.set(role.id, role);
  return send(response, roleId ? 200 : 201, role);
}

function savePermissions(response, demo, body, roleId) {
  const current = demo.roles.get(roleId);
  if (!current) return missing(response);
  if (current.isProtected) return conflict(response, "protected_role");
  if (
    !isPermissionList(body.permissions) ||
    !body.permissions.every((key) =>
      permissionCatalog.some((item) => item.key === key),
    )
  ) {
    return invalid(response);
  }
  const role = { ...current, permissions: body.permissions };
  demo.roles.set(role.id, role);
  return send(response, 200, role);
}

function changeMembership(response, demo, body, id) {
  const membership = demo.memberships.get(id);
  if (!membership) return missing(response);

  const deactivate = body.status === "DEACTIVATED";
  if (!deactivate && !uuidSchema.safeParse(body.roleId).success)
    return invalid(response);
  const roleId = deactivate ? membership.roleId : body.roleId;
  const role = demo.roles.get(roleId);
  if (!role) return missing(response);
  if (membership.status === "DEACTIVATED") {
    return deactivate
      ? send(response, 200, membership)
      : conflict(response, "membership_inactive");
  }

  const removingAdmin =
    demo.roles.get(membership.roleId).systemKey === "ADMIN" &&
    (deactivate || role.systemKey !== "ADMIN");
  if (
    removingAdmin &&
    ![...demo.memberships.values()].some(
      (item) =>
        item.id !== id &&
        item.status === "ACTIVE" &&
        demo.roles.get(item.roleId).systemKey === "ADMIN",
    )
  )
    return conflict(response, "last_active_admin");

  const updated = {
    ...membership,
    roleId,
    status: deactivate ? "DEACTIVATED" : "ACTIVE",
  };
  demo.memberships.set(id, updated);
  return send(response, 200, updated);
}

export async function handleMockStaffAccess(request, response) {
  const path = (request.url ?? "").split("?", 1)[0];
  const match = /^\/api\/v1\/tenants\/([^/]+)(\/.*)$/.exec(path);
  if (!match) return false;
  const [, tenantId, endpoint] = match;
  const demo = demos.get(tenantId);
  if (!demo) return false;

  const { method } = request;
  if (method === "GET" && endpoint === "/me") {
    const role = actorRole(demo);
    if (!role) return forbidden(response);
    return send(
      response,
      200,
      tenantContextViewSchema.parse({
        tenantId,
        membershipId: demo.actorId,
        role: { id: role.id, name: role.name, systemKey: role.systemKey },
        permissions: role.permissions,
      }),
    );
  }

  if (
    method === "GET" &&
    ["/permissions", "/roles", "/memberships"].includes(endpoint)
  ) {
    if (endpoint === "/roles") await setTimeout(350);
    if (actorRole(demo)?.systemKey !== "ADMIN") return forbidden(response);
    const items =
      endpoint === "/permissions"
        ? permissionCatalog
        : [...(endpoint === "/roles" ? demo.roles : demo.memberships).values()];
    return send(response, 200, { items });
  }

  const create = method === "POST" && endpoint === "/roles";
  const roleId = method === "PATCH" && routes.role.exec(endpoint)?.[1];
  const permissionRoleId =
    method === "PUT" && routes.permissions.exec(endpoint)?.[1];
  const memberId = method === "PATCH" && routes.membership.exec(endpoint)?.[1];
  if (!create && !roleId && !permissionRoleId && !memberId) return false;
  if (actorRole(demo)?.systemKey !== "ADMIN") return forbidden(response);
  const body = await readBody(request).catch(() => null);
  if (actorRole(demo)?.systemKey !== "ADMIN") return forbidden(response);
  if (!isStaffRecord(body) || Object.keys(body).length !== 1)
    return invalid(response);

  if (memberId) return changeMembership(response, demo, body, memberId);
  if (permissionRoleId)
    return savePermissions(response, demo, body, permissionRoleId);
  return saveRole(response, demo, body, roleId || undefined);
}
