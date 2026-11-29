// POST /api/run inside workerd against the local D1 (task 11.3). The same
// cases run in Node in run.test.ts.

import { describe } from "vitest";
import { defineRunCases } from "../test/cases/run-cases.ts";
import { runtimeHarness } from "../test/runtime-harness.ts";

describe("POST /api/run (workerd, local D1)", () => {
  defineRunCases(runtimeHarness);
});
