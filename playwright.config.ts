import { defineConfig, devices } from "playwright/test";

// End-to-end specs in tests/*.spec.ts against a running app (`npm run dev`, or PLAYWRIGHT_BASE_URL). No webServer here:
// the dev server is started on its own (dev-webpack on this machine), and specs never start the worker.
export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  timeout: 60_000,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000",
    ...devices["iPhone 13"],
    browserName: "chromium",
  },
});
