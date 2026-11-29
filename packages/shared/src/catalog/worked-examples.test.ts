import { describe, expect, it } from "vitest";

import { CATALOG } from "./entries.ts";
import { WORKED_EXAMPLES, getWorkedExample, workedExampleKey } from "./worked-examples.ts";

const liveIds = CATALOG.filter((entry) => entry.alive).map((entry) => entry.id);
const deadIds = CATALOG.filter((entry) => !entry.alive).map((entry) => entry.id);

/** Every unordered pair of live ids, each as "<smaller>+<larger>". */
function expectedKeys(): string[] {
  const keys: string[] = [];
  for (const [i, a] of liveIds.entries()) {
    for (const b of liveIds.slice(i + 1)) keys.push(a < b ? `${a}+${b}` : `${b}+${a}`);
  }
  return keys.sort();
}

describe("WORKED_EXAMPLES keys (R6.1)", () => {
  it("are exactly the 66 sorted pairs of Live_Card ids", () => {
    expect(liveIds).toHaveLength(12);
    const keys = Object.keys(WORKED_EXAMPLES).sort();
    expect(keys).toHaveLength(66);
    expect(keys).toEqual(expectedKeys());
  });

  it("each join two different ids in sorted order", () => {
    for (const key of Object.keys(WORKED_EXAMPLES)) {
      const parts = key.split("+");
      expect(parts, key).toHaveLength(2);
      const [a = "", b = ""] = parts;
      expect(a < b, key).toBe(true);
    }
  });
});

describe("WORKED_EXAMPLES texts (R6.2)", () => {
  it("are non-empty, distinct sentences", () => {
    const texts = Object.values(WORKED_EXAMPLES);
    for (const text of texts) {
      expect(text.trim()).toBe(text);
      expect(text.length).toBeGreaterThan(40);
      expect(text.endsWith(".")).toBe(true);
    }
    expect(new Set(texts).size).toBe(texts.length);
  });
});

describe("getWorkedExample", () => {
  it("finds the same text for (A, B) and (B, A)", () => {
    for (const a of liveIds) {
      for (const b of liveIds) {
        if (a === b) continue;
        const text = getWorkedExample(a, b);
        expect(text, `${a} ${b}`).toBeDefined();
        expect(getWorkedExample(b, a)).toBe(text);
        expect(text).toBe(WORKED_EXAMPLES[workedExampleKey(a, b)]);
      }
    }
  });

  it("returns undefined for the same id twice, Dead_Cards, unknown ids and non-strings", () => {
    expect(getWorkedExample("open-meteo", "open-meteo")).toBeUndefined();
    for (const dead of deadIds) expect(getWorkedExample(dead, "open-meteo")).toBeUndefined();
    expect(getWorkedExample("open-meteo", "pokeapi")).toBeUndefined();
    expect(getWorkedExample("constructor", "__proto__")).toBeUndefined();
    expect(getWorkedExample("toString", "valueOf")).toBeUndefined();
    expect(getWorkedExample(undefined, "open-meteo")).toBeUndefined();
    expect(getWorkedExample(["open-meteo"], "sunrise-sunset")).toBeUndefined();
  });
});
