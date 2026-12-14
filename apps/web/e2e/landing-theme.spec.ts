import { expect, test } from "@playwright/test";

const switchToDark = "Cambiar a tema oscuro";
const switchToLight = "Cambiar a tema claro";

test.use({ colorScheme: "light" });

test("desktop: saves the selected theme and renders it on reload", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const landing = page.locator("[data-landing-theme]");
  const header = page.getByRole("banner");
  const darkButton = header.getByRole("button", { name: switchToDark });
  const lightButton = header.getByRole("button", { name: switchToLight });

  await expect(landing).toHaveAttribute("data-landing-theme", "system");
  await expect(darkButton).toBeVisible();
  await darkButton.click();

  await expect(landing).toHaveAttribute("data-landing-theme", "dark");
  await expect(lightButton).toBeVisible();
  expect(await context.cookies(page.url())).toContainEqual(
    expect.objectContaining({ name: "landing-theme", value: "dark" }),
  );

  const response = await page.reload();
  // Check the document response, not just the DOM after client scripts ran.
  expect(await response?.text()).toContain('data-landing-theme="dark"');
  await expect(landing).toHaveAttribute("data-landing-theme", "dark");
  await expect(lightButton).toBeVisible();
});

test("desktop: follows an OS dark preference without a saved theme", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");

  await expect(page.locator("[data-landing-theme]")).toHaveAttribute(
    "data-landing-theme",
    "system",
  );
  await expect(
    page.getByRole("banner").getByRole("button", { name: switchToLight }),
  ).toBeVisible();
});

test.describe("mobile", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("toggles the theme without closing the menu", async ({ page }) => {
    await page.goto("/");
    const headerToggle = page
      .getByRole("banner")
      .locator("[data-theme-toggle]");
    const menu = page.locator("#landing-menu");

    await expect(headerToggle).toHaveCount(1);
    await expect(headerToggle).toBeHidden();
    await page.getByRole("button", { name: "Abrir menú" }).click();
    await expect(menu).toBeVisible();
    await menu.getByRole("button", { name: switchToDark }).click();

    await expect(page.locator("[data-landing-theme]")).toHaveAttribute(
      "data-landing-theme",
      "dark",
    );
    await expect(menu).toBeVisible();
    await expect(
      menu.getByRole("button", { name: switchToLight }),
    ).toBeVisible();
  });
});
