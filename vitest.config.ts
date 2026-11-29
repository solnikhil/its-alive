import { defineConfig } from "vitest/config";

// One Vitest run covers every workspace. Unit tests are `*.test.ts(x)` and
// property tests are `*.prop.test.ts`, co-located with the code they test;
// `npm run test:props` selects only the latter. Playwright browser tests are
// `*.spec.ts` and are never collected here.
//
// The Worker project is added with wrangler.toml (task 10.1): it runs under
// @cloudflare/vitest-plugin, which reads the Worker's bindings from
// that file. Page/frame DOM environments are added with their first DOM tests.
export default defineConfig({
  test: {
    // Fails the whole run with one message on a Node older than .nvmrc.
    globalSetup: ["./scripts/vitest-node-guard.ts"],
    projects: [
      { test: { name: "shared", include: ["packages/shared/src/**/*.test.ts"], environment: "node" } },
      { test: { name: "frame", include: ["packages/frame/src/**/*.test.ts"], environment: "node" } },
      // Pure Worker modules (prompt builder, prompt import). Tests that need
      // Workers bindings go in the @cloudflare/vitest-plugin project (task 10.1).
      { test: { name: "worker", include: ["packages/worker/src/**/*.test.ts"], environment: "node" } },
      { test: { name: "page", include: ["packages/page/src/**/*.test.{ts,tsx}"], environment: "node" } },
      { test: { name: "tools", include: ["tools/**/*.test.ts"], environment: "node" } },
      { test: { name: "scripts", include: ["scripts/**/*.test.ts"], environment: "node" } },
    ],
  },
});
