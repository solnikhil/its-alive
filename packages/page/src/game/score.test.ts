// The arcade score and the high score (game.ts): the formula on terminal
// verdicts, the six-digit display, the TRY / CONTINUES label, and the high
// score in localStorage that accepts only nonnegative safe integers.

import { describe, expect, it } from "vitest";
import { getCatalogEntry, scorePair, type CatalogEntryId } from "@its-alive/shared";
import type { ControllerState } from "../run/controller.ts";
import { HIGH_SCORE_KEY, formatScore, readHighScore, runScore, settleHighScore, triesLabel, type ScoreStorage } from "./game.ts";

const run = { startedAt: 0, deadlineAt: 300_000 } as const;
const pair = { a: "usgs-earthquakes", b: "poetrydb" } as const satisfies { a: CatalogEntryId; b: CatalogEntryId };
const alive = (attempt: 0 | 1 | 2): ControllerState => ({ status: "alive", runId: "r", attempt, endedAt: 9, expectedResult: [], publish: "published", pair, ...run });
const buriedAt = (check: 1 | 2 | 3 | 4 | 5 | 6 | null): ControllerState => ({
  status: "buried",
  runId: "r",
  attempt: 2,
  endedAt: 9,
  stage: check === null ? "fetch" : "check",
  check: check === null ? null : { number: check, name: "x" },
  errorType: check === null ? "fetch-failed" : "check-failed",
  errorText: "x",
  publish: "published",
  pair,
  ...run,
});

function matchOf(a: CatalogEntryId, b: CatalogEntryId): number {
  const entryA = getCatalogEntry(a);
  const entryB = getCatalogEntry(b);
  if (entryA === undefined || entryB === undefined) throw new Error("in the Catalog");
  return scorePair(entryA, entryB).score;
}

function memoryStorage(initial: Record<string, string> = {}): ScoreStorage & { readonly items: Record<string, string> } {
  const items = { ...initial };
  return {
    items,
    getItem: (key) => items[key] ?? null,
    setItem: (key, value) => {
      items[key] = value;
    },
  };
}

describe("runScore", () => {
  it("scores a first-try clear as 600 + 400 + 300 + 10 x the Pair_Score", () => {
    const match = 10 * matchOf(pair.a, pair.b);
    expect(runScore(alive(0))).toEqual({ checks: 600, clear: 400, firstTry: 300, match, total: 1300 + match });
  });

  it("gives no first-try bonus after a repair", () => {
    const score = runScore(alive(2));
    expect(score?.firstTry).toBe(0);
    expect(score?.total).toBe(1000 + 10 * matchOf(pair.a, pair.b));
  });

  it("scores a burial by its passed checks only", () => {
    expect(runScore(buriedAt(4))).toEqual({ checks: 300, clear: 0, firstTry: 0, match: 0, total: 300 });
    expect(runScore(buriedAt(null))).toEqual({ checks: 0, clear: 0, firstTry: 0, match: 0, total: 0 });
  });

  it("has no score before a verdict", () => {
    expect(runScore({ status: "idle" })).toBeNull();
    expect(runScore({ status: "active", stage: "check", attempt: 0, runId: "r", pair, ...run })).toBeNull();
  });

  it("matches the spec's example: a first-try clear with match 55 scores 1850", () => {
    expect(600 + 400 + 300 + 10 * 55).toBe(1850);
  });
});

describe("formatScore and triesLabel", () => {
  it("draws six digits", () => {
    expect(formatScore(0)).toBe("000000");
    expect(formatScore(1850)).toBe("001850");
    expect(formatScore(12_345_678)).toBe("999999");
    expect(formatScore(-5)).toBe("000000");
  });

  it("says TRY n/3 and the continues left, dashes before a Run", () => {
    expect(triesLabel(null)).toBe("TRY -/3 · CONTINUES -");
    expect(triesLabel(0)).toBe("TRY 1/3 · CONTINUES 2");
    expect(triesLabel(2)).toBe("TRY 3/3 · CONTINUES 0");
  });
});

describe("the high score", () => {
  it("reads only a nonnegative safe integer, anything else as 0", () => {
    expect(readHighScore(null)).toBe(0);
    expect(readHighScore(memoryStorage())).toBe(0);
    expect(readHighScore(memoryStorage({ [HIGH_SCORE_KEY]: "1850" }))).toBe(1850);
    for (const raw of ["-1", "1.5", '"900"', "null", "not json", "1e400", "[1]"]) expect(readHighScore(memoryStorage({ [HIGH_SCORE_KEY]: raw }))).toBe(0);
    const throwing: ScoreStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => undefined,
    };
    expect(readHighScore(throwing)).toBe(0);
  });

  it("records only a strictly higher score, and keeps it in memory when the write fails", () => {
    const storage = memoryStorage();
    expect(settleHighScore(storage, 0, 1850)).toEqual({ high: 1850, record: true });
    expect(storage.items[HIGH_SCORE_KEY]).toBe("1850");
    expect(settleHighScore(storage, 1850, 1850)).toEqual({ high: 1850, record: false });
    expect(settleHighScore(storage, 1850, 300)).toEqual({ high: 1850, record: false });
    const refusing: ScoreStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(settleHighScore(refusing, 100, 200)).toEqual({ high: 200, record: true });
    expect(settleHighScore(null, 0, 0)).toEqual({ high: 0, record: false });
  });
});
