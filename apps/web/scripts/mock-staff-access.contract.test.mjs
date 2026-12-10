import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  createStaffRoleRequestSchema,
  problemSchema,
  replaceStaffRolePermissionsRequestSchema,
  STAFF_ACCESS_CONFLICT_REASONS,
  STAFF_ACCESS_FORBIDDEN_REASONS,
  staffMembershipListSchema,
  staffMembershipSchema,
  staffPermissionListSchema,
  staffRoleListSchema,
  staffRoleSchema,
  tenantContextViewSchema,
  updateStaffMembershipRequestSchema,
  updateStaffRoleRequestSchema,
} from "@agendoxa/shared";
import { handleMockStaffAccess } from "./mock-staff-access.mjs";

// Compatibility evidence: the CFG-05 mock and the IAM-04 shared contracts
// must describe the same wire shapes and the same stable `reason` values.
test("the CFG-05 staff mock answers with the shared IAM-04 contracts", async (t) => {
  const server = createServer(handleMockStaffAccess);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const id = (suffix) => "00000000-0000-4000-8000-00000000" + suffix;
  const base = "http://127.0.0.1:" + server.address().port + "/api/v1/tenants/";
  const tenant = base + id(1070);
  const staffTenant = base + id(1071);
  const send = (url, method, data) =>
    fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  const reasonOf = async (response, status) => {
    assert.equal(response.status, status);
    return problemSchema.parse(await response.json()).reason;
  };

  assert.equal(
    tenantContextViewSchema.parse(await (await fetch(tenant + "/me")).json())
      .role.systemKey,
    "ADMIN",
  );
  staffPermissionListSchema.parse(
    await (await fetch(tenant + "/permissions")).json(),
  );
  const roles = staffRoleListSchema.parse(
    await (await fetch(tenant + "/roles")).json(),
  );
  staffMembershipListSchema.parse(
    await (await fetch(tenant + "/memberships")).json(),
  );

  assert.equal(
    await reasonOf(await fetch(staffTenant + "/roles"), 403),
    STAFF_ACCESS_FORBIDDEN_REASONS.adminOnly,
  );

  const admin = roles.items.find(({ systemKey }) => systemKey === "ADMIN");
  const custom = roles.items.find(({ systemKey }) => systemKey === null);
  const createBody = createStaffRoleRequestSchema.parse({ name: " Nuevo " });
  assert.equal(createBody.name, "Nuevo");
  const created = await send(tenant + "/roles", "POST", createBody);
  assert.equal(created.status, 201);
  staffRoleSchema.parse(await created.json());
  assert.equal(
    await reasonOf(await send(tenant + "/roles", "POST", createBody), 409),
    STAFF_ACCESS_CONFLICT_REASONS.roleNameTaken,
  );

  const rename = updateStaffRoleRequestSchema.parse({ name: "Otro" });
  assert.equal(
    staffRoleSchema.parse(
      await (
        await send(tenant + "/roles/" + custom.id, "PATCH", rename)
      ).json(),
    ).name,
    "Otro",
  );
  assert.equal(
    await reasonOf(
      await send(tenant + "/roles/" + admin.id, "PATCH", rename),
      409,
    ),
    STAFF_ACCESS_CONFLICT_REASONS.protectedRole,
  );
  const replace = replaceStaffRolePermissionsRequestSchema.parse({
    permissions: ["schedule.view"],
  });
  staffRoleSchema.parse(
    await (
      await send(
        tenant + "/roles/" + custom.id + "/permissions",
        "PUT",
        replace,
      )
    ).json(),
  );

  const memberships = staffMembershipListSchema.parse(
    await (await fetch(tenant + "/memberships")).json(),
  ).items;
  const [firstAdmin, secondAdmin, member] = memberships;
  staffMembershipSchema.parse(
    await (
      await send(
        tenant + "/memberships/" + member.id,
        "PATCH",
        updateStaffMembershipRequestSchema.parse({ roleId: custom.id }),
      )
    ).json(),
  );
  const deactivate = updateStaffMembershipRequestSchema.parse({
    status: "DEACTIVATED",
  });
  const deactivated = await send(
    tenant + "/memberships/" + member.id,
    "PATCH",
    deactivate,
  );
  assert.equal(
    staffMembershipSchema.parse(await deactivated.json()).status,
    "DEACTIVATED",
  );
  assert.equal(
    await reasonOf(
      await send(
        tenant + "/memberships/" + member.id,
        "PATCH",
        updateStaffMembershipRequestSchema.parse({ roleId: custom.id }),
      ),
      409,
    ),
    STAFF_ACCESS_CONFLICT_REASONS.membershipInactive,
  );
  assert.equal(
    (await send(tenant + "/memberships/" + secondAdmin.id, "PATCH", deactivate))
      .status,
    200,
  );
  assert.equal(
    await reasonOf(
      await send(tenant + "/memberships/" + firstAdmin.id, "PATCH", deactivate),
      409,
    ),
    STAFF_ACCESS_CONFLICT_REASONS.lastActiveAdmin,
  );

  // Both sides reject the same non-exclusive membership body.
  const both = { roleId: custom.id, status: "DEACTIVATED" };
  assert.equal(
    updateStaffMembershipRequestSchema.safeParse(both).success,
    false,
  );
  assert.equal(
    (await send(tenant + "/memberships/" + firstAdmin.id, "PATCH", both))
      .status,
    400,
  );
  assert.equal(
    replaceStaffRolePermissionsRequestSchema.safeParse({
      permissions: ["a", "a"],
    }).success,
    false,
  );
});
