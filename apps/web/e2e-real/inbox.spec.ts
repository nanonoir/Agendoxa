import { expect, test } from "@playwright/test";
import { logIn, readSends, readStack } from "./support";

// SPEC-07 against the real API, PostgreSQL and durable jobs; WhatsApp is the
// loopback stand-in of the stack script.

test.describe.configure({ mode: "serial" });
test.skip(process.env.E2E_WAHA === "1", "Needs the recording WAHA stand-in.");

const inbox = (tenantId: string, conversationId?: string) =>
  `/crm/${tenantId}/inbox${conversationId ? `?conversation=${conversationId}` : ""}`;

test("replies on the conversation's own line and takes it over", async ({
  page,
}) => {
  const { tenantId, conversations } = readStack();
  await logIn(page, "admin@e2e.test");
  await page
    .getByRole("navigation", { name: "Secciones del CRM" })
    .getByRole("link", { name: "Mensajes" })
    .click();
  await page.getByRole("link", { name: /\+5491155550011/ }).click();
  await expect(page).toHaveURL(inbox(tenantId, conversations.ai));

  const state = page.getByRole("region", { name: "Estado de la conversación" });
  const history = page.getByRole("region", { name: "Historial de mensajes" });
  await expect(state.getByText("Conexión: Línea turnos")).toBeVisible();
  await expect(state.getByText("Atiende Doxa")).toBeVisible();
  await expect(history.getByText("Hola, quiero un turno")).toBeVisible();

  const reply = page.getByLabel("Respuesta manual");
  await reply.fill("Hola, te ayudo");
  await page.getByRole("button", { name: "Enviar" }).dblclick();
  await expect(page.getByText("Mensaje: Enviado")).toBeVisible();
  await expect(history.getByText("Vos (CRM)")).toBeVisible();
  await expect(reply).toHaveValue("");
  await expect(state.getByText(/Control del equipo \(CRM\)/)).toBeVisible();
  expect(readSends()).toEqual([
    { session: "e2e-line-turnos", chatId: "1111@lid", text: "Hola, te ayudo" },
  ]);

  await state.getByRole("button", { name: "Devolver a Doxa" }).click();
  await expect(state.getByText("Atiende Doxa")).toBeVisible();
  await state.getByRole("button", { name: "Tomar control" }).click();
  await expect(
    state.getByText(/la tomaste vos · hasta que la devuelvas/),
  ).toBeVisible();
});

test("tells a phone intervention from a CRM takeover and shows an uncertain send", async ({
  page,
}) => {
  const { tenantId, conversations } = readStack();
  await logIn(page, "admin@e2e.test");
  await page.goto(inbox(tenantId, conversations.phone));
  const state = page.getByRole("region", { name: "Estado de la conversación" });
  const history = page.getByRole("region", { name: "Historial de mensajes" });
  await expect(state.getByText(/Intervención desde el teléfono/)).toBeVisible();
  await expect(history.getByText("Equipo (teléfono)")).toBeVisible();

  await page.getByLabel("Respuesta manual").fill("Mensaje incierto");
  await page.getByRole("button", { name: "Enviar" }).click();
  await expect(
    history.getByText(/Resultado incierto: puede haber llegado/),
  ).toBeVisible();
  // Recorded already: the composer does not invite sending it again.
  await expect(page.getByLabel("Respuesta manual")).toHaveValue("");
  await page.reload();
  await expect(history.getByText("Mensaje incierto")).toHaveCount(1);
  expect(readSends().filter(({ text }) => text === "Mensaje incierto")).toEqual(
    [
      {
        session: "e2e-line-local",
        chatId: "2222@lid",
        text: "Mensaje incierto",
      },
    ],
  );
});

test("explains disabled WhatsApp changes without reporting a system failure", async ({
  page,
}) => {
  const { tenantId, conversations } = readStack();
  await logIn(page, "admin@e2e.test");
  await page.goto(inbox(tenantId, conversations.disabled));
  const state = page.getByRole("region", { name: "Estado de la conversación" });
  await expect(
    state.getByText("Los cambios de turnos por WhatsApp están deshabilitados."),
  ).toBeVisible();
  await expect(state.getByText(/Falló una operación/)).toHaveCount(0);
});

test("the evaluator answers and controls (D19); other roles get nothing", async ({
  page,
}) => {
  const { tenantId, otherTenantId, conversations } = readStack();
  await logIn(page, "evaluador@e2e.test");
  await page.goto(inbox(tenantId, conversations.ai));
  await expect(page.getByLabel("Respuesta manual")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Devolver a Doxa" }),
  ).toBeVisible();
  await page.goto(inbox(otherTenantId));
  await expect(
    page.getByRole("heading", { name: "Sin acceso a este negocio" }),
  ).toBeVisible();

  await page.context().clearCookies();
  await logIn(page, "agenda@e2e.test");
  await expect(page.getByRole("link", { name: "Mensajes" })).toHaveCount(0);
  await page.goto(inbox(tenantId, conversations.ai));
  await expect(
    page.getByText("Tu rol no permite ver las conversaciones de WhatsApp."),
  ).toBeVisible();
  await expect(page.getByText("Hola, quiero un turno")).toHaveCount(0);
});
