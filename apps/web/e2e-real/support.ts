import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

// Written by ../api/scripts/e2e-web-stack.mjs: synthetic ids and a random,
// per-run password. Kept under playwright/ (ignored by git).
export const realStackFile = path.resolve("playwright/.real-stack.json");

export type WahaSend = { session: string; chatId: string; text: string };

/** What the loopback WAHA stand-in received (not written with E2E_WAHA=1). */
export const readSends = (): WahaSend[] =>
  JSON.parse(
    readFileSync(path.resolve("playwright/.real-sends.json"), "utf8"),
  ) as WahaSend[];

export type RealStack = {
  databaseName: string;
  tenantId: string;
  otherTenantId: string;
  password: string;
  conversations: { ai: string; phone: string; disabled: string };
};

export const readStack = (): RealStack =>
  JSON.parse(readFileSync(realStackFile, "utf8")) as RealStack;

export async function logIn(page: Page, email: string) {
  const { password } = readStack();
  await page.goto("/login");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await expect(page).toHaveURL(/\/crm\//);
}
