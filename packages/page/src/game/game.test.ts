// The arcade layer's pure helpers (game restyle): the health bar's six
// segments for every kind of Run end, the level and revive words, and the
// rank letters over the real Pair_Scorer.

import { describe, expect, it } from "vitest";
import { ALIVE_CHECK_NAMES, CATALOG, scorePair } from "@its-alive/shared";
import type { ControllerState } from "../run/controller.ts";
import { attemptLabel, describeHealth, failedName, healthBar, rankOf, reviveLabel, reviveTitle } from "./game.ts";

const clock = { pair: { a: "usgs-earthquakes", b: "poetrydb" }, startedAt: 0, deadlineAt: 300_000 } as const;
const segments = (state: ControllerState): string[] => healthBar(state).segments.map((segment) => segment.status);

describe("healthBar", () => {
  it("is empty before a Run and while the creature is being made", () => {
    expect(segments({ status: "idle" })).toEqual(Array(6).fill("empty"));
    expect(healthBar({ status: "active", stage: "generate", attempt: 0, runId: "r", ...clock }).status).toBe("waiting");
    expect(segments({ status: "active", stage: "run", attempt: 1, runId: "r", ...clock })).toEqual(Array(6).fill("empty"));
  });

  it("charges every segment while the checks run", () => {
    const bar = healthBar({ status: "active", stage: "check", attempt: 0, runId: "r", ...clock });
    expect(bar.status).toBe("charging");
    expect(bar.segments.map((segment) => segment.status)).toEqual(Array(6).fill("charging"));
  });

  it("fills all six on ALIVE, in check order with the shared names", () => {
    const bar = healthBar({ status: "alive", runId: "r", attempt: 2, endedAt: 9, expectedResult: [], publish: "published", ...clock });
    expect(bar).toMatchObject({ status: "full", passed: 6, failedCheck: null });
    expect(bar.segments.map((segment) => [segment.check, segment.name, segment.status])).toEqual(([1, 2, 3, 4, 5, 6] as const).map((n) => [n, ALIVE_CHECK_NAMES[n], "full"]));
    expect(describeHealth(bar)).toBe("6 / 6 checks: full health");
  });

  it.each([1, 2, 3, 4, 5, 6] as const)("flatlines at check %i, with the checks before it still full", (failed) => {
    const bar = healthBar({ status: "buried", runId: "r", attempt: 2, endedAt: 9, stage: "check", check: { number: failed, name: ALIVE_CHECK_NAMES[failed] }, errorType: "check-failed", errorText: "x", publish: "sending", ...clock });
    expect(bar).toMatchObject({ status: "flatline", passed: failed - 1, failedCheck: failed });
    expect(bar.segments.map((segment) => segment.status)).toEqual([1, 2, 3, 4, 5, 6].map((n) => (n < failed ? "full" : n === failed ? "flatline" : "dead")));
    expect(describeHealth(bar)).toBe(`Flatlined at check ${String(failed)}: ${ALIVE_CHECK_NAMES[failed]}`);
  });

  it("flatlines the whole bar for a burial before the checks", () => {
    const bar = healthBar({ status: "buried", runId: null, attempt: 0, endedAt: 9, stage: "fetch", check: null, errorType: "out-of-quota", errorText: "x", publish: "none", ...clock });
    expect(bar).toMatchObject({ status: "flatline", passed: 0, failedCheck: null });
    expect(bar.segments.map((segment) => segment.status)).toEqual(Array(6).fill("dead"));
    expect(describeHealth(bar)).toBe("Flatlined before the checks");
  });
});

describe("levels and revives", () => {
  it("numbers the three Attempts as levels", () => {
    expect([0, 1, 2].map(attemptLabel)).toEqual(["ATTEMPT 1 OF 3", "ATTEMPT 2 OF 3", "ATTEMPT 3 OF 3"]);
  });

  it("labels a repair as a REVIVE and keeps the failed check's name", () => {
    expect(reviveLabel({ attempt: 1 })).toBe("REVIVE 1");
    expect(failedName({ kind: "check", check: 4 })).toBe(ALIVE_CHECK_NAMES[4]);
    expect(failedName({ kind: "format", check: null })).toBe("format");
    expect(failedName({ kind: "parse", check: null })).toBe("parse check");
  });

  it("titles a repair Attempt REVIVE n · WHAT FAILED", () => {
    expect(reviveTitle({ attempt: 1, kind: "parse", check: null })).toBe("REVIVE 1 · PARSE CHECK");
    expect(reviveTitle({ attempt: 2, kind: "check", check: 4 })).toBe("REVIVE 2 · BUTTON DOES SOMETHING");
  });
});

describe("rankOf", () => {
  it("gives S to D at the floors and never anything else", () => {
    expect([100, 85, 84, 70, 69, 55, 54, 40, 39, 0].map(rankOf)).toEqual(["S", "S", "A", "A", "B", "B", "C", "C", "D", "D"]);
  });

  it("uses every letter over the real Catalog's pairs", () => {
    const ranks = new Set<string>();
    for (const a of CATALOG) for (const b of CATALOG) if (a.id !== b.id) ranks.add(rankOf(scorePair(a, b).score));
    expect([...ranks].sort()).toEqual(["A", "B", "C", "D", "S"]);
  });
});
