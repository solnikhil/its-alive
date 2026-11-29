// POST /api/run in Node against the node:sqlite D1 (task 11.3). The same
// cases run inside workerd in run.runtime.test.ts.

import { describe } from "vitest";
import { defineRunCases } from "../test/cases/run-cases.ts";
import { nodeHarness } from "../test/node-harness.ts";

describe("POST /api/run (Node, node:sqlite D1)", () => {
  defineRunCases(nodeHarness);
});
