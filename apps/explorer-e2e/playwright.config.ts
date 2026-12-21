import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// The explorer's production bundle, served the way a static host serves it. Each run picks
// its own port so two checkouts on one host never answer each other's browser. The runner
// chooses it and its workers, which load this file again, inherit it through the environment.
process.env.EXPLORER_E2E_PORT ??= String(4600 + (process.pid % 300));
const port = Number(process.env.EXPLORER_E2E_PORT);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error(
    `EXPLORER_E2E_PORT must be a port number from 1024 to 65535, got '${process.env.EXPLORER_E2E_PORT}'; unset it to let the run choose one`,
  );
}
const explorer = fileURLToPath(new URL("../explorer", import.meta.url));

export default defineConfig({
  testDir: "./tests",
  forbidOnly: true,
  retries: 0,
  reporter: [["line"]],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  outputDir: "test-results",
  webServer: {
    command: `bunx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: explorer,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
