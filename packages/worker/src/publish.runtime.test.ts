// POST /api/publish and the abandoned-run sweep inside workerd against the
// local D1 (task 22.4). The same cases run in Node in publish.test.ts.

import { describe } from "vitest";
import { definePublishCases } from "../test/cases/publish-cases.ts";
import { runtimeHarness } from "../test/runtime-harness.ts";

describe("POST /api/publish (workerd, local D1)", () => {
  definePublishCases(runtimeHarness);
});
