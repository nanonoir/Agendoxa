import { defineConfig, devices } from "@playwright/test";
import { realStackFile } from "./e2e-real/support";

// Browser tests of the CRM against the real API and PostgreSQL (functional
// pilot SPEC-02). Needs a built API (`pnpm --filter @agendoxa/api build`) and
// E2E_DATABASE_URL pointing at a disposable server's `*_test` database; the
// stack creates and the teardown drops its own child database. E2E_WAHA=1
// adds the pinned WAHA image on loopback for a real (never linked) QR.
//
//   E2E_DATABASE_URL=... pnpm --filter @agendoxa/web test:e2e:real
// Overridable so a second run on the same machine does not collide.
const webPort = Number(process.env.E2E_WEB_PORT ?? 3410);
const apiPort = Number(process.env.E2E_API_PORT ?? 3401);
const webUrl = `http://127.0.0.1:${webPort}`;

export default defineConfig({
  testDir: "./e2e-real",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: "list",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  globalTeardown: "./e2e-real/teardown.ts",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: webUrl,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node ../api/scripts/e2e-web-stack.mjs",
      url: `http://127.0.0.1:${apiPort}/health`,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        E2E_API_PORT: String(apiPort),
        E2E_WEB_ORIGIN: webUrl,
        E2E_STACK_FILE: realStackFile,
      },
    },
    {
      command: `node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port ${webPort}`,
      url: `${webUrl}/login`,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        API_BASE_URL: `http://127.0.0.1:${apiPort}`,
        SESSION_COOKIE_PROFILE: "http",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
