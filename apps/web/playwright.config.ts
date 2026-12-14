import { defineConfig, devices } from "@playwright/test";
import { adminState } from "./e2e/support";

// Browser tests of the public landing and the CRM against the local mock API.
// Playwright starts and stops both servers; a test never needs one open.
//
// The web only enables its mocks when API_BASE_URL is exactly
// http://127.0.0.1:3101, so mock:api keeps that port. Next.js locks
// `.next/dev` per project, so `next dev` of apps/web and `mock:api` must be
// closed before a run: a taken port or lock fails fast instead of reusing
// a server started with other flags.
const webPort = 3210;
const webUrl = `http://127.0.0.1:${webPort}`;

const mobile = {
  ...devices["Desktop Chrome"],
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  storageState: adminState,
};
const desktop = {
  ...devices["Desktop Chrome"],
  viewport: { width: 1280, height: 800 },
  storageState: adminState,
};
const lifecycleSpec = /booking-lifecycle\.spec\.ts/;
const landingSpec = /landing-theme\.spec\.ts/;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: "list",
  timeout: 60_000,
  // The first request to each route compiles it in `next dev`.
  expect: { timeout: 15_000 },
  use: {
    baseURL: webUrl,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    {
      name: "landing",
      testMatch: landingSpec,
      use: { ...devices["Desktop Chrome"], viewport: desktop.viewport },
    },
    {
      name: "mobile",
      dependencies: ["setup"],
      testIgnore: [lifecycleSpec, landingSpec],
      use: mobile,
    },
    {
      name: "desktop",
      dependencies: ["setup"],
      testIgnore: [lifecycleSpec, landingSpec],
      use: desktop,
    },
    // RES-04 cancels and records outcomes on the shared booking mock, which
    // would change the status counts the other specs expect: it runs after
    // them.
    {
      name: "mobile-lifecycle",
      dependencies: ["mobile", "desktop"],
      testMatch: lifecycleSpec,
      use: mobile,
    },
    {
      name: "desktop-lifecycle",
      dependencies: ["mobile", "desktop"],
      testMatch: lifecycleSpec,
      use: desktop,
    },
  ],
  webServer: [
    {
      // node directly, not through pnpm: one process to stop on Windows.
      command: "node scripts/mock-api.mjs",
      url: "http://127.0.0.1:3101/api/v1/public/businesses/demo-barber/services",
      reuseExistingServer: false,
      timeout: 30_000,
      // The mock login checks Origin strictly (IAM-03).
      env: { PUBLIC_ORIGIN: webUrl },
    },
    {
      command: `node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port ${webPort}`,
      url: `${webUrl}/login`,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        API_BASE_URL: "http://127.0.0.1:3101",
        OPE_01_MOCK_AGENDA: "1",
        OPE_02_MOCK_BOOKINGS: "1",
        OPE_04_MOCK_CUSTOMERS: "1",
        CFG_06_MOCK_WHATSAPP: "1",
        ACC_01_MOCK_SESSION: "1",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
