import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";
import { TEST_IP_SALT } from "./packages/worker/test/test-salt.ts";

// One Vitest run covers every workspace. Unit tests are `*.test.ts(x)` and
// property tests are `*.prop.test.ts`, co-located with the code they test;
// `npm run test:props` selects only the latter. Playwright browser tests are
// `*.spec.ts` and are never collected here.
//
// Page tests come in two projects: `page` runs `*.test.ts` in Node (the
// session, engine, frame host and replay over the real frame runtime), and
// `page-dom` runs the component tests, `*.test.tsx`, in happy-dom with
// @testing-library/react and @testing-library/user-event (tasks 25.2, 26.3).
//
// Worker tests come in two projects:
// - `worker`: Worker modules in Node: pure logic, and the handlers through
//   the router against packages/worker/test/node-d1.ts (a D1Database over
//   node:sqlite with migrations/ applied) with an injected upstream fetch.
//   Also the adapter's own tests in packages/worker/test/.
// - `worker-runtime`: `*.runtime.test.ts`, run inside workerd by
//   @cloudflare/vitest-plugin with the bindings from the root wrangler.toml
//   (task 10.5). The local D1 gets migrations/ applied by
//   packages/worker/test/apply-migrations.ts. Bindings that differ from
//   production are test-only: an obvious IP_SALT test value (never a real
//   secret; OPENROUTER_API_KEY is not bound at all) and a fixture assets
//   directory, so the tests do not depend on a Page build.
//   `npm run test:worker-runtime` runs this project alone.

const root = import.meta.dirname;
const WORKER_RUNTIME_TESTS = "packages/worker/src/**/*.runtime.test.ts";

export default defineConfig({
  test: {
    // Fails the whole run with one message on a Node older than .nvmrc.
    globalSetup: ["./scripts/vitest-node-guard.ts"],
    projects: [
      { test: { name: "shared", include: ["packages/shared/src/**/*.test.ts"], environment: "node" } },
      { test: { name: "frame", include: ["packages/frame/src/**/*.test.ts"], environment: "node" } },
      {
        test: {
          name: "worker",
          include: ["packages/worker/src/**/*.test.ts", "packages/worker/test/**/*.test.ts"],
          exclude: [...configDefaults.exclude, WORKER_RUNTIME_TESTS],
          environment: "node",
        },
      },
      {
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: path.join(root, "wrangler.toml") },
            miniflare: {
              bindings: {
                IP_SALT: TEST_IP_SALT,
                TEST_MIGRATIONS: await readD1Migrations(path.join(root, "migrations")),
              },
              assets: { directory: path.join(root, "packages/worker/test/assets"), binding: "ASSETS" },
            },
          })),
        ],
        test: {
          name: "worker-runtime",
          include: [WORKER_RUNTIME_TESTS],
          setupFiles: ["./packages/worker/test/apply-migrations.ts"],
        },
      },
      { test: { name: "page", include: ["packages/page/src/**/*.test.ts"], environment: "node" } },
      {
        test: {
          name: "page-dom",
          include: ["packages/page/src/**/*.test.tsx"],
          environment: "happy-dom",
          setupFiles: ["./packages/page/src/testing/dom-setup.ts"],
        },
      },
      { test: { name: "tools", include: ["tools/**/*.test.ts"], environment: "node" } },
      { test: { name: "scripts", include: ["scripts/**/*.test.ts"], environment: "node" } },
    ],
  },
});
