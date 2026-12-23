import { defineConfig, devices } from "@playwright/test";

// Every journey starts its own GitHub stand-in and its own `onebudgetspec-ui serve`, each on a
// port the system chooses, so two checkouts on one host never answer each other's browser.
// The scale journeys time pages and read a server's memory, so they run alone, after the rest.
const linux = process.platform === "linux";

export default defineConfig({
  testDir: "./tests",
  globalSetup: "./support/global-setup.ts",
  forbidOnly: true,
  retries: 0,
  fullyParallel: false,
  reporter: [["line"]],
  timeout: 120_000,
  use: { trace: "retain-on-failure", timezoneId: "UTC", locale: "en-US" },
  outputDir: "test-results",
  projects: linux
    ? [
        {
          name: "desktop",
          testIgnore: [/phone/, /scale/, /requests/],
          use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
        },
        { name: "phone", testMatch: /phone/, use: { ...devices["Pixel 7"] } },
        {
          name: "measured",
          testMatch: [/scale/, /requests/],
          dependencies: ["desktop", "phone"],
          use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
        },
      ]
    : // The journeys double GitHub behind the real `gh` and read a server's memory from /proc,
      // as the Linux CI job does; elsewhere the binary is held to serving its page and API.
      [{ name: "portable", testMatch: /portable/, use: { ...devices["Desktop Chrome"] } }],
});
