import { defineConfig, devices } from "@playwright/test";

// Runs only against an already running landing, without CRM setup or mock APIs.
export default defineConfig({
  testDir: "./landing-e2e",
  outputDir: "./test-results/landing",
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3310",
    reducedMotion: "reduce",
  },
});
