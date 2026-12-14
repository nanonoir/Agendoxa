import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("la conversación de ejemplo confirma un turno y permite reiniciar", async ({
  page,
}) => {
  const replies = page.getByRole("group", { name: "Respuestas sugeridas" });
  const log = page.getByRole("log", {
    name: "Conversación de ejemplo con Doxa",
  });
  await expect(log).toContainText("Conversación de ejemplo");
  await replies.getByRole("button", { name: /cortarme el pelo/ }).click();
  await expect(log).toContainText("Barbería Centro");
  const service = replies.getByRole("button", { name: "Corte", exact: true });
  await expect(service).toBeFocused();
  await page.keyboard.press("Enter");
  await replies.getByRole("button", { name: "Otro día" }).click();
  await replies.getByRole("button", { name: "11:00" }).click();
  await replies.getByRole("button", { name: "Cambiar horario" }).click();
  await replies.getByRole("button", { name: "16:00" }).click();
  await replies.getByRole("button", { name: "Sí, confirmar" }).click();
  await expect(log).toContainText("Tu turno quedó confirmado");
  await expect(log).toContainText("Mañana · 16:00 hs");
  await expect(log).toContainText("recordatorio");
  await expect(
    replies.getByRole("button", { name: "Probalo en WhatsApp" }),
  ).toHaveCount(0);
  await replies.getByRole("button", { name: "Empezar de nuevo" }).click();
  await expect(log).not.toContainText("Tu turno quedó confirmado");
  await expect(
    replies.getByRole("button", { name: /cortarme el pelo/ }),
  ).toBeFocused();
});

test("los caminos alternativos siguen siendo ejemplos y permiten reiniciar", async ({
  page,
}) => {
  const replies = page.getByRole("group", { name: "Respuestas sugeridas" });
  const log = page.getByRole("log", {
    name: "Conversación de ejemplo con Doxa",
  });
  await replies.getByRole("button", { name: /tratamiento/ }).click();
  await replies.getByRole("button", { name: "Manicura" }).click();
  await replies.getByRole("button", { name: "Ninguno me sirve" }).click();
  await replies.getByRole("button", { name: "Avisame si se libera" }).click();
  await expect(log).toContainText("Si se libera un turno");
  await replies.getByRole("button", { name: "Empezar de nuevo" }).click();
  await replies.getByRole("button", { name: /cancha libre/ }).click();
  await replies.getByRole("button", { name: "Pádel" }).click();
  await replies.getByRole("button", { name: "Ninguno me sirve" }).click();
  await replies.getByRole("button", { name: "Hablar con una persona" }).click();
  await expect(log).toContainText("equipo de Complejo La Cancha");
  await expect(
    replies.getByRole("button", { name: "Probalo en WhatsApp" }),
  ).toHaveCount(0);
  await expect(
    replies.getByRole("button", { name: "Empezar de nuevo" }),
  ).toBeVisible();
});
