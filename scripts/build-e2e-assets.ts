// Builds the end-to-end assets directory, tests/e2e/.assets (task 19.4):
// a copy of the shipped build (packages/page/dist, from `npm run build`)
// plus the test-only frame host page (tests/e2e/host) built by Vite under
// /e2e/. Playwright's webServer runs this, then serves the directory with
// `wrangler dev --local --assets tests/e2e/.assets` (playwright.config.ts).
// Logic and checks: scripts/lib/e2e-assets.ts.
//
// Usage: node scripts/build-e2e-assets.ts

import { join } from "node:path";
import { build } from "vite";
import { E2E_HOST_BASE, E2E_HOST_FOLDER, checkE2eAssets, copyShippedBuild } from "./lib/e2e-assets.ts";

const root = join(import.meta.dirname, "..");
const distDir = join(root, "packages/page/dist");
const outDir = join(root, "tests/e2e/.assets");

try {
  copyShippedBuild(distDir, outDir);
  await build({
    configFile: false,
    root: join(root, "tests/e2e/host"),
    base: E2E_HOST_BASE,
    publicDir: false,
    logLevel: "warn",
    build: {
      outDir: join(outDir, E2E_HOST_FOLDER),
      emptyOutDir: true,
      sourcemap: false,
      // No inline module-preload polyfill: the app CSP runs no inline script.
      modulePreload: { polyfill: false },
    },
  });
  const problems = checkE2eAssets(distDir, outDir);
  if (problems.length > 0) {
    console.error(`build-e2e-assets: ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`build-e2e-assets: wrote ${outDir} (the shipped build plus the host page under ${E2E_HOST_BASE})`);
} catch (error: unknown) {
  console.error(`build-e2e-assets: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
