import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bookingActions,
  lifecycleFailure,
  lifecycleSuccess,
} from "../src/app/crm/[tenantId]/bookings/booking-lifecycle.mjs";

// Which commands the booking detail offers (RES-04), by state, time and
// grants, and how a refusal reads.
const MINUTE = 60_000;
const start = Date.parse("2026-12-14T17:00:00Z");
const all = {
  canCancel: true,
  canRecordOutcome: true,
  canCorrectOutcome: true,
};
const none = {
  canCancel: false,
  canRecordOutcome: false,
  canCorrectOutcome: false,
};
const booking = (status, extra = {}) => ({
  status,
  startAt: new Date(start).toISOString(),
  holdExpiresAt: null,
  pendingOperationalClose: false,
  ...extra,
});
const at = (minutesFromStart) => start + minutesFromStart * MINUTE;

test("a confirmed booking ahead can be cancelled, not closed", () => {
  assert.deepEqual(bookingActions(booking("CONFIRMED"), 120, all, at(-300)), {
    cancel: { customerRequest: true, late: false },
    record: false,
    correctTo: null,
  });
});

test("inside the notice window a customer cancellation is late", () => {
  const actions = bookingActions(booking("CONFIRMED"), 120, all, at(-60));
  assert.deepEqual(actions.cancel, { customerRequest: true, late: true });
  assert.equal(
    bookingActions(booking("CONFIRMED"), 0, all, at(-1)).cancel?.late,
    false,
  );
});

test("once started, only the business cancels and the outcome opens", () => {
  assert.deepEqual(bookingActions(booking("CONFIRMED"), 120, all, at(5)), {
    cancel: { customerRequest: false, late: false },
    record: true,
    correctTo: null,
  });
});

test("the API's pending close opens the outcome even on another clock", () => {
  const pending = booking("CONFIRMED", { pendingOperationalClose: true });
  assert.equal(bookingActions(pending, 120, all, at(-30)).record, true);
});

test("a recorded outcome is only corrected, to the other one", () => {
  for (const [status, correctTo] of [
    ["COMPLETED", "NO_SHOW"],
    ["NO_SHOW", "COMPLETED"],
  ])
    assert.deepEqual(bookingActions(booking(status), 120, all, at(60)), {
      cancel: null,
      record: false,
      correctTo,
    });
});

test("cancelled and expired bookings offer nothing", () => {
  for (const status of ["CANCELLED", "EXPIRED"])
    assert.deepEqual(bookingActions(booking(status), 120, all, at(60)), {
      cancel: null,
      record: false,
      correctTo: null,
    });
});

test("a payment review is cancellable but has no outcome yet", () => {
  const actions = bookingActions(
    booking("PENDING_PAYMENT_REVIEW"),
    120,
    all,
    at(5),
  );
  assert.deepEqual(actions, {
    cancel: { customerRequest: false, late: false },
    record: false,
    correctTo: null,
  });
});

test("a hold is cancellable only while retained and before its start", () => {
  const retained = booking("HOLD", {
    holdExpiresAt: new Date(at(-100)).toISOString(),
  });
  assert.deepEqual(bookingActions(retained, 120, all, at(-110)).cancel, {
    customerRequest: true,
    late: false,
  });
  assert.equal(bookingActions(retained, 120, all, at(-90)).cancel, null);
  assert.equal(
    bookingActions(booking("HOLD"), 120, all, at(-110)).cancel,
    null,
  );
});

test("each command needs its own grant", () => {
  const confirmed = booking("CONFIRMED");
  assert.deepEqual(bookingActions(confirmed, 120, none, at(5)), {
    cancel: null,
    record: false,
    correctTo: null,
  });
  const onlyRecord = { ...none, canRecordOutcome: true };
  assert.deepEqual(bookingActions(confirmed, 120, onlyRecord, at(5)), {
    cancel: null,
    record: true,
    correctTo: null,
  });
  assert.equal(
    bookingActions(booking("COMPLETED"), 120, onlyRecord, at(60)).correctTo,
    null,
  );
});

test("domain refusals read in Spanish", () => {
  const refused = (reason, status = 422) => ({
    kind: "refused",
    status,
    code: "rule_violation",
    reason,
    retryWithSameKey: false,
  });
  assert.match(
    lifecycleFailure(refused("too_early_for_outcome"), "record").message,
    /Todavía no se puede registrar el resultado/,
  );
  assert.deepEqual(
    lifecycleFailure(refused("late_change_requires_acceptance"), "cancel")
      .lateChange,
    true,
  );
  assert.match(
    lifecycleFailure(refused("state_changed", 409), "correct").message,
    /El turno cambió/,
  );
  // An unplanned refusal is generic Spanish: it never shows its code.
  const unplanned = lifecycleFailure(refused("something_new"), "cancel");
  assert.doesNotMatch(unplanned.message, /something_new/);
  assert.match(unplanned.message, /No pudimos/);
});

test("access, validation and transport failures", () => {
  assert.equal(
    lifecycleFailure({ kind: "forbidden" }, "correct").message,
    "Tu rol no tiene permiso para corregir resultados.",
  );
  assert.deepEqual(
    lifecycleFailure(
      { kind: "validation", errors: [{ path: "/reason", message: "x" }] },
      "correct",
    ).fieldErrors,
    { reason: "Ingresá un motivo de entre 1 y 500 caracteres." },
  );
  for (const failure of [
    { kind: "unavailable", retryWithSameKey: true },
    {
      kind: "refused",
      status: 409,
      code: "conflict",
      reason: "resource_busy",
      retryWithSameKey: true,
    },
  ])
    assert.equal(lifecycleFailure(failure, "cancel").retrySameRequest, true);
  assert.equal(
    lifecycleFailure({ kind: "not_found" }, "record").retrySameRequest,
    undefined,
  );
});

test("success names what the API confirmed", () => {
  assert.equal(
    lifecycleSuccess("record", { status: "NO_SHOW", requiredDeposit: null })
      .message,
    "Resultado registrado: ausente.",
  );
  assert.equal(
    lifecycleSuccess("correct", { status: "COMPLETED", requiredDeposit: null })
      .message,
    "Resultado corregido: asistió.",
  );
  assert.match(
    lifecycleSuccess("cancel", {
      status: "CANCELLED",
      requiredDeposit: "1000.00",
    }).message,
    /seña/,
  );
});
