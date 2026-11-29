import { describe, expect, it } from "vitest";

import { CATALOG, getCatalogEntry } from "./catalog/entries.ts";
import {
  PAIR_SCORE_MAX_RAW,
  PAIR_SCORE_MIN_RAW,
  PAIR_SCORE_WEIGHTS,
  explainPairScore,
  pairScoreTerms,
  scorePair,
} from "./pair-score.ts";
import type { PairScoreInput } from "./pair-score.ts";
import type { CatalogEntry } from "./types.ts";

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`no catalog entry ${id}`);
  return found;
}

const noTags: PairScoreInput = { dataTypeTags: [], moodTags: [], joinTags: [] };

describe("weights (R5.3–R5.6)", () => {
  it("keep every reachable unclamped score inside [0, 100], so clamping never hides a term", () => {
    expect(PAIR_SCORE_MIN_RAW).toBeGreaterThanOrEqual(0);
    expect(PAIR_SCORE_MAX_RAW).toBeLessThanOrEqual(100);
    expect(PAIR_SCORE_WEIGHTS.perSharedJoinTag).toBeGreaterThan(0);
    expect(PAIR_SCORE_WEIGHTS.moodContrast).toBeGreaterThan(0);
    expect(PAIR_SCORE_WEIGHTS.bothPlainText).toBeLessThan(0);
  });
});

describe("scorePair on catalog pairs", () => {
  it("scores USGS Earthquakes + Open-Meteo highest: shared place and time, ominous meets cute", () => {
    const result = explainPairScore(entry("usgs-earthquakes"), entry("open-meteo"));
    expect(result.terms.sharedJoinTags).toEqual(["place", "time"]);
    expect(result.terms.contrastingMoods).toEqual([["cute"], ["ominous"]]);
    expect(result.score).toBe(PAIR_SCORE_MAX_RAW);
    expect(result.reason).toBe("Both APIs carry place and time data, so the lab can line one up against the other.");
  });

  it("scores Cat Facts + JokeAPI low: both plain text, no join, moods do not clash", () => {
    const result = explainPairScore(entry("cat-facts"), entry("jokeapi"));
    expect(result.terms).toMatchObject({ sharedJoinTags: [], contrastingMoods: null, bothPlainText: true });
    expect(result.score).toBe(PAIR_SCORE_MIN_RAW);
    expect(result.reason).toBe(
      "Both APIs are plain text with no shared place or time and no clash of moods, so there is little to stitch together.",
    );
  });

  it("names the mood contrast when it is the only raising term", () => {
    const result = scorePair(entry("poetrydb"), entry("dog-ceo"));
    expect(result.score).toBe(PAIR_SCORE_WEIGHTS.base + PAIR_SCORE_WEIGHTS.moodContrast);
    expect(result.reason).toBe("Cute and absurd meet ominous, and that clash of moods gives the creature its spark.");
  });

  it("names a single shared join tag", () => {
    expect(scorePair(entry("frankfurter"), entry("met-museum")).reason).toBe(
      "Both APIs carry time data, so the lab can line one up against the other.",
    );
  });

  it("gives the same score and reason in either order for every catalog pair (R5.2)", () => {
    for (const a of CATALOG) {
      for (const b of CATALOG) expect(scorePair(a, b), `${a.id}+${b.id}`).toEqual(scorePair(b, a));
    }
  });

  it("returns integers from 0 to 100 for every catalog pair (R5.3)", () => {
    for (const a of CATALOG) {
      for (const b of CATALOG) {
        const { score } = scorePair(a, b);
        expect(Number.isInteger(score) && score >= 0 && score <= 100, `${a.id}+${b.id}`).toBe(true);
      }
    }
  });
});

describe("totality (R5.3)", () => {
  it("scores the same entry twice without contrast", () => {
    const result = explainPairScore(entry("noaa-tides"), entry("noaa-tides"));
    expect(result.terms.contrastingMoods).toBeNull();
    expect(result.terms.sharedJoinTags).toEqual(["place", "time"]);
  });

  it("scores two entries with no tags at the base with the no-link reason", () => {
    expect(scorePair(noTags, noTags)).toEqual({
      score: PAIR_SCORE_WEIGHTS.base,
      reason: "These APIs share no place or time and their moods do not clash, so the creature must find its own link.",
    });
  });

  it("treats malformed or throwing tag fields as no tags", () => {
    const hostile = {
      get dataTypeTags(): never {
        throw new Error("boom");
      },
      moodTags: "cute",
      joinTags: [null, "place", 7, "nowhere"],
    } as unknown as PairScoreInput;
    const terms = pairScoreTerms(hostile, entry("open-meteo"));
    expect(terms).toMatchObject({ sharedJoinTags: ["place"], contrastingMoods: null, bothPlainText: false });
    expect(() => scorePair(null as unknown as PairScoreInput, undefined as unknown as PairScoreInput)).not.toThrow();
  });

  it("ignores duplicate tags", () => {
    const doubled: PairScoreInput = { dataTypeTags: [], moodTags: ["cute", "cute"], joinTags: ["time", "time"] };
    const other: PairScoreInput = { dataTypeTags: [], moodTags: ["ominous"], joinTags: ["time"] };
    expect(pairScoreTerms(doubled, other)).toMatchObject({ join: PAIR_SCORE_WEIGHTS.perSharedJoinTag, sharedJoinTags: ["time"] });
  });
});
