import { expect, test as setup } from "@playwright/test";
import { admin, adminState, tenantId } from "./support";

// Logs in once as the demo Admin and saves the session cookie for every
// test. The mock keeps sessions in memory for as long as it runs.
setup("log in as Admin", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Correo electrónico").fill(admin.email);
  await page.getByLabel("Contraseña").fill(admin.password);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();

  // Ana has two memberships, so the login lands on the business picker.
  await page
    .getByRole("list", { name: "Negocios disponibles" })
    .getByRole("link", { name: /Barbería Centro/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`/crm/${tenantId}$`));

  await page.context().storageState({ path: adminState });
});
