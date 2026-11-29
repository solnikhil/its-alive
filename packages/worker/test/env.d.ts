// Types of the bindings the `worker-runtime` Vitest project provides: the
// Worker's own (WorkerEnv, from wrangler.toml) plus the test-only migration
// list that vitest.config.ts reads with readD1Migrations().

import type { D1Migration } from "cloudflare:test";
import type { WorkerEnv } from "../src/env.ts";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      readonly TEST_MIGRATIONS: D1Migration[];
    }
  }
}
