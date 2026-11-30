// POST /api/generate inside workerd against the local D1 (task 18.3). The
// same cases run in Node in generate.test.ts.

import { describe } from "vitest";
import { defineGenerateCases } from "../test/cases/generate-cases.ts";
import { runtimeHarness } from "../test/runtime-harness.ts";

describe("POST /api/generate (workerd, local D1)", () => {
  defineGenerateCases(runtimeHarness);
});
