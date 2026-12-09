import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { agendaViewSchema, problemSchema } from "@agendoxa/shared";
import {
  agendaTenantId,
  handleMockAgenda,
  noAgendaTenantId,
} from "./mock-agenda.mjs";

const lucas = "51520da3-df5a-4b96-8310-aaedf568be9f";
const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Argentina/Buenos_Aires",
}).format(Date.now());
const tomorrow = new Date(Date.parse(today) + 86_400_000)
  .toISOString()
  .slice(0, 10);

async function serve(t) {
  const server = createServer(async (request, response) => {
    if (!(await handleMockAgenda(request, response))) {
      response.writeHead(599);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/tenants/`;
  return async (path, headers) => {
    const response = await fetch(base + path, { headers });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
}

test("/me grants schedule.view and no booking actions", async (t) => {
  const get = await serve(t);
  const { status, body } = await get(`${agendaTenantId}/me`);
  assert.equal(status, 200);
  assert.equal(body.tenantId, agendaTenantId);
  assert.deepEqual(body.permissions, ["schedule.view"]);
});

test("/me with a session cookie is left to mock-session", async (t) => {
  const get = await serve(t);
  for (const tenantId of [agendaTenantId, noAgendaTenantId]) {
    const { status } = await get(`${tenantId}/me`, {
      Cookie: "theme=dark; agendoxa_session=token",
    });
    assert.equal(status, 599);
  }
  const other = await get(`${agendaTenantId}/me`, { Cookie: "theme=dark" });
  assert.equal(other.status, 200);
});

test("today's agenda comes from the fixture moved to today", async (t) => {
  const get = await serve(t);
  const { status, body } = await get(
    `${agendaTenantId}/agenda?from=${today}&to=${today}`,
  );
  assert.equal(status, 200);
  const agenda = agendaViewSchema.parse(body);
  assert.equal(agenda.resources.length, 3);
  assert.deepEqual(agenda.bookings.map(({ status }) => status).sort(), [
    "COMPLETED",
    "CONFIRMED",
    "CONFIRMED",
    "HOLD",
    "NO_SHOW",
    "PENDING_PAYMENT_REVIEW",
  ]);
  for (const { startAt } of agenda.bookings) {
    const local = new Intl.DateTimeFormat("en-CA", {
      timeZone: agenda.timezone,
    }).format(Date.parse(startAt));
    assert.equal(local, today);
  }
  const hold = agenda.bookings.find(({ status }) => status === "HOLD");
  assert.equal(hold.holdExpiresAt.slice(0, 10), hold.startAt.slice(0, 10));
  assert.deepEqual(
    agenda.exceptions.map(({ kind }) => kind),
    ["BLOCK", "OPENING"],
  );
});

test("resourceId filters bookings and keeps tenant-wide exceptions", async (t) => {
  const get = await serve(t);
  const { body } = await get(
    `${agendaTenantId}/agenda?from=${today}&to=${today}&resourceId=${lucas}`,
  );
  const agenda = agendaViewSchema.parse(body);
  assert.deepEqual(
    agenda.resources.map(({ id }) => id),
    [lucas],
  );
  assert.ok(agenda.bookings.every(({ resource }) => resource.id === lucas));
  assert.equal(agenda.bookings.length, 2);
  assert.deepEqual(
    agenda.exceptions.map(({ resourceId }) => resourceId),
    [lucas, null],
  );
});

test("a day without bookings returns an empty agenda", async (t) => {
  const get = await serve(t);
  const { status, body } = await get(
    `${agendaTenantId}/agenda?from=${tomorrow}&to=${tomorrow}`,
  );
  assert.equal(status, 200);
  const agenda = agendaViewSchema.parse(body);
  assert.equal(agenda.resources.length, 3);
  assert.deepEqual(agenda.bookings, []);
});

test("invalid queries answer 400 problems", async (t) => {
  const get = await serve(t);
  const tooLong = await get(
    `${agendaTenantId}/agenda?from=2026-12-01&to=2026-12-15`,
  );
  assert.equal(tooLong.status, 400);
  assert.equal(problemSchema.parse(tooLong.body).reason, "range_too_large");

  const missing = await get(`${agendaTenantId}/agenda?from=${today}`);
  assert.equal(missing.status, 400);
  assert.deepEqual(
    problemSchema.parse(missing.body).errors.map(({ path }) => path),
    ["/to"],
  );
});

test("permissions and unknown tenants answer 403 and 404", async (t) => {
  const get = await serve(t);
  const denied = await get(
    `${noAgendaTenantId}/agenda?from=${today}&to=${today}`,
  );
  assert.equal(denied.status, 403);
  assert.equal(problemSchema.parse(denied.body).reason, "missing_permission");
  assert.deepEqual((await get(`${noAgendaTenantId}/me`)).body.permissions, []);

  const unknown = await get(
    `00000000-0000-4000-8000-000000000999/agenda?from=${today}&to=${today}`,
  );
  assert.equal(unknown.status, 404);
  assert.equal(problemSchema.parse(unknown.body).code, "not_found");
});
