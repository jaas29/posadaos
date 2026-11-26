import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const port = Number(process.env.POSADA_APP_PORT ?? 3100 + Number(process.env.POSADA_SLOT ?? 0));
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    baseURL,
    locale: "es-CR",
    timezoneId: "America/Costa_Rica",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // Production build served on this checkout's slot port against the local stack.
    command: "pnpm build && pnpm start",
    url: `${baseURL}/ingresar`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    // Tests never call the paid model, even when .env.local enables it for local use.
    env: {
      POSADA_AI_PROVIDER: "auto",
      ANTHROPIC_API_KEY: "",
      // Always the fake Cloudbeds; tests can never reach the real one.
      POSADA_CLOUDBEDS_MODE: "fake",
      POSADA_CLOUDBEDS_API_KEY: "cbat_fake_local_only",
      POSADA_CLOUDBEDS_BASE_URL: "http://127.0.0.1:3197/api/v1.3",
    },
  },
});
