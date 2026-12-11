import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bookingEventListSchema } from "@agendoxa/shared";
import {
  actorLabel,
  eventLabel,
  lateChangeLabel,
  noticeLabel,
  readHistory,
} from "../src/app/crm/[tenantId]/bookings/booking-history.mjs";

// Booking history of OPE-02 (CON-02 §7.5), over the shared fixture events.
const { responses } = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/bookings.examples.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const whatsapp = responses.whatsappEvents.value.items;

test("the history is oldest first, starting with CREATED", () => {
  const shuffled = [whatsapp[2], whatsapp[0], whatsapp[3], whatsapp[1]];
  const history = readHistory(shuffled);
  assert.equal(history.kind, "ok");
  assert.deepEqual(
    history.events.map(({ id }) => id),
    whatsapp.map(({ id }) => id),
  );
  assert.equal(history.events[0].eventType, "CREATED");
  assert.equal(history.events[0].fromStatus, null);
});

test("an empty history is a contract error, never an empty state", () => {
  assert.deepEqual(readHistory([]), { kind: "contract" });
  // The shared schema refuses it too, which the adapter turns into a throw.
  assert.equal(bookingEventListSchema.safeParse({ items: [] }).success, false);
});

test("an unknown eventType is a generic change", () => {
  assert.equal(eventLabel("CREATED"), "Reserva creada");
  assert.equal(eventLabel("PAYMENT_REVERSED"), "Cambio en la reserva");
  assert.equal(eventLabel("toString"), "Cambio en la reserva");
});

test("every actor kind and late change of the fixture has a label", () => {
  assert.deepEqual(
    whatsapp.map(({ actorKind }) => actorLabel(actorKind)),
    ["Agente de IA", "Personal del negocio", "Cliente", "Personal del negocio"],
  );
  assert.equal(actorLabel("SYSTEM"), "Sistema");
  assert.equal(
    lateChangeLabel(whatsapp[2].lateChangeKind),
    "Reprogramación tardía",
  );
  assert.equal(lateChangeLabel("LATE_CANCELLATION"), "Cancelación tardía");
  assert.equal(lateChangeLabel(null), null);
});

test("the minimum notice reads as hours and minutes", () => {
  assert.equal(noticeLabel(responses.detail.value.noticeMinutes), "10 h");
  assert.equal(
    noticeLabel(responses.whatsappDetail.value.noticeMinutes),
    "24 h",
  );
  assert.equal(noticeLabel(90), "1 h 30 min");
  assert.equal(noticeLabel(45), "45 min");
  assert.equal(noticeLabel(0), "Sin aviso mínimo");
});
