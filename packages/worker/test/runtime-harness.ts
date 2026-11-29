// The WorkerHarness of the `worker-runtime` project: the local D1 inside
// workerd (migrations applied by apply-migrations.ts), emptied for every
// Lab, and the plugin's ExecutionContext.

import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { WorkerHarness } from "./cases/lab.ts";
import { clearTables } from "./d1.ts";

export const runtimeHarness: WorkerHarness = {
  env: async () => {
    await clearTables(env.DB);
    return env;
  },
  executionContext: () => createExecutionContext(),
  settle: (context) => waitOnExecutionContext(context),
};
