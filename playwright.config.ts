// Playwright: the browser suites (task 19.4 onward) on Chromium, WebKit and
// Firefox, against a local build served by the real Cloudflare assets
// service.
//
// The webServer builds the app (`npm run build`, which ends with the CSP
// hash check), builds the end-to-end assets directory (the shipped build
// plus the test-only frame host page under /e2e/,
// scripts/build-e2e-assets.ts) and serves it with `wrangler dev --local
// --assets tests/e2e/.assets`. Wrangler's local assets service applies
// _headers exactly as Cloudflare does, so the Locked_Frame arrives with the
// real Frame_Policy and the host page with the real app CSP; nothing is
// stubbed or routed in front of them.
//
// Run: npm run test:e2e   (one engine: npm run test:e2e -- --project=firefox)

import { defineConfig, devices } from "@playwright/test";

const PORT = 8799;
export const E2E_BASE_URL = `http://127.0.0.1:${String(PORT)}`;

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  outputDir: "test-results",
  fullyParallel: false,
  workers: 1,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  // The watchdog spec waits the real 10 s.
  timeout: 45_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: E2E_BASE_URL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
  webServer: {
    command: `npm run build && node scripts/build-e2e-assets.ts && npx wrangler dev --local --assets tests/e2e/.assets --ip 127.0.0.1 --port ${String(PORT)} --show-interactive-dev-session=false`,
    url: `${E2E_BASE_URL}/e2e/`,
    reuseExistingServer: process.env.CI === undefined,
    timeout: 240_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
