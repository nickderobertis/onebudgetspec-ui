import { defineConfig, devices } from "@playwright/test";

// Every journey serves the packed consumer itself (support/serve.ts) on a port the system
// chooses, so two checkouts on one host never answer each other's browser. The scale journey
// times a page, so it runs alone once every other has ended.
export default defineConfig({
  testDir: "./tests",
  globalSetup: "./support/global-setup.ts",
  forbidOnly: true,
  retries: 0,
  fullyParallel: true,
  reporter: [["line"]],
  timeout: 60_000,
  use: { trace: "retain-on-failure", timezoneId: "UTC", locale: "en-US" },
  projects: [
    { name: "chromium", testIgnore: /scale/, use: { ...devices["Desktop Chrome"] } },
    {
      name: "scale",
      testMatch: /scale/,
      dependencies: ["chromium"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  outputDir: process.env.OBS_RESULTS_DIR ?? "test-results",
});
