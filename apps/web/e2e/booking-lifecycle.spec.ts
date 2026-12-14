import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import bookingsFixture from "../../../packages/shared/fixtures/bookings.examples.json";
import { admin, tenantId } from "./support";

// Cancel, record and correct from the booking detail (RES-04) against the
// local mocks. Each test creates its own booking on the booking mock, at the
// time it needs, so the mobile and desktop projects never share one.
const { createRequests } = bookingsFixture;
const mockApi = `http://127.0.0.1:3101/api/v1/tenants/${tenantId}/bookings`;
const MINUTE = 60_000;

async function bookingStarting(request: APIRequestContext, minutes: number) {
  const startAt = new Date(
    Math.floor(Date.now() / MINUTE + minutes) * MINUTE,
  ).toISOString();
  const response = await request.post(mockApi, {
    headers: { "Idempotency-Key": `res-04-e2e-${crypto.randomUUID()}` },
    data: { ...createRequests.anyResource.value, startAt },
  });
  expect(response.status()).toBe(201);
  const { booking } = await response.json();
  return `/crm/${tenantId}/bookings/${booking.id}`;
}

const actions = (page: Page) => page.getByRole("region", { name: "Acciones" });
const data = (page: Page) =>
  page.getByRole("region", { name: "Datos de la reserva" });
const history = (page: Page) => page.getByRole("region", { name: "Historial" });

test("cancels a booking after an explicit confirmation", async ({
  page,
  request,
}) => {
  // Beyond the 600-minute notice of the mock's bookings.
  await page.goto(await bookingStarting(request, 3 * 24 * 60));
  await expect(data(page).getByText("Confirmado")).toBeVisible();
  await actions(page)
    .getByRole("button", { name: "Cancelar reserva…" })
    .click();
  // Opening the form sends nothing: the booking is still confirmed.
  await expect(data(page).getByText("Confirmado")).toBeVisible();
  await expect(actions(page).getByLabel("El cliente")).toBeChecked();
  await actions(page).getByLabel("Motivo (opcional)").fill("Viaja ese día.");
  await actions(page)
    .getByRole("button", { name: "Sí, cancelar la reserva" })
    .click();

  await expect(actions(page).getByRole("status")).toHaveText(
    "Reserva cancelada: el horario quedó libre.",
  );
  await expect(data(page).getByText("Cancelado")).toBeVisible();
  await expect(data(page).getByText("Viaja ese día.")).toBeVisible();
  await expect(history(page).getByText("Motivo: Viaja ese día.")).toBeVisible();
  await expect(actions(page).getByRole("button")).toHaveCount(0);
});

test("a late cancellation needs the customer's acceptance", async ({
  page,
  request,
}) => {
  await page.goto(await bookingStarting(request, 60));
  await actions(page)
    .getByRole("button", { name: "Cancelar reserva…" })
    .click();
  const accept = actions(page).getByLabel(
    "El cliente acepta la consecuencia de cancelar tarde",
  );
  await expect(accept).toBeVisible();
  await accept.check();
  await actions(page)
    .getByRole("button", { name: "Sí, cancelar la reserva" })
    .click();
  await expect(actions(page).getByRole("status")).toBeVisible();
  await expect(
    history(page).getByText("Cancelación tardía", { exact: false }),
  ).toBeVisible();
});

test("records the outcome and corrects it", async ({ page, request }) => {
  await page.goto(await bookingStarting(request, -40));
  await actions(page).getByLabel("Asistió").check();
  await actions(page)
    .getByRole("button", { name: "Registrar resultado" })
    .click();
  await expect(actions(page).getByRole("status")).toHaveText(
    "Resultado registrado: asistió.",
  );
  await expect(data(page).getByText("Completado")).toBeVisible();
  await expect(history(page).getByText("Resultado registrado")).toBeVisible();

  // Only a correction is left, to the other outcome, with a reason.
  await expect(
    actions(page).getByRole("button", { name: "Registrar resultado" }),
  ).toHaveCount(0);
  await actions(page)
    .getByLabel("Motivo de la corrección (obligatorio)")
    .fill("Se registró por error.");
  await actions(page)
    .getByRole("button", { name: "Corregir a ausente" })
    .click();
  await expect(actions(page).getByRole("status")).toHaveText(
    "Resultado corregido: ausente.",
  );
  await expect(data(page).getByText("Ausente")).toBeVisible();
  await expect(history(page).getByText("Resultado corregido")).toBeVisible();
});

test("explains a refusal of the API in Spanish", async ({ page, request }) => {
  // Started five minutes ago: a no-show is only recorded after 15.
  await page.goto(await bookingStarting(request, -5));
  await actions(page).getByLabel("Ausente").check();
  await actions(page)
    .getByRole("button", { name: "Registrar resultado" })
    .click();
  await expect(actions(page).getByRole("alert")).toContainText(
    "Todavía no se puede registrar el resultado",
  );
  await expect(data(page).getByText("Confirmado")).toBeVisible();
  await expect(actions(page).getByRole("status")).toHaveCount(0);
});

test.describe("without the grants", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the detail stays read-only", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Correo electrónico").fill("agenda@example.com");
    await page.getByLabel("Contraseña").fill(admin.password);
    await page.getByRole("button", { name: "Iniciar sesión" }).click();
    await expect(page).toHaveURL(new RegExp(`/crm/${tenantId}$`));

    // A confirmed booking of the fixture, which an Admin could cancel.
    await page.goto(
      `/crm/${tenantId}/bookings/f193956a-3cca-4562-a64d-327ae4e8a47d`,
    );
    await expect(data(page).getByText("Confirmado")).toBeVisible();
    await expect(history(page)).toBeVisible();
    await expect(actions(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Cancelar|Registrar/ }),
    ).toHaveCount(0);
  });
});
