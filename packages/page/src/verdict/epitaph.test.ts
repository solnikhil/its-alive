// The Tombstone's and the HUD's words for a burial (design review, round 2).

import { describe, expect, it } from "vitest";
import { STAGES } from "@its-alive/shared";
import type { BuriedState } from "../run/controller.ts";
import { STAGE_EPITAPHS, describeBurial, pairName, whatFailed } from "./epitaph.ts";

function buried(overrides: Partial<BuriedState>): BuriedState {
  return {
    status: "buried",
    runId: "run-1",
    attempt: 0,
    endedAt: 9,
    stage: "fetch",
    check: null,
    errorType: "fetch-failed",
    errorText: "B (quotable): HTTP 530 <none>",
    publish: "sending",
    pair: { a: "usgs-earthquakes", b: "quotable" },
    startedAt: 0,
    deadlineAt: 300_000,
    ...overrides,
  };
}

describe("the epitaphs", () => {
  it("has one for every Stage, none of them the system's Stage name alone", () => {
    for (const stage of STAGES) {
      expect(STAGE_EPITAPHS[stage]).toMatch(/^Died /);
      expect(STAGE_EPITAPHS[stage]).not.toBe(stage);
    }
    expect(STAGE_EPITAPHS.fetch).toBe("Died exhuming the data");
    expect(STAGE_EPITAPHS.generate).toBe("Died while the creature was being written");
    expect(STAGE_EPITAPHS.check).toBe("Died on the six checks");
  });

  it("puts the epitaph and the failed check in the HUD's line", () => {
    expect(describeBurial({ stage: "fetch", check: null })).toBe("Died exhuming the data.");
    expect(describeBurial({ stage: "check", check: { number: 4, name: "button does something" } })).toBe("Died on the six checks: check 4, button does something.");
  });

  it("names the pair by the Deck's card names", () => {
    expect(pairName({ a: "quotable", b: "usgs-earthquakes" })).toBe("Quotable + USGS Earthquakes");
  });
});

describe("whatFailed", () => {
  it("names the input that did not answer, or both", () => {
    expect(whatFailed(buried({}))).toBe("Card B, Quotable, did not answer, so there was nothing to stitch.");
    expect(whatFailed(buried({ errorText: "A (usgs-earthquakes): fetch failed: timeout" }))).toBe("Card A, USGS Earthquakes, did not answer, so there was nothing to stitch.");
    expect(whatFailed(buried({ pair: { a: "spacex", b: "quotable" }, errorText: "A (spacex): HTTP 404\nB (quotable): HTTP 530 <none>" }))).toBe(
      "Neither card answered: SpaceX and Quotable were both silent, so there was nothing to stitch.",
    );
    expect(whatFailed(buried({ errorText: "the Server said no" }))).toBe("An API did not answer, so there was nothing to stitch.");
  });

  it("says which check failed and why, in plain words", () => {
    expect(whatFailed(buried({ stage: "check", check: { number: 3, name: "both inputs matter" }, errorType: "check-failed" }))).toBe("Check 3 (both inputs matter) failed: changing one input's data changed nothing it showed.");
    expect(whatFailed(buried({ stage: "check", check: { number: 5, name: "no faults" }, errorType: "thrown" }))).toBe("Check 5 (no faults) failed: it hit a fault: the creature threw an error.");
  });

  it("falls back to the cause of death for a burial with no check", () => {
    expect(whatFailed(buried({ stage: "generate", errorType: "generation-timeout", errorText: "no tokens for 20 s" }))).toBe("The model fell silent.");
    expect(whatFailed(buried({ stage: "parse", errorType: "syntax", errorText: "Unexpected token" }))).toBe("The creature's code would not parse.");
  });
});
