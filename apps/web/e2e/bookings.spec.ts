import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { tenantId } from "./support";

// OPE-02 bookings against the local mocks (bookings.examples.json, RES-02
// free slots and the OPE-04 customer directory). The mock keeps created
// bookings and customers while it runs and mobile and desktop share it, so
// each test names its customers and phones after its project and repeat.
const base = `/crm/${tenantId}/bookings`;
const clubNorteId = "7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b";

function unique(testInfo: TestInfo, slot: number) {
  const project = testInfo.project.name === "mobile" ? 1 : 2;
  const repeat = String(testInfo.repeatEachIndex).padStart(3, "0");
  return {
    name: (label: string) => `${label} ${project}-${repeat}-${slot}`,
    phone: `+54911${project}${repeat}${String(slot).padStart(3, "0")}`,
  };
}

// Mobile shows cards and desktop a table; only one of them is visible.
const results = (page: Page) =>
  page
    .getByRole("region", { name: "Resultados" })
    .locator(`a[href^="${base}/"]`)
    .filter({ visible: true });
const shown = (page: Page, text: string) =>
  page
    .getByRole("region", { name: "Resultados" })
    .getByText(text)
    .filter({ visible: true })
    .first();
const alert = (page: Page, text: string | RegExp) =>
  page.getByRole("alert").filter({ hasText: text });

// Radios are visually hidden inside the label a person taps.
async function choose(page: Page, name: string) {
  const radio = page.getByRole("radio", { name });
  await page.locator("label").filter({ has: radio }).click();
  await expect(radio).toBeChecked();
}

async function openForm(page: Page) {
  await page.goto(`${base}/new`);
  await expect(
    page.getByRole("heading", { name: "Nuevo turno" }),
  ).toBeVisible();
}

async function pickExisting(page: Page, query: string, name: string) {
  await page.getByRole("combobox", { name: "Nombre o teléfono" }).fill(query);
  await page.getByRole("button", { name: "Buscar" }).click();
  await page
    .getByRole("listbox", { name: "Clientes encontrados" })
    .getByRole("option", { name: new RegExp(name) })
    .click();
}

async function fillNew(page: Page, fullName: string, phone?: string) {
  await choose(page, "Cliente nuevo");
  await page
    .getByRole("textbox", { name: "Nombre", exact: true })
    .fill(fullName);
  if (phone)
    await page
      .getByRole("textbox", { name: "Teléfono (opcional)" })
      .fill(phone);
}

// Touch projects tap, so the menus get real touch pointer events.
const press = (target: Locator) =>
  test.info().project.use.hasTouch ? target.tap() : target.click();

// On touch, the menu stays transparent and clipped until the on-screen
// keyboard settles (about 600 ms without one). Playwright already counts it
// as visible, and retrying a press scrolls the page, which closes the menu.
async function pickOption(page: Page, name: string) {
  await expect(page.locator(".crm-options")).toHaveCSS("opacity", "1");
  await press(page.getByRole("option", { name, exact: true }));
}

// Corte with Martín at 13:30 of 14/12/2026, the fixture's free slot.
async function pickSlot(page: Page, attendee?: string) {
  const service = page.getByRole("combobox", { name: "Servicio" });
  await press(service);
  await service.fill("Cor");
  await pickOption(page, "Corte");
  await expect(service).toHaveValue("Corte");
  await press(page.getByRole("button", { name: "Opciones de Profesional" }));
  await pickOption(page, "Martín");
  await expect(page.getByRole("combobox", { name: "Profesional" })).toHaveValue(
    "Martín",
  );
  await expect(
    page.getByRole("group", { name: "Día", exact: true }),
  ).toContainText("14/12/2026");
  await choose(page, "13:30");
  if (attendee)
    await page
      .getByRole("textbox", { name: "Quién asiste (opcional)" })
      .fill(attendee);
}

async function submit(page: Page) {
  await page.getByRole("button", { name: "Confirmar turno" }).click();
}

async function expectDetail(page: Page, customer: string) {
  await expect(page).toHaveURL(new RegExp(`${base}/[0-9a-f-]{36}$`));
  await expect(
    page.getByRole("heading", { level: 1, name: customer }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Historial" })).toBeVisible();
  await expect(page.getByText("Turno creado")).toBeVisible();
}

async function openCustomer(page: Page, customer: string, phone?: string) {
  await page.getByRole("link", { name: customer, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/crm/${tenantId}/customers/`));
  await expect(
    page.getByRole("heading", { level: 1, name: customer }),
  ).toBeVisible();
  await expect(page.getByText("No encontramos este cliente")).toHaveCount(0);
  if (phone) await expect(page.getByText(phone).first()).toBeVisible();
}

test("the list shows the fixture bookings, filters them and pages", async ({
  page,
}) => {
  await page.goto(base);
  await expect(page.getByRole("heading", { name: "Turnos" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Nuevo turno" })).toBeVisible();
  // Bookings created by other tests start later, so the first ones stay.
  for (const name of [
    "Lucía Fernández",
    "Sofía Demo",
    "Diego Romero",
    "Pablo Ríos",
  ])
    await expect(shown(page, name)).toBeVisible();

  const filters = page.getByRole("form", { name: "Filtros de turnos" });
  for (const status of ["Cancelado", "Ausente", "Vencido"])
    await filters.getByRole("checkbox", { name: status }).check();
  await filters.getByRole("button", { name: "Aplicar" }).click();
  // A GET form: the URL carries the checked statuses in the form's order.
  await expect(page).toHaveURL(
    /status=CANCELLED&status=EXPIRED&status=NO_SHOW/,
  );
  await expect(results(page)).toHaveCount(3);
  await expect(shown(page, "Diego Romero")).toHaveCount(0);

  await page.goto(
    `${base}?status=CANCELLED&status=NO_SHOW&status=EXPIRED&limit=2`,
  );
  const pages = page.getByRole("navigation", { name: "Páginas de turnos" });
  await expect(results(page)).toHaveCount(2);
  await pages.getByRole("link", { name: "Ver más" }).click();
  await expect(page).toHaveURL(/cursor=/);
  await expect(results(page)).toHaveCount(1);
  await expect(shown(page, "Pablo Ríos")).toBeVisible();
  const filteredPage = page.url();
  await results(page).click();
  await page.getByRole("link", { name: "Volver a Turnos" }).click();
  await expect(page).toHaveURL(filteredPage);
  await expect(shown(page, "Pablo Ríos")).toBeVisible();
  await expect(pages.getByRole("link", { name: "Ver más" })).toHaveCount(0);
  await pages.getByRole("link", { name: "Volver al inicio" }).click();
  await expect(page).not.toHaveURL(/cursor=/);
  await expect(results(page)).toHaveCount(2);

  await page.getByRole("link", { name: "Limpiar filtros" }).click();
  await expect(page).not.toHaveURL(/status=/);
});

test("a booking opens from the list with its history and customer", async ({
  page,
}) => {
  await page.goto(`${base}?status=CANCELLED`);
  await expect(results(page)).toHaveCount(1);
  await results(page).click();

  await expect(
    page.getByRole("heading", { level: 1, name: "Lucía Fernández" }),
  ).toBeVisible();
  const history = page.getByRole("region", { name: "Historial" });
  await expect(history.getByText("Turno creado")).toBeVisible();
  await expect(history.getByText("Cancelada")).toBeVisible();
  await openCustomer(page, "Lucía Fernández", "+5493794111222");
});

test("a booking for an existing customer", async ({ page }) => {
  await openForm(page);
  const search = page.getByRole("combobox", { name: "Nombre o teléfono" });
  await search.fill("L");
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect(
    alert(page, "Escribí al menos 2 caracteres para buscar."),
  ).toBeVisible();

  await pickExisting(page, "Lucía F", "Lucía Fernández");
  await pickSlot(page);
  await submit(page);
  await expectDetail(page, "Lucía Fernández");
  await expect(page.getByText("Martín", { exact: true })).toBeVisible();
});

test("a booking for a new customer with and without phone", async ({
  page,
}, testInfo) => {
  const withPhone = unique(testInfo, 1);
  const name = withPhone.name("Con Teléfono");
  await openForm(page);
  await fillNew(page, name, withPhone.phone);
  await pickSlot(page);
  await submit(page);
  await expectDetail(page, name);
  await openCustomer(page, name, withPhone.phone);

  const without = unique(testInfo, 2).name("Sin Teléfono");
  await openForm(page);
  await fillNew(page, without);
  await pickSlot(page);
  await submit(page);
  await expectDetail(page, without);
  await openCustomer(page, without);
});

test("a registered phone offers the customer just created", async ({
  page,
}, testInfo) => {
  const { name, phone } = unique(testInfo, 3);
  const first = name("Primera Alta");
  await openForm(page);
  await fillNew(page, first, phone);
  await pickSlot(page);
  await submit(page);
  await expectDetail(page, first);

  await openForm(page);
  await fillNew(page, name("Segunda Alta"), phone);
  await pickSlot(page);
  await submit(page);
  await expect(
    alert(page, "Ese teléfono ya es de un cliente del negocio."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Usar el cliente existente" }).click();
  await expect(
    page.getByRole("combobox", { name: "Nombre o teléfono" }),
  ).toHaveValue(phone);
  const found = page.getByRole("listbox", { name: "Clientes encontrados" });
  await expect(found.getByRole("option")).toHaveCount(1);
  await expect(
    found.getByRole("option", { name: new RegExp(first) }),
  ).toBeVisible();
});

test("resource_busy retries with the same key", async ({ page }, testInfo) => {
  const name = unique(testInfo, 4).name("Reintento");
  await openForm(page);
  await fillNew(page, name);
  await pickSlot(page, "resource_busy");
  await submit(page);
  await expect(
    alert(page, "El negocio está procesando otro cambio."),
  ).toBeVisible();
  // The mock fails only the first attempt of a key: a new key would fail.
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expectDetail(page, name);
});

test("a blocked customer gets the booking after acknowledging", async ({
  page,
}) => {
  await openForm(page);
  await pickExisting(page, "Sofía Demo", "Sofía Demo");
  await pickSlot(page);
  await submit(page);
  await expect(alert(page, "Este cliente está bloqueado.")).toBeVisible();
  await page.getByRole("button", { name: "Dar el turno igual" }).click();
  await expectDetail(page, "Sofía Demo");
  await expect(page.getByText("Creada con el cliente bloqueado")).toBeVisible();
});

test("deposit_required asks for another service", async ({
  page,
}, testInfo) => {
  await openForm(page);
  await fillNew(page, unique(testInfo, 5).name("Con Seña"));
  await pickSlot(page, "deposit_required");
  await submit(page);
  await expect(alert(page, "Este turno pide seña")).toBeVisible();
  await page.getByRole("button", { name: "Elegir otro servicio" }).click();
  await expect(page.getByRole("combobox", { name: "Servicio" })).toBeFocused();
  await expect(page).toHaveURL(`${base}/new`);
});

test("on mobile the bookings screens do not scroll sideways and controls are tappable", async ({
  page,
  isMobile,
}, testInfo) => {
  test.skip(!isMobile, "Mobile layout only");
  // Measured again until the layout settles, with the same criteria.
  const check = () =>
    expect(async () => {
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
      // Checkboxes and radios are hidden inside their tappable labels.
      const controls = page
        .getByRole("main")
        .locator(
          "a, button, select, input:not([type=checkbox]):not([type=radio]):not([type=hidden]), label:has(input[type=checkbox]), label:has(input[type=radio])",
        );
      const small: string[] = [];
      for (const control of await controls.all()) {
        // The native autofill inputs of the date and select fields are not
        // tappable: they live in visually hidden, aria-hidden wrappers.
        if (await control.evaluate((el) => !!el.closest("[aria-hidden=true]")))
          continue;
        const box = await control.boundingBox();
        if (box && (box.width < 44 || box.height < 44))
          small.push(
            `${(await control.innerText()) || (await control.getAttribute("name"))}: ${box.width}x${box.height}`,
          );
      }
      expect(await controls.count()).toBeGreaterThan(0);
      expect(small).toEqual([]);
    }).toPass({ timeout: 15_000 });

  await page.goto(base);
  await expect(results(page).first()).toBeVisible();
  await check();
  await results(page).first().click();
  await expect(page.getByRole("heading", { name: "Historial" })).toBeVisible();
  await check();
  await openForm(page);
  await expect(page.getByRole("radio", { name: "13:30" })).toBeAttached();
  await check();

  // The longest name the form accepts (120), without and with spaces.
  for (const [slot, spaced] of [
    [6, false],
    [7, true],
  ] as const) {
    const label = unique(testInfo, slot).name("Largo");
    const name = spaced
      ? label.padEnd(120, " Apellidos").trimEnd()
      : label.replace(/[ -]/g, "").padEnd(120, "Larguísimo");
    await openForm(page);
    await fillNew(page, name);
    await pickSlot(page);
    await submit(page);
    await expectDetail(page, name);
    await check();
    const box = await page
      .getByRole("link", { name, exact: true })
      .boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
});

test("without bookings.create there is no new booking", async ({ page }) => {
  // Ana is Staff in Club Norte: schedule.view only.
  const clubNorte = `/crm/${clubNorteId}/bookings`;
  await page.goto(clubNorte);
  await expect(page.getByRole("heading", { name: "Turnos" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Nuevo turno" })).toHaveCount(0);

  await page.goto(`${clubNorte}/new`);
  await expect(
    alert(page, "Tu rol no tiene permiso para dar turnos."),
  ).toBeVisible();
  await page.getByRole("link", { name: "Volver a Turnos" }).click();
  await expect(page).toHaveURL(clubNorte);
});
