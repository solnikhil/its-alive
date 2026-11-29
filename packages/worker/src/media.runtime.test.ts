// GET /api/media inside workerd against the local D1 (task 12.3). The same
// cases run in Node in media.test.ts.

import { describe } from "vitest";
import { defineMediaCases } from "../test/cases/media-cases.ts";
import { runtimeHarness } from "../test/runtime-harness.ts";

describe("GET /api/media (workerd, local D1)", () => {
  defineMediaCases(runtimeHarness);
});
