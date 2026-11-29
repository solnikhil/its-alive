// The WorkerHarness of the Node `worker` project: a fresh in-memory
// node:sqlite D1 with migrations/ applied for every Lab, and an
// ExecutionContext whose waitUntil work the test awaits.

import type { WorkerHarness } from "./cases/lab.ts";
import { nodeExecutionContext, nodeTestEnv } from "./node-env.ts";
import { migratedNodeD1 } from "./node-d1.ts";

export const nodeHarness: WorkerHarness = {
  env: async () => nodeTestEnv({ DB: await migratedNodeD1() }),
  executionContext: () => nodeExecutionContext(),
  settle: async (context) => {
    await Promise.all((context as ReturnType<typeof nodeExecutionContext>).pending);
  },
};
