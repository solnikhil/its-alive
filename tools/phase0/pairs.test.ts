// Task 6.8: the recorded Phase 0 Pairs. The same seed always draws the same
// 10 distinct unordered Pairs of Live_Cards, and a pairs file that does not
// match its own seed is refused.

import { describe, expect, it } from "vitest";

import { getCatalogEntry } from "@its-alive/shared";

import { PHASE0_PAIR_COUNT, PairsFileError, createPairsFile, drawPairs, liveCardIds, parsePairsFile, serializePairsFile, xorshift32 } from "./pairs.ts";

const unordered = (pair: { a: string; b: string }): string => [pair.a, pair.b].sort().join("+");

describe("drawPairs", () => {
  it("draws the same Pairs, in the same order and orientation, from the same seed", () => {
    for (const seed of [1, 7, 20261130, 0xffff_ffff]) {
      expect(drawPairs(seed, liveCardIds())).toEqual(drawPairs(seed, liveCardIds()));
    }
  });

  it("draws 10 distinct unordered Pairs of two different Live_Cards", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const pairs = drawPairs(seed, liveCardIds());
      expect(pairs).toHaveLength(PHASE0_PAIR_COUNT);
      expect(pairs.map((p) => p.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(new Set(pairs.map(unordered)).size).toBe(PHASE0_PAIR_COUNT);
      for (const { a, b } of pairs) {
        expect(a).not.toBe(b);
        expect(getCatalogEntry(a)?.alive).toBe(true);
        expect(getCatalogEntry(b)?.alive).toBe(true);
      }
    }
  });

  it("gives different seeds different draws, reaching every Pair and both orientations", () => {
    const draws = new Set<string>();
    const seen = new Set<string>();
    let flipped = 0;
    const cards = liveCardIds();
    for (let seed = 1; seed <= 300; seed++) {
      const pairs = drawPairs(seed, cards);
      draws.add(JSON.stringify(pairs));
      for (const p of pairs) {
        seen.add(unordered(p));
        if (cards.indexOf(p.a) > cards.indexOf(p.b)) flipped++;
      }
    }
    expect(draws.size).toBe(300);
    expect(seen.size).toBe((cards.length * (cards.length - 1)) / 2);
    expect(flipped).toBeGreaterThan(1000);
    expect(flipped).toBeLessThan(2000);
  });

  it("refuses seeds outside 1..2^32-1 and impossible counts", () => {
    expect(() => drawPairs(0, liveCardIds())).toThrow(RangeError);
    expect(() => drawPairs(2 ** 32, liveCardIds())).toThrow(RangeError);
    expect(() => drawPairs(1.5, liveCardIds())).toThrow(RangeError);
    expect(() => drawPairs(1, ["usgs-earthquakes", "poetrydb"], 2)).toThrow(RangeError);
    expect(() => drawPairs(1, ["poetrydb", "poetrydb"], 1)).toThrow(RangeError);
  });

  it("uses xorshift32 (13, 17, 5)", () => {
    const next = xorshift32(1);
    // Reference values of Marsaglia's xorshift32 from state 1.
    expect([next(), next(), next()]).toEqual([270369, 67634689, 2647435461]);
  });
});

describe("pairs file", () => {
  const file = createPairsFile(424242, new Date("2026-11-30T00:00:00Z"));

  it("round-trips and records the seed, algorithm, Live_Cards and sample source", () => {
    expect(parsePairsFile(serializePairsFile(file))).toEqual(file);
    expect(file).toMatchObject({ version: 1, algorithm: "xorshift32-fisher-yates-v1", seed: 424242, samples: "fossil+second", drawnAt: "2026-11-30T00:00:00.000Z" });
    expect(file.liveCards).toEqual(liveCardIds());
  });

  it("refuses a file whose Pairs its seed does not draw", () => {
    const edited = { ...file, pairs: [{ index: 1, a: file.pairs[0]?.b, b: file.pairs[0]?.a }, ...file.pairs.slice(1)] };
    expect(() => parsePairsFile(JSON.stringify(edited))).toThrow(PairsFileError);
    expect(() => parsePairsFile(JSON.stringify(edited))).toThrow(/does not draw/);
  });

  it("refuses a file drawn from another Live_Card list, algorithm or version", () => {
    expect(() => parsePairsFile(JSON.stringify({ ...file, liveCards: file.liveCards.slice(1) }))).toThrow(/different Live_Card list/);
    expect(() => parsePairsFile(JSON.stringify({ ...file, algorithm: "mulberry32" }))).toThrow(/was drawn with/);
    expect(() => parsePairsFile(JSON.stringify({ ...file, version: 2 }))).toThrow(/version/);
    expect(() => parsePairsFile("{")).toThrow(/is not JSON/);
  });
});
