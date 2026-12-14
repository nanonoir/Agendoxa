import { expect, test } from "@playwright/test";
import { whatsappDemoTenants } from "../src/lib/api/whatsapp-contract.mjs";
import { admin } from "./support";

test.use({ storageState: { cookies: [], origins: [] } });

test("invalid connection edit focuses the submitted form's own field", async ({
  page,
}) => {
  const tenantPath = `/crm/${whatsappDemoTenants.admin}`;
  await page.goto("/login");
  await page.getByLabel("Correo electrónico").fill("whatsapp@example.com");
  await page.getByLabel("Contraseña").fill(admin.password);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await expect(page).toHaveURL(new RegExp(`${tenantPath}$`));

  await page.goto(`${tenantPath}/settings/whatsapp`);
  const reception = page.getByRole("region", {
    name: "Recepción",
    exact: true,
  });
  const treatments = page.getByRole("region", { name: "Tratamientos" });
  await reception.getByText("Editar", { exact: true }).click();
  await treatments.getByText("Editar", { exact: true }).click();

  const firstName = reception.getByLabel("Nombre de la conexión");
  const secondName = treatments.getByLabel("Nombre de la conexión");
  await expect(firstName).toHaveAttribute("id", /\S/);
  await expect(secondName).toHaveAttribute("id", /\S/);
  expect(await secondName.getAttribute("id")).not.toBe(
    await firstName.getAttribute("id"),
  );

  // A page-wide ID lookup must not win over the submitted form's named input.
  await firstName.evaluate((input: HTMLInputElement) => {
    input.id = input.name;
  });
  await secondName.fill("");
  await treatments.getByRole("button", { name: "Guardar conexión" }).click();

  await expect(secondName).toBeFocused();
  await expect(secondName).toHaveAccessibleDescription(
    "Ingresá un nombre para la conexión.",
  );
});
