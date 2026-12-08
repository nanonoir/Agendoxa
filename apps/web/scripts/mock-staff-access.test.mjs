import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { handleMockStaffAccess } from "./mock-staff-access.mjs";

test("staff administration protects system roles, the last Admin and tenant boundaries", async (t) => {
  const server = createServer(handleMockStaffAccess);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const id = (suffix) => "00000000-0000-4000-8000-00000000" + suffix;
  const base = "http://127.0.0.1:" + server.address().port + "/api/v1/tenants/";
  const tenant = base + id(1070);
  const staffTenant = base + id(1071);
  const adminId = id(1072);
  const staffId = id(1073);
  const mainAdmin = id(1075);
  const secondAdmin = id(1076);
  const memberId = id(1077);
  const write = (path, method, data) =>
    fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

  for (const path of ["/permissions", "/roles", "/memberships"]) {
    assert.equal((await fetch(staffTenant + path)).status, 403);
  }
  const forbidden = await write(staffTenant + "/roles", "POST", {
    name: "Rol adicional",
  });
  assert.equal(forbidden.status, 403);
  assert.equal((await forbidden.json()).reason, "admin_only");

  const initial = (await (await fetch(tenant + "/roles")).json()).items.find(
    ({ id }) => id === adminId,
  );
  for (const [path, method, data] of [
    ["/roles/" + adminId, "PATCH", { name: "Otro nombre" }],
    ["/roles/" + adminId + "/permissions", "PUT", { permissions: [] }],
  ]) {
    const response = await write(tenant + path, method, data);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).reason, "protected_role");
  }
  const admin = (await (await fetch(tenant + "/roles")).json()).items.find(
    ({ id }) => id === adminId,
  );
  assert.deepEqual(admin, initial);
  const invalidPermissions = await write(
    tenant + "/roles/" + staffId + "/permissions",
    "PUT",
    { permissions: ["invalid_permission"] },
  );
  assert.equal(invalidPermissions.status, 400);

  assert.equal(
    (
      await write(tenant + "/memberships/" + id(1083), "PATCH", {
        status: "DEACTIVATED",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await write(tenant + "/memberships/" + memberId, "PATCH", {
        roleId: id(1080),
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await write(tenant + "/memberships/" + secondAdmin, "PATCH", {
        status: "DEACTIVATED",
      })
    ).status,
    200,
  );
  for (const change of [{ roleId: staffId }, { status: "DEACTIVATED" }]) {
    const response = await write(
      tenant + "/memberships/" + mainAdmin,
      "PATCH",
      change,
    );
    assert.equal(response.status, 409);
    assert.equal((await response.json()).reason, "last_active_admin");
  }
  const { items } = await (await fetch(tenant + "/memberships")).json();
  assert.equal(items.find(({ id }) => id === mainAdmin).status, "ACTIVE");
  const deactivated = items.find(({ id }) => id === secondAdmin);
  assert.equal(deactivated.status, "DEACTIVATED");
  assert.equal(deactivated.roleId, adminId);
});
