import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { handleMockBookingPolicies } from "./mock-booking-policies.mjs";

const editorId = "00000000-0000-4000-8000-000000001060";
const readerId = "00000000-0000-4000-8000-000000001061";
const serviceId = "00000000-0000-4000-8000-000000001062";
const resourceId = "00000000-0000-4000-8000-000000001064";

test("booking policy edits preserve deposits and resolve inherited fields", async (t) => {
  const server = createServer(handleMockBookingPolicies);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const base = "http://127.0.0.1:" + server.address().port + "/api/v1/tenants/";
  const policies = base + editorId + "/booking-policies";
  const reader = base + readerId + "/booking-policies";
  const effective =
    policies + "/effective?" + new URLSearchParams({ serviceId, resourceId });
  const service = "/services/" + serviceId;
  const update = (url, fields) =>
    fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });

  const { items } = await (await fetch(policies)).json();
  const serviceFields = items.find((item) => item.scope === "SERVICE").fields;
  const resourceFields = items.find((item) => item.scope === "RESOURCE").fields;
  const tenantFields = items.find((item) => item.scope === "TENANT").fields;
  const before = await (await fetch(effective)).json();
  assert.equal(before.sources.noticeMinutes, "RESOURCE");
  assert.equal(before.sources.deposit, "SERVICE");
  assert.equal(before.bookingLeadMinutes, 0);
  assert.equal(before.futureBookingLimit, null);

  for (const deposit of [null, { mode: "DISABLED", value: null }]) {
    const result = await update(policies + service, {
      ...serviceFields,
      deposit,
    });
    assert.equal(result.status, 409);
    assert.equal((await result.json()).reason, "state_changed");
  }
  assert.equal(
    (await fetch(policies + service, { method: "DELETE" })).status,
    409,
  );
  assert.deepEqual(await (await fetch(effective)).json(), before);
  assert.equal((await update(reader + service, serviceFields)).status, 403);
  assert.equal(
    (
      await update(policies + "/tenant", {
        ...tenantFields,
        futureBookingLimit: 0,
      })
    ).status,
    400,
  );

  const resource = "/resources/" + resourceId;
  assert.equal(
    (
      await update(policies + resource, {
        ...resourceFields,
        noticeMinutes: null,
      })
    ).status,
    200,
  );
  const inherited = await (await fetch(effective)).json();
  assert.equal(inherited.noticeMinutes, serviceFields.noticeMinutes);
  assert.equal(inherited.sources.noticeMinutes, "SERVICE");
  assert.deepEqual(inherited.deposit, before.deposit);

  assert.equal(
    (
      await update(policies + service, {
        ...serviceFields,
        noticeMinutes: null,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await update(policies + "/tenant", {
        ...tenantFields,
        bookingLeadMinutes: 30,
        futureBookingLimit: 4,
      })
    ).status,
    200,
  );
  const after = await (await fetch(effective)).json();
  assert.equal(after.sources.noticeMinutes, "DEFAULT");
  assert.equal(after.bookingLeadMinutes, 30);
  assert.equal(after.futureBookingLimit, 4);
  assert.deepEqual(after.deposit, before.deposit);

  const assignment = base + editorId + "/settings/resource-assignment";
  assert.deepEqual(await (await fetch(assignment)).json(), {
    mode: "PREFERENCE_ORDER",
  });
  assert.equal(
    (await update(assignment, { mode: "ROTATION", cursorResourceId: null }))
      .status,
    400,
  );
  const saved = await update(assignment, { mode: "ROTATION" });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { mode: "ROTATION" });
  assert.deepEqual(await (await fetch(assignment)).json(), {
    mode: "ROTATION",
  });
  assert.equal(
    (
      await update(base + readerId + "/settings/resource-assignment", {
        mode: "ROTATION",
      })
    ).status,
    403,
  );
});
