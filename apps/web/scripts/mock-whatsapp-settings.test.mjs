import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { handleMockWhatsAppSettings } from "./mock-whatsapp-settings.mjs";
import {
  canRequestPairing,
  isWhatsAppConnection,
  recoveryNotice,
} from "../src/lib/api/whatsapp-contract.mjs";

test("WhatsApp settings isolate the QR and keep connection lifecycle separate from global AI", async (t) => {
  const server = createServer(handleMockWhatsAppSettings);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });

  const base =
    "http://127.0.0.1:" +
    server.address().port +
    "/api/v1/tenants/00000000-0000-4000-8000-00000000108";
  const owner = base + "0";
  const staff = base + "1";
  const other = base + "7";
  const id = "00000000-0000-4000-8000-000000001084";
  const limitedId = "00000000-0000-4000-8000-000000001085";
  const path = "/channel-connections";
  const qrPath = path + "/" + limitedId + "/qr";
  const fakeNumber = "+12025550101";
  const send = (url, method = "POST", data) =>
    fetch(url, {
      method,
      headers: data ? { "Content-Type": "application/json" } : {},
      body: data ? JSON.stringify(data) : undefined,
    });
  assert.equal((await fetch(staff + path)).status, 403);
  assert.equal((await send(staff + qrPath)).status, 403);
  assert.equal(
    (await send(staff + "/settings/ai", "PUT", { enabled: false })).status,
    403,
  );
  assert.equal((await send(other + qrPath)).status, 404);
  const foreignScope = await send(other + path, "POST", {
    label: "Prueba de alcance",
    number: "+12025550109",
    scope: {
      kind: "RESOURCES",
      resourceIds: ["00000000-0000-4000-8000-000000001082"],
    },
  });
  assert.equal(foreignScope.status, 400);

  const initial = await (await fetch(owner + path)).json();
  assert.equal(initial.items.length, 2);
  for (const item of initial.items) {
    assert.deepEqual(Object.keys(item).sort(), [
      "error",
      "id",
      "label",
      "lifecycle",
      "number",
      "scope",
      "status",
    ]);
  }
  const qr = await send(owner + qrPath);
  assert.equal(qr.status, 200);
  assert.equal(qr.headers.get("cache-control"), "no-store");
  assert.match((await qr.json()).imageBase64, /^iVBORw0KGgo/);
  assert.doesNotMatch(
    await (await fetch(owner + path)).text(),
    /imageBase64|expiresAt/,
  );
  t.mock.timers.tick(60_001);
  const linkPath = owner + path + "/" + limitedId + "/demo-link";
  const expired = await send(linkPath);
  assert.equal(expired.status, 409);
  assert.equal((await expired.json()).reason, "qr_expired");
  assert.equal((await send(owner + qrPath)).status, 200);
  assert.equal((await (await send(linkPath)).json()).status, "CONNECTED");

  assert.equal((await send(owner + path + "/" + id + "/pause")).status, 200);
  assert.equal(
    (await (await fetch(owner + "/settings/ai")).json()).enabled,
    true,
  );
  assert.equal(
    (await send(owner + "/settings/ai", "PUT", { enabled: false })).status,
    200,
  );
  const paused = await (await fetch(owner + path)).json();
  assert.equal(paused.items.find((item) => item.id === id).lifecycle, "PAUSED");
  assert.equal(
    paused.items.find((item) => item.id === limitedId).lifecycle,
    "ACTIVE",
  );
  assert.equal(paused.items.find((item) => item.id === id).status, "CONNECTED");

  const config = {
    label: "Prueba",
    number: fakeNumber,
    scope: { kind: "GENERAL" },
  };
  const duplicate = await send(other + path, "POST", config);
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).reason, "number_in_use");
  assert.equal((await send(owner + path + "/" + id + "/retire")).status, 200);
  assert.equal((await send(owner + path + "/" + id + "/resume")).status, 409);
  assert.equal((await send(other + path, "POST", config)).status, 201);
});

test("the connection reader accepts payloads from before and after restrictions", () => {
  const legacy = {
    id: "00000000-0000-4000-8000-000000001084",
    label: "Recepción",
    number: "+12025550101",
    scope: { kind: "GENERAL" },
    lifecycle: "ACTIVE",
    status: "CONNECTED",
    error: null,
  };
  assert.ok(isWhatsAppConnection(legacy));
  assert.ok(
    isWhatsAppConnection({
      ...legacy,
      error: "PROVIDER_RESTRICTED",
      restrictedAt: "2026-01-10T12:00:00.000Z",
      restrictedUntil: null,
      requiresRelink: true,
      restrictionEndedAt: null,
      newContactsCapped: false,
      warning: null,
    }),
  );
  assert.ok(isWhatsAppConnection({ ...legacy, aiEnabled: false }));
  assert.ok(!isWhatsAppConnection({ ...legacy, aiEnabled: "yes" }));
  assert.ok(!isWhatsAppConnection({ ...legacy, error: "OTHER" }));
  assert.ok(!isWhatsAppConnection({ ...legacy, warning: "THIRD" }));
});

test("the recovery notice shows only while automatic replies really work", () => {
  const now = Date.parse("2026-01-10T12:00:00.000Z");
  const recovered = {
    lifecycle: "ACTIVE",
    status: "CONNECTED",
    error: null,
    aiEnabled: true,
    restrictionEndedAt: "2026-01-10T11:00:00.000Z",
    newContactsCapped: false,
    hasPendingReplies: true,
  };
  const notice = (changes = {}, tenantAiActive = true) =>
    recoveryNotice({ ...recovered, ...changes }, tenantAiActive, now);

  assert.deepEqual(notice(), { visible: true, draining: true });
  // New contacts stay on hold, so not every pending message will be answered.
  assert.deepEqual(notice({ newContactsCapped: true }), {
    visible: true,
    draining: false,
  });
  // Nothing pending, or an older payload: the notice without that line.
  for (const hasPendingReplies of [false, undefined]) {
    assert.deepEqual(notice({ hasPendingReplies }), {
      visible: true,
      draining: false,
    });
  }
  const hidden = { visible: false, draining: false };
  assert.deepEqual(notice({}, false), hidden);
  for (const changes of [
    { lifecycle: "PAUSED" },
    { status: "DISCONNECTED" },
    { error: "PROVIDER_RESTRICTED" },
    { aiEnabled: false },
    { aiEnabled: undefined },
    { restrictionEndedAt: null },
    { restrictionEndedAt: "2026-01-09T11:59:59.000Z" },
  ])
    assert.deepEqual(notice(changes), hidden);
});

test("a restricted number that is not connected can always ask for a QR", async (t) => {
  for (const [state, expected] of [
    [{ status: "DISCONNECTED", requiresRelink: false }, true],
    [{ status: "FAILED", requiresRelink: false }, true],
    [{ status: "AWAITING_QR", requiresRelink: true }, true],
    [{ status: "CONNECTED", requiresRelink: false }, false],
  ]) {
    const connection = { lifecycle: "ACTIVE", ...state };
    assert.equal(canRequestPairing(connection), expected);
    assert.equal(
      canRequestPairing({ ...connection, lifecycle: "PAUSED" }),
      false,
    );
  }

  process.env.MOCK_WHATSAPP_RESTRICTION = "disconnected";
  t.after(() => delete process.env.MOCK_WHATSAPP_RESTRICTION);
  const demo = await import("./mock-whatsapp-settings.mjs?disconnected");
  const server = createServer(demo.handleMockWhatsAppSettings);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const id = "00000000-0000-4000-8000-000000001084";
  const path =
    "http://127.0.0.1:" +
    server.address().port +
    "/api/v1/tenants/00000000-0000-4000-8000-000000001080/channel-connections";
  const read = async () =>
    (await (await fetch(path)).json()).items.find((item) => item.id === id);

  assert.ok(canRequestPairing(await read()));
  assert.equal(
    (await fetch(path + "/" + id + "/qr", { method: "POST" })).status,
    200,
  );
  const pending = await read();
  assert.equal(pending.error, "PROVIDER_RESTRICTED");
  assert.equal(pending.requiresRelink, true);
  await fetch(path + "/" + id + "/demo-link", { method: "POST" });
  const linked = await read();
  assert.equal(linked.error, null);
  assert.equal(linked.status, "CONNECTED");
});

test("a temporary ban hides the QR until its reported end", async (t) => {
  const now = Date.parse("2026-01-10T12:00:00.000Z");
  const banned = {
    lifecycle: "ACTIVE",
    status: "DISCONNECTED",
    error: "PROVIDER_RESTRICTED",
    bannedUntil: "2026-01-10T13:00:00.000Z",
  };
  assert.equal(canRequestPairing(banned, now), false);
  assert.equal(canRequestPairing(banned, now + 3_600_000), true);
  // No reported end, or a restriction already lifted: the QR stays.
  assert.equal(canRequestPairing({ ...banned, bannedUntil: null }, now), true);
  assert.equal(canRequestPairing({ ...banned, error: null }, now), true);

  process.env.MOCK_WHATSAPP_RESTRICTION = "banned";
  t.after(() => delete process.env.MOCK_WHATSAPP_RESTRICTION);
  const demo = await import("./mock-whatsapp-settings.mjs?banned");
  const server = createServer(demo.handleMockWhatsAppSettings);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const id = "00000000-0000-4000-8000-000000001084";
  const path =
    "http://127.0.0.1:" +
    server.address().port +
    "/api/v1/tenants/00000000-0000-4000-8000-000000001080/channel-connections";
  const { items } = await (await fetch(path)).json();
  const item = items.find((entry) => entry.id === id);
  assert.ok(isWhatsAppConnection(item));
  assert.equal(canRequestPairing(item), false);
  const qr = await fetch(path + "/" + id + "/qr", { method: "POST" });
  assert.equal(qr.status, 409);
  assert.equal((await qr.json()).reason, "connection_temporarily_banned");
});
