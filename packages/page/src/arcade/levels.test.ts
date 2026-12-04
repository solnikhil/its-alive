// The arcade's levels (levels.ts): which level a Run is on, which levels
// the visitor may go back to, and the result's heading.

import { describe, expect, it } from "vitest";
import type { ControllerState } from "../run/controller.ts";
import { FIRST_VISITS, LEVEL_INFO, LEVEL_ORDER, RESULT_DELAY_MS, RESULT_DELAY_SHORT_MS, canVisit, resultDelayMs, resultTitle, runLevel } from "./levels.ts";

const run = { pair: { a: "usgs-earthquakes", b: "poetrydb" }, startedAt: 0, deadlineAt: 300_000 } as const;
const active = (stage: "fetch" | "generate" | "parse" | "run" | "check" | "repair"): ControllerState => ({ status: "active", stage, attempt: stage === "repair" ? 1 : 0, runId: "r", ...run });
const alive: ControllerState = { status: "alive", runId: "r", attempt: 0, endedAt: 9, expectedResult: [], publish: "published", ...run };
const buried: ControllerState = { status: "buried", runId: null, attempt: 0, endedAt: 9, stage: "fetch", check: null, errorType: "fetch-failed", errorText: "x", publish: "none", ...run };

describe("runLevel", () => {
  it("has no level before a Run", () => {
    expect(runLevel({ status: "idle" })).toBeNull();
  });

  it("is LEVEL 2 while the Run fetches, writes, parses or repairs, and LEVEL 3 while the creature runs and is checked", () => {
    expect((["fetch", "generate", "parse", "repair"] as const).map((stage) => runLevel(active(stage)))).toEqual(["table", "table", "table", "table"]);
    expect((["run", "check"] as const).map((stage) => runLevel(active(stage)))).toEqual(["jolt", "jolt"]);
  });

  it("is the result once the Run lives or is buried", () => {
    expect(runLevel(alive)).toBe("result");
    expect(runLevel(buried)).toBe("result");
  });
});

describe("resultDelayMs", () => {
  it("holds the filled HP bar on LEVEL 3 for at least a second after its fill, and keeps the wait short under reduced motion or off LEVEL 3", () => {
    expect(resultDelayMs(true, false)).toBe(RESULT_DELAY_MS);
    // The fill takes 1.4 s (health-bar.tsx HEALTH_FILL_MS; game-ui.test.tsx ties the two).
    expect(RESULT_DELAY_MS - 1_400).toBeGreaterThanOrEqual(1_000);
    expect(resultDelayMs(true, true)).toBe(RESULT_DELAY_SHORT_MS);
    expect(resultDelayMs(false, false)).toBe(RESULT_DELAY_SHORT_MS);
    expect(RESULT_DELAY_SHORT_MS).toBeGreaterThanOrEqual(1_000);
    expect(RESULT_DELAY_SHORT_MS).toBeLessThan(RESULT_DELAY_MS);
  });
});

describe("canVisit", () => {
  it("always opens the title screen and the Morgue, and the others only once the Run has shown them", () => {
    expect(LEVEL_ORDER.filter((level) => canVisit(level, FIRST_VISITS))).toEqual(["title", "morgue"]);
    expect(LEVEL_ORDER.filter((level) => canVisit(level, new Set(["table", "result"])))).toEqual(["title", "morgue", "table", "result"]);
  });
});

describe("the words", () => {
  it("heads the result STAGE CLEAR or GAME OVER", () => {
    expect(resultTitle(alive)).toBe("Stage clear");
    expect(resultTitle(buried)).toBe("Game over");
    expect(resultTitle({ status: "idle" })).toBe("Result");
  });

  it("numbers the three levels and names the Morgue, the operating table and the jolt", () => {
    expect(LEVEL_ORDER.map((level) => `${LEVEL_INFO[level].kicker}: ${LEVEL_INFO[level].title}`)).toEqual([
      "Insert coin: IT'S ALIVE!",
      "Level 1: The Morgue",
      "Level 2: The operating table",
      "Level 3: The jolt",
      "Result: Result",
    ]);
  });

  it("marks the levels on the HUD as TITLE · 1 · 2 · 3 · RESULT", () => {
    expect(LEVEL_ORDER.map((level) => LEVEL_INFO[level].marker)).toEqual(["Title", "1", "2", "3", "Result"]);
  });
});
