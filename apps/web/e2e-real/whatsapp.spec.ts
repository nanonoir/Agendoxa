import { expect, test } from "@playwright/test";
import { logIn, readStack } from "./support";

// SPEC-02 against the real API and PostgreSQL: the WhatsApp settings screen
// for the Admin, the evaluator role (D15/D19) and a role without WhatsApp
// access. Without E2E_WAHA the QR must fail visibly, never fake a link.

const whatsapp = (tenantId: string) => `/crm/${tenantId}/settings/whatsapp`;
const label = "Recepción e2e";

test.describe.configure({ mode: "serial" });

test("Admin creates, pauses, resumes and requests a QR", async ({ page }) => {
  const { tenantId } = readStack();
  await logIn(page, "admin@e2e.test");
  await page.goto(`/crm/${tenantId}/settings`);
  await page.getByRole("link", { name: "Conexiones WhatsApp e IA" }).click();
  await expect(page).toHaveURL(whatsapp(tenantId));
  await expect(page.getByText("Datos de prueba de WAHA.")).toHaveCount(0);

  await page.getByText("Nueva conexión").click();
  // Each existing card has its own edit form with the same labels.
  await page
    .locator("details", { hasText: "Nueva conexión" })
    .getByLabel("Nombre de la conexión")
    .fill(label);
  await page.getByLabel("Número internacional").fill("+5491100000001");
  await page.getByRole("button", { name: "Crear conexión" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Conexión creada." }),
  ).toBeVisible();
  const card = page.getByRole("region", { name: label });
  await expect(card).toBeVisible();

  await card.getByRole("button", { name: "Pausar conexión" }).click();
  await expect(card.getByText("Pausada", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Reanudar conexión" }).click();
  await expect(card.getByText("Habilitada", { exact: true })).toBeVisible();

  // The state survives a reload: it comes from PostgreSQL, not the form.
  await page.reload();
  await expect(
    page
      .getByRole("region", { name: label })
      .getByText("Habilitada", { exact: true }),
  ).toBeVisible();

  const qr = page
    .getByRole("region", { name: label })
    .getByRole("button", { name: "Obtener QR para vincular" });
  await qr.click();
  if (process.env.E2E_WAHA === "1") {
    // WAHA needs a few seconds to start the session: ask again, like a person.
    const image = page.getByRole("img", { name: "QR para vincular WhatsApp" });
    await expect(async () => {
      if (!(await image.isVisible())) {
        await qr.click();
        await page.waitForTimeout(3_000);
      }
      await expect(image).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 60_000 });
  } else {
    await expect(
      page.getByRole("region", { name: label }).getByRole("alert"),
    ).toBeVisible();
    await expect(
      page.getByRole("img", { name: "QR para vincular WhatsApp" }),
    ).toHaveCount(0);
  }
  await expect(
    page.getByRole("button", { name: "Simular vinculación" }),
  ).toHaveCount(0);
});

test("evaluator reads connections and switches the AI, nothing else", async ({
  page,
}) => {
  const { tenantId, otherTenantId } = readStack();
  await logIn(page, "evaluador@e2e.test");
  await page.goto(whatsapp(tenantId));
  const card = page.getByRole("region", { name: label });
  await expect(card).toBeVisible();
  await expect(page.getByText("Nueva conexión")).toHaveCount(0);
  for (const name of [
    "Pausar conexión",
    "Reanudar conexión",
    "Retirar conexión",
    "Obtener QR para vincular",
  ])
    await expect(page.getByRole("button", { name })).toHaveCount(0);

  // The business AI starts off by default; the evaluator turns it on and off.
  await expect(
    page.getByText("IA global apagada", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Encender IA global" }).click();
  await expect(
    page.getByText("IA global encendida", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Apagar IA global" }).click();
  await expect(
    page.getByText("IA global apagada", { exact: true }),
  ).toBeVisible();

  // Another business stays out of reach by URL.
  await page.goto(whatsapp(otherTenantId));
  await expect(
    page.getByRole("heading", { name: "Sin acceso a este negocio" }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: label })).toHaveCount(0);
});

test("a role without WhatsApp access gets neither link nor screen", async ({
  page,
}) => {
  const { tenantId } = readStack();
  await logIn(page, "agenda@e2e.test");
  await page.goto(`/crm/${tenantId}/settings`);
  await expect(
    page.getByRole("link", { name: "Conexiones WhatsApp e IA" }),
  ).toHaveCount(0);
  await page.goto(whatsapp(tenantId));
  await expect(
    page.getByText("Tu rol no permite ver las conexiones de WhatsApp."),
  ).toBeVisible();
});

test("Admin retires the connection after confirming", async ({ page }) => {
  const { tenantId } = readStack();
  await logIn(page, "admin@e2e.test");
  await page.goto(whatsapp(tenantId));
  const card = page.getByRole("region", { name: label });
  await card.getByText("Retiro de conexión").click();
  await expect(card.getByText(/no cierra la sesión de WhatsApp/)).toBeVisible();
  await card.getByLabel("Confirmo el retiro de esta conexión").check();
  await card.getByRole("button", { name: "Retirar conexión" }).click();
  await expect(card.getByText("Retirada", { exact: true })).toBeVisible();
  await expect(
    card.getByRole("button", { name: "Reanudar conexión" }),
  ).toHaveCount(0);
});
