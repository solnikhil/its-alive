// The Quota_Guard's claim inside workerd against the local D1 (task 17.2).
// The same cases run in Node in quota.test.ts.

import { describe } from "vitest";
import { defineQuotaCases } from "../test/cases/quota-cases.ts";
import { runtimeHarness } from "../test/runtime-harness.ts";

describe("Quota_Guard claims (workerd, local D1)", () => {
  defineQuotaCases(runtimeHarness);
});
