import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("la entrada del hero no depende de un script inline", async ({ page }) => {
  await expect(page.locator("[data-landing] > script:not([type])")).toHaveCount(
    0,
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const cta = page.locator("main a[data-enter]").first();
  const initialState = await cta.evaluate((element) => {
    // Use a fresh element and keep it in the entrance delay independent of
    // how long navigation and hydration took.
    const copy = element.cloneNode(true) as HTMLElement;
    copy.style.animationDelay = "60s";
    element.after(copy);
    const beforeFocus = getComputedStyle(copy).opacity;
    copy.focus();
    const focused = getComputedStyle(copy).opacity;
    copy.remove();
    return { beforeFocus, focused };
  });
  expect(initialState).toEqual({ beforeFocus: "0", focused: "1" });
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

test("el menú móvil se cierra, navega y mueve el foco", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const open = page.getByRole("button", { name: "Abrir menú" });
  const menu = page.getByRole("dialog", { name: "Menú" });
  await open.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).not.toBeVisible();
  await expect(open).toBeFocused();
  await open.click();
  await menu.getByRole("link", { name: "Producto" }).click();
  await expect(menu).not.toBeVisible();
  await expect(page.locator("#producto")).toBeFocused();
  await expect(page).toHaveURL("http://localhost:3310/");
  await open.click();
  await menu.getByRole("button", { name: "Cerrar menú" }).click();
  await expect(menu).not.toBeVisible();
});

test("los accesos apagados y el pie usan el fallback interno", async ({
  page,
}) => {
  const doxa = page.locator("#acceso-doxa");
  const crm = page.locator("#acceso-crm");
  await expect(doxa).toContainText("Demo no disponible por ahora");
  await expect(crm).toContainText("Demo no disponible por ahora");
  await expect(
    page.locator('a[href^="https://api.whatsapp.com/"]'),
  ).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Probar CRM" })).toHaveAttribute(
    "href",
    "#acceso-crm",
  );
  const footer = page.locator("footer");
  await expect(footer).not.toContainText(/onflow\s*labs/i);
  await expect(
    footer.getByRole("navigation", { name: "Producto" }),
  ).toBeVisible();
  const whatsapp = footer.getByRole("link", { name: "Ver acceso a WhatsApp" });
  await expect(whatsapp).toHaveAttribute("href", "#acceso-doxa");
  await expect(
    footer.getByRole("link", { name: /Hablar con Doxa/ }),
  ).toHaveAttribute("href", "#acceso-doxa");
  await whatsapp.click();
  await expect(doxa).toBeFocused();
  await footer.getByRole("link", { name: "Volver arriba" }).click();
  await expect(page.locator("#contenido")).toBeFocused();
});
