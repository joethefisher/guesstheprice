import { defineConfig, devices } from "@playwright/test";
import { LIVE_PORT, NEXT_ORIGIN, liveCommand, nextCommand, nextEnv } from "./e2e/open-house/env.mjs";

/**
 * Open House end-to-end suite (spec multiplayer §11): several browser contexts play a real game
 * against a local `next dev` (FEATURE_OPEN_HOUSE=1, a local Postgres, the in-process dev store)
 * and a local `wrangler dev` of live/ whose HttpDealer calls that Next app's internal deal /
 * results routes. Separate from playwright.config.ts (the mobile smoke suite) on purpose.
 *
 *   OH_E2E_DATABASE_URL  local Postgres with migrations applied and seeded listings
 *                        (scripts/open-house-e2e-seed.ts). Refused unless localhost.
 *
 * Run: npx playwright test -c playwright.open-house.config.ts
 */
export default defineConfig({
  testDir: "./e2e/open-house",
  testMatch: /.*\.e2e\.ts$/,
  timeout: 240_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report/open-house" }]] : "list",
  outputDir: "test-results/open-house",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: NEXT_ORIGIN,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: nextCommand,
      url: `${NEXT_ORIGIN}/open-house`,
      env: nextEnv,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: liveCommand(".wrangler/e2e-state"),
      cwd: "live",
      url: `http://127.0.0.1:${LIVE_PORT}/health`,
      env: { WRANGLER_SEND_METRICS: "false" },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
