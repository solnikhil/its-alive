// The operating table's steps and seam (lab-bench.tsx), from each
// controller state.

import { describe, expect, it } from "vitest";
import type { ControllerState } from "./controller.ts";
import { BENCH_STEPS, benchSteps, focusStep, inputState, reviveFlashLabel, seamOf } from "./lab-bench.tsx";

const run = { pair: { a: "usgs-earthquakes", b: "poetrydb" }, startedAt: 0, deadlineAt: 300_000 } as const;
const statuses = (state: ControllerState): string[] => benchSteps(state).map((step) => step.status);

describe("benchSteps", () => {
  it("has the five steps in Run order", () => {
    expect(BENCH_STEPS.map((step) => step.key)).toEqual(["fetch", "generate", "parse", "run", "check"]);
  });

  it("waits on every step before a Run and marks every step done once it lives", () => {
    expect(statuses({ status: "idle" })).toEqual(["waiting", "waiting", "waiting", "waiting", "waiting"]);
    expect(statuses({ status: "alive", runId: "r", attempt: 0, endedAt: 1, expectedResult: [], publish: "sending", ...run })).toEqual(["done", "done", "done", "done", "done"]);
  });

  it("marks the steps before the current Stage done and the current one current", () => {
    expect(statuses({ status: "active", stage: "parse", attempt: 0, runId: "r", ...run })).toEqual(["done", "done", "current", "waiting", "waiting"]);
    expect(statuses({ status: "active", stage: "fetch", attempt: 0, runId: null, ...run })).toEqual(["current", "waiting", "waiting", "waiting", "waiting"]);
  });

  it("lights the writing step for a repair", () => {
    expect(statuses({ status: "active", stage: "repair", attempt: 1, runId: "r", ...run })).toEqual(["done", "current", "waiting", "waiting", "waiting"]);
  });

  it("marks the Stage a Run was buried at failed", () => {
    const buried: ControllerState = { status: "buried", runId: "r", attempt: 2, endedAt: 9, stage: "check", check: { number: 4, name: "button does something" }, errorType: "check-failed", errorText: "x", publish: "sending", ...run };
    expect(statuses(buried)).toEqual(["done", "done", "done", "done", "failed"]);
    expect(statuses({ ...buried, stage: "fetch", check: null, errorType: "out-of-quota" })).toEqual(["failed", "waiting", "waiting", "waiting", "waiting"]);
  });
});

describe("focusStep (what a phone shows alone)", () => {
  it("is the current or failed step, the last once all are done, and the first before a Run", () => {
    expect(focusStep(benchSteps({ status: "active", stage: "parse", attempt: 0, runId: "r", ...run }))).toBe(2);
    expect(focusStep(benchSteps({ status: "buried", runId: null, attempt: 0, endedAt: 1, stage: "fetch", check: null, errorType: "fetch-failed", errorText: "x", publish: "none", ...run }))).toBe(0);
    expect(focusStep(benchSteps({ status: "alive", runId: "r", attempt: 0, endedAt: 1, expectedResult: [], publish: "none", ...run }))).toBe(4);
    expect(focusStep(benchSteps({ status: "idle" }))).toBe(0);
  });

  it("marks the meter FETCH · WRITE · PARSE · JOLT · CHECK", () => {
    expect(BENCH_STEPS.map((step) => step.label)).toEqual(["Fetch", "Write", "Parse", "Jolt", "Check"]);
  });
});

describe("inputState and reviveFlashLabel", () => {
  it("says FETCHING until the Server answers, then LIVE, FOSSIL or FAILED", () => {
    const base = { slot: "A", entryId: "usgs-earthquakes", name: "USGS Earthquakes", at: "2026-12-01T09:30:00.000Z", errorText: null, creditLine: { text: "x" } } as const;
    expect(inputState(undefined)).toBe("Fetching");
    expect(inputState({ ...base, source: "live" })).toBe("Live");
    expect(inputState({ ...base, source: "fossil" })).toBe("Fossil");
    expect(inputState({ ...base, source: "failed" })).toBe("Failed");
  });

  it("says CONTINUE USED · REVIVE n for a repair", () => {
    expect(reviveFlashLabel({ attempt: 2 })).toBe("Continue used · Revive 2");
  });
});

describe("seamOf", () => {
  it("is empty, stitching, alive or torn with the Run", () => {
    expect(seamOf({ status: "idle" })).toBe("empty");
    expect(seamOf({ status: "active", stage: "generate", attempt: 0, runId: "r", ...run })).toBe("stitching");
    expect(seamOf({ status: "alive", runId: "r", attempt: 0, endedAt: 1, expectedResult: [], publish: "none", ...run })).toBe("alive");
    expect(seamOf({ status: "buried", runId: null, attempt: 0, endedAt: 1, stage: "fetch", check: null, errorType: "out-of-quota", errorText: "x", publish: "none", ...run })).toBe("torn");
  });
});
