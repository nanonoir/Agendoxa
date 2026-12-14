import { expect, test, type Page } from "@playwright/test";
import { admin, tenantId } from "./support";

// Operation home against the local mocks. The agenda mock moves the
// fixture's six bookings to today; Club Norte (Ana is Staff) has none.
const timeZone = "America/Argentina/Buenos_Aires";
const shortcuts = (page: Page) =>
  page.getByRole("navigation", { name: "Accesos rápidos" });

test("manual theme survives reload without overriding the public site", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`/crm/${tenantId}`);
  const textColor = () =>
    page.locator("main").evaluate((main) => getComputedStyle(main).color);
  const original = await textColor();
  await page.getByRole("button", { name: "Cambiar a tema oscuro" }).click();
  await expect.poll(textColor).not.toBe(original);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Cambiar a tema claro" }),
  ).toBeVisible();
  await expect.poll(textColor).not.toBe(original);
  await page.goto("/");
  await expect(page.locator("[data-crm-theme]")).toHaveCount(0);
});

test("keyboard focus stays above mobile navigation", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "Mobile navigation only");
  await page.goto(`/crm/${tenantId}`);
  await expect(
    page.getByRole("region", { name: "Próximos turnos" }),
  ).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Secciones del CRM" });
  const last = shortcuts(page).getByRole("link").last();
  for (let step = 0; step < 30; step++) {
    await page.keyboard.press("Tab");
    const focused = page.locator("main :focus");
    if (await focused.count()) {
      const box = await focused.boundingBox();
      const bar = await nav.boundingBox();
      expect(box && bar && box.y + box.height <= bar.y).toBe(true);
    }
    if (await last.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(last).toBeFocused();
});

test("today's summary, upcoming bookings and shortcuts", async ({ page }) => {
  await page.goto(`/crm/${tenantId}`);
  await expect(page.getByRole("heading", { name: "Operación" })).toBeVisible();
  const today = new Intl.DateTimeFormat("es-AR", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(Date.now());
  // The business's date, capitalized as the agenda shows it.
  await expect(
    page.getByText(today.charAt(0).toUpperCase() + today.slice(1)),
  ).toBeVisible();

  const summary = page.getByRole("region", { name: "Resumen del día" });
  await expect(summary.getByText("6 turnos hoy")).toBeVisible();
  const statuses = summary.getByRole("list", {
    name: "Turnos de hoy por estado",
  });
  await expect(statuses.getByRole("listitem")).toHaveCount(5);
  await expect(
    statuses.getByRole("listitem").filter({ hasText: "Confirmado" }),
  ).toContainText("2");
  await expect(
    summary.getByText("1 turno terminó sin resultado registrado."),
  ).toBeVisible();

  // How many are still ahead depends on the time of the run.
  const upcoming = page.getByRole("region", { name: "Próximos turnos" });
  await expect(upcoming).toBeVisible();
  const links = upcoming.getByRole("link");
  const count = await links.count();
  expect(count).toBeLessThanOrEqual(5);
  if (count === 0)
    await expect(
      upcoming.getByText("No quedan turnos por delante hoy."),
    ).toBeVisible();
  else {
    await links.first().click();
    await expect(page).toHaveURL(
      new RegExp(`/crm/${tenantId}/bookings/[0-9a-f-]{36}$`),
    );
    await page.goBack();
  }

  for (const name of ["Agenda", "Turnos", "Clientes", "Nuevo turno"])
    await expect(
      shortcuts(page).getByRole("link", { name: new RegExp(`^${name}`) }),
    ).toBeVisible();
});

test("a day without bookings says so, without Nuevo turno for Staff", async ({
  page,
}) => {
  await page.goto("/crm/7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b");
  await expect(
    page.getByRole("heading", { name: "No hay turnos para hoy" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /nuevo turno/i })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Próximos turnos" }),
  ).toHaveCount(0);
  await expect(shortcuts(page).getByRole("link")).toHaveCount(3);
});

test.describe("failure demos", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  async function open(page: Page, business: string) {
    await page.goto("/login");
    await page.getByLabel("Correo electrónico").fill("fallas@example.com");
    await page.getByLabel("Contraseña").fill(admin.password);
    await page.getByRole("button", { name: "Iniciar sesión" }).click();
    await page
      .getByRole("list", { name: "Negocios disponibles" })
      .getByRole("link", { name: new RegExp(business) })
      .click();
    await expect(
      page.getByRole("heading", { name: "Operación" }),
    ).toBeVisible();
  }

  test("an unavailable agenda keeps the shortcuts and offers a retry", async ({
    page,
  }) => {
    await open(page, "Barbería Sin Servicio");
    const alert = page
      .getByRole("alert")
      .filter({ hasText: "No pudimos cargar los turnos de hoy." });
    await expect(alert).toBeVisible();
    await expect(
      alert.getByRole("link", { name: "Reintentar" }),
    ).toHaveAttribute("href", "/crm/00000000-0000-4000-8000-000000000504");
    await expect(shortcuts(page).getByRole("link")).toHaveCount(4);
  });

  test("without schedule.view nothing is read and the reason is shown", async ({
    page,
  }) => {
    await open(page, "Barbería Sin Permisos");
    await expect(
      page.getByText(
        "Tu rol no tiene permiso para ver turnos, reservas ni clientes de este negocio.",
      ),
    ).toBeVisible();
    await expect(shortcuts(page)).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Resumen del día" }),
    ).toHaveCount(0);
  });
});
