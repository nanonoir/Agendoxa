import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { toCalendarInstant } from "../src/app/crm/[tenantId]/settings/calendars/calendar-dates.ts";
import { handleMockCalendars } from "./mock-calendars.mjs";

test("calendar inputs resolve gaps to the transition and folds to the first instant", () => {
  assert.equal(
    toCalendarInstant("2026-09-06T00:30", "America/Santiago", true),
    "2026-09-06T04:00:00.000Z",
  );
  assert.equal(
    toCalendarInstant("2026-04-04T23:30", "America/Santiago", true),
    "2026-04-05T02:30:00.000Z",
  );
  assert.equal(
    toCalendarInstant(
      "2026-09-06T00:30",
      "America/Argentina/Buenos_Aires",
      true,
    ),
    "2026-09-06T03:30:00.000Z",
  );
});

test("calendar mock validates bodies and distinguishes an omitted calendar filter", async (t) => {
  const server = createServer(handleMockCalendars);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const tenantId = "00000000-0000-4000-8000-000000000105";
  const calendarId = "00000000-0000-4000-8000-000000001051";
  const base =
    "http://127.0.0.1:" + server.address().port + "/api/v1/tenants/" + tenantId;
  const rulesUrl = base + "/calendars/" + calendarId + "/rules";
  const exceptionsUrl = base + "/availability-exceptions";
  const send = (url, method, payload) =>
    fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "mock-calendar-regression",
      },
      body: JSON.stringify(payload),
    });

  const rule = { weekday: "TUESDAY", startTime: "09:30", endTime: "12:00" };
  const initialRules = await (await fetch(rulesUrl)).json();
  for (const payload of [
    { rules: [rule], extra: true },
    { rules: [{ ...rule, extra: true }] },
  ]) {
    assert.equal((await send(rulesUrl, "PUT", payload)).status, 400);
    assert.deepEqual(await (await fetch(rulesUrl)).json(), initialRules);
  }
  const savedRules = await send(rulesUrl, "PUT", { rules: [rule] });
  assert.equal(savedRules.status, 200);
  assert.deepEqual(await savedRules.json(), { rules: [rule] });
  assert.deepEqual(await (await fetch(rulesUrl)).json(), { rules: [rule] });
  const untilMidnight = { ...rule, endTime: "24:00" };
  assert.equal(
    (await send(rulesUrl, "PUT", { rules: [untilMidnight] })).status,
    200,
  );
  assert.deepEqual(await (await fetch(rulesUrl)).json(), {
    rules: [untilMidnight],
  });

  const day = 86400_000;
  const now = Date.now();
  const filters = new URLSearchParams({
    from: new Date(now).toISOString(),
    to: new Date(now + 7 * day).toISOString(),
  });
  const listUrl = exceptionsUrl + "?" + filters;
  const initialExceptions = await (await fetch(listUrl)).json();
  assert.equal(initialExceptions.items.length, 1);
  const exception = {
    calendarId,
    kind: "BLOCK",
    startAt: new Date(now + 3 * day).toISOString(),
    endAt: new Date(now + 4 * day).toISOString(),
  };
  assert.equal(
    (await send(exceptionsUrl, "POST", { ...exception, extra: true })).status,
    400,
  );
  assert.deepEqual(await (await fetch(listUrl)).json(), initialExceptions);

  const created = await send(exceptionsUrl, "POST", exception);
  assert.equal(created.status, 201);
  const storedException = await created.json();
  assert.equal(storedException.reason, null);
  const unfiltered = await fetch(listUrl);
  assert.equal(unfiltered.status, 200);
  assert.equal((await unfiltered.json()).items.length, 2);
  const filtered = await fetch(listUrl + "&calendarId=" + calendarId);
  assert.equal(filtered.status, 200);
  assert.deepEqual((await filtered.json()).items, [storedException]);

  for (const malformed of ["", "incorrecto"]) {
    const response = await fetch(listUrl + "&calendarId=" + malformed);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "validation");
  }
  const unknown = await fetch(
    listUrl + "&calendarId=00000000-0000-4000-8000-000000009999",
  );
  assert.equal(unknown.status, 404);
});
