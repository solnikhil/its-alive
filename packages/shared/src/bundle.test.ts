// The Bundle format, schema version 1 (task 22.1; R30.1, R30.6). The Bundle
// here is built from the repository's real samples (Fossils and
// Second_Samples, trimmed exactly as the Fetcher trims them) and the fixture
// creature's code.

import { describe, expect, it } from "vitest";
import { baselineSamples, BASELINE_SAMPLES } from "./catalog/samples.ts";
import { getCatalogEntry } from "./catalog/entries.ts";
import { BundleError, BundleFormatError, UnsupportedBundleSchema, checkExpectedResult, parseBundle, serialiseBundle } from "./bundle.ts";
import { FIXTURE_CREATURE_CODE } from "./testing/openrouter-stream-fixture.ts";
import { TRIMMED_SAMPLE_MAX_BYTES, serialisedByteLength, trimSample } from "./trim.ts";
import type { Block, Bundle, JsonValue, TrimmedSample } from "./types.ts";

function trimmed(id: string, kind: "fossil" | "second"): TrimmedSample {
  const entry = getCatalogEntry(id);
  const samples = baselineSamples(id);
  if (entry === undefined || samples === undefined) throw new Error(`no samples for ${id}`);
  const result = trimSample(entry, samples[kind]);
  if (!result.ok) throw new Error(result.error.message);
  return result.sample;
}

const DOG = trimmed("dog-ceo", "fossil");
const POEM = trimmed("poetrydb", "fossil");
const DOG_URL = (DOG as { message: string }).message;

const TITLE: Block = { kind: "title", text: "Ozymandias, fetched" };
const PICTURE: Block = { kind: "image", src: DOG_URL, alt: "a beagle" };
const NEXT: Block = { kind: "button", label: "Next line", action: "next", glow: 0.5 };
const BASE: readonly Block[] = [TITLE, PICTURE, { kind: "quote", text: "I met a traveller from an antique land", by: "Percy Bysshe Shelley" }, NEXT];
const AFTER: readonly Block[] = [TITLE, PICTURE, { kind: "quote", text: "Who said: Two vast and trunkless legs of stone", by: "Percy Bysshe Shelley" }, NEXT];
// eslint-disable-next-line no-sparse-arrays -- a hole is exactly what this case feeds the validator
const WITH_HOLE: readonly unknown[] = [1, , 3];

function bundle(overrides: Partial<Record<keyof Bundle, unknown>> = {}): Bundle {
  return {
    schema: 1,
    runId: "0123456789abcdef0123456789abcdef",
    pair: ["dog-ceo", "poetrydb"],
    creature: { name: "Fetching Bard", mood: "absurd" },
    creatureCode: FIXTURE_CREATURE_CODE,
    requirementsText: "WHEN the creature wakes THE SYSTEM SHALL show a dog.\n",
    designText: "The dog's breed picks the line of the poem.\n",
    inputs: [
      { entryId: "dog-ceo", source: "live", sample: DOG, fetchedAt: "2026-11-30T04:12:09.123Z" },
      { entryId: "poetrydb", source: "fossil", sample: POEM, fetchedAt: "2026-11-21T10:00:00.000Z", errorText: "HTTP 503 Service Unavailable" },
    ],
    secondSamples: [trimmed("dog-ceo", "second"), trimmed("poetrydb", "second")],
    images: [{ src: DOG_URL, bytesKey: DOG_URL }],
    creditLines: [
      { text: "Dog photos: Dog CEO, from the Stanford Dogs Dataset.", link: "https://dog.ceo/dog-api/" },
      { text: "Poems: PoetryDB." },
    ],
    expectedResult: [BASE, AFTER],
    ...overrides,
  } as Bundle;
}

function formatError(run: () => unknown): BundleFormatError {
  try {
    run();
  } catch (error) {
    if (error instanceof BundleFormatError) return error;
    throw error;
  }
  throw new Error("expected a BundleFormatError");
}

describe("serialiseBundle / parseBundle (R30.6)", () => {
  it("round-trips a Bundle built from real samples", () => {
    const original = bundle();
    expect(parseBundle(serialiseBundle(original))).toEqual(original);
  });

  it("writes schema records in canonical key order whatever order they were built in", () => {
    const original = bundle();
    const shuffled = Object.fromEntries(Object.entries(original).reverse()) as unknown as Bundle;
    const reorderedBlocks = bundle({
      expectedResult: [BASE.map((block) => Object.fromEntries(Object.entries(block).reverse())), AFTER],
      creature: { mood: "absurd", name: "Fetching Bard" },
    });
    const text = serialiseBundle(original);
    expect(serialiseBundle(shuffled)).toBe(text);
    expect(serialiseBundle(reorderedBlocks)).toBe(text);
    expect(Object.keys(JSON.parse(text) as object)).toEqual([
      "schema",
      "runId",
      "pair",
      "creature",
      "creatureCode",
      "requirementsText",
      "designText",
      "inputs",
      "secondSamples",
      "images",
      "creditLines",
      "expectedResult",
    ]);
    expect(text).toContain('{"kind":"button","label":"Next line","action":"next","glow":0.5}');
    expect(serialiseBundle(parseBundle(text))).toBe(text);
  });

  it("keeps the key order of sample data, which a creature may iterate", () => {
    const sample = { zeta: 1, alpha: "two", mid: [3, { y: 1, b: 2 }] };
    const loaded = parseBundle(serialiseBundle(bundle({ secondSamples: [sample, POEM] })));
    expect(JSON.stringify(loaded.secondSamples[0])).toBe(JSON.stringify(sample));
  });

  it("keeps unicode text, lone surrogates and a __proto__ key in samples exactly", () => {
    const sample = JSON.parse('{"__proto__":{"x":1},"t":"\\ud800 é 🧪 \\u0000"}') as JsonValue;
    const loaded = parseBundle(serialiseBundle(bundle({ secondSamples: [sample, "plain"], designText: "↯ \u2028 \ud83e" })));
    expect(Object.getOwnPropertyNames(loaded.secondSamples[0])).toEqual(["__proto__", "t"]);
    expect(loaded.secondSamples[0]).toEqual(sample);
    expect(loaded.designText).toBe("↯ \u2028 \ud83e");
  });

  it("serialises every saved part a replay needs (R30.1)", () => {
    const loaded = parseBundle(serialiseBundle(bundle()));
    expect(loaded.inputs.map((input) => [input.source, input.fetchedAt])).toEqual([
      ["live", "2026-11-30T04:12:09.123Z"],
      ["fossil", "2026-11-21T10:00:00.000Z"],
    ]);
    expect(loaded.images).toEqual([{ src: DOG_URL, bytesKey: DOG_URL }]);
    expect(loaded.creditLines).toHaveLength(2);
  });
});

describe("schema versions", () => {
  it("rejects an unknown schema version with a typed error naming it", () => {
    const text = serialiseBundle(bundle()).replace('"schema":1', '"schema":2');
    const error = (() => {
      try {
        parseBundle(text);
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(UnsupportedBundleSchema);
    expect(error).toBeInstanceOf(BundleError);
    expect((error as UnsupportedBundleSchema).version).toBe(2);
  });

  it("rejects a schema that is not an integer as a format error", () => {
    for (const schema of ['"1"', "1.5", "null"]) {
      expect(formatError(() => parseBundle(serialiseBundle(bundle()).replace('"schema":1', `"schema":${schema}`))).path).toBe("$.schema");
    }
  });

  it("rejects text that is not JSON", () => {
    expect(formatError(() => parseBundle("{not json")).path).toBe("$");
  });
});

describe("validation", () => {
  const cases: readonly [string, () => unknown, string][] = [
    ["an extra top-level field", () => serialiseBundle({ ...bundle(), extra: 1 } as unknown as Bundle), "$.extra"],
    ["a missing field", () => serialiseBundle({ ...bundle(), designText: undefined } as unknown as Bundle), "$.designText"],
    ["an unsafe Run_Id", () => serialiseBundle(bundle({ runId: "../etc" })), "$.runId"],
    ["the same entry twice", () => serialiseBundle(bundle({ pair: ["dog-ceo", "dog-ceo"] })), "$.pair"],
    ["a blank creature name", () => serialiseBundle(bundle({ creature: { name: "  ", mood: "cute" } })), "$.creature.name"],
    ["an unknown mood", () => serialiseBundle(bundle({ creature: { name: "X", mood: "happy" } })), "$.creature.mood"],
    ["empty Creature_Code", () => serialiseBundle(bundle({ creatureCode: "" })), "$.creatureCode"],
    [
      "an input of another entry",
      () => serialiseBundle(bundle({ inputs: [{ entryId: "poetrydb", source: "live", sample: DOG, fetchedAt: "2026-11-30T04:12:09.123Z" }, bundle().inputs[1]] })),
      "$.inputs[0].entryId",
    ],
    [
      "an error text on a live input",
      () => serialiseBundle(bundle({ inputs: [{ entryId: "dog-ceo", source: "live", sample: DOG, fetchedAt: "2026-11-30T04:12:09.123Z", errorText: "x" }, bundle().inputs[1]] })),
      "$.inputs[0].errorText",
    ],
    [
      "a failed input",
      () => serialiseBundle(bundle({ inputs: [{ entryId: "dog-ceo", source: "failed", sample: DOG, fetchedAt: "2026-11-30T04:12:09.123Z" }, bundle().inputs[1]] })),
      "$.inputs[0].source",
    ],
    [
      "a fetch time that is not a canonical instant",
      () => serialiseBundle(bundle({ inputs: [{ entryId: "dog-ceo", source: "live", sample: DOG, fetchedAt: "2026-11-30 04:12" }, bundle().inputs[1]] })),
      "$.inputs[0].fetchedAt",
    ],
    ["a sample over 1,536 bytes", () => serialiseBundle(bundle({ secondSamples: ["x".repeat(TRIMMED_SAMPLE_MAX_BYTES), POEM] })), "$.secondSamples[0]"],
    ["-0 in a sample", () => serialiseBundle(bundle({ secondSamples: [{ n: -0 }, POEM] })), '$.secondSamples[0]["n"]'],
    ["NaN in a sample", () => serialiseBundle(bundle({ secondSamples: [[Number.NaN], POEM] })), "$.secondSamples[0][0]"],
    ["a hole in a sample array", () => serialiseBundle(bundle({ secondSamples: [WITH_HOLE, POEM] })), "$.secondSamples[0][1]"],
    ["a class instance in a sample", () => serialiseBundle(bundle({ secondSamples: [new Date(0), POEM] })), "$.secondSamples[0]"],
    [
      "a getter in a sample",
      () =>
        serialiseBundle(
          bundle({
            secondSamples: [
              Object.defineProperty({}, "x", {
                get: () => 1,
                enumerable: true,
              }),
              POEM,
            ],
          }),
        ),
      '$.secondSamples[0]["x"]',
    ],
    ["a Result whose length does not match its buttons", () => serialiseBundle(bundle({ expectedResult: [BASE] })), "$.expectedResult"],
    ["an invalid Block", () => serialiseBundle(bundle({ expectedResult: [BASE, [...AFTER.slice(0, 3), { kind: "button", label: "", action: "next" }]] })), "$.expectedResult[1][3].label"],
    ["-0 in a Block", () => serialiseBundle(bundle({ expectedResult: [[...BASE.slice(0, 3), { kind: "stat", label: "z", value: -0 }, BASE[3]], AFTER] })), '$.expectedResult[0][3]["value"]'],
    ["an image src that is in no sample", () => serialiseBundle(bundle({ expectedResult: [[BASE[0], { kind: "image", src: "https://evil.test/x.png", alt: "x" }, ...BASE.slice(2)], AFTER] })), "$.expectedResult[0][1].src"],
    ["an image no Block shows", () => serialiseBundle(bundle({ images: [{ src: "https://images.dog.ceo/other.jpg", bytesKey: "k" }] })), "$.images[0].src"],
    ["an image listed twice", () => serialiseBundle(bundle({ images: [{ src: DOG_URL, bytesKey: "a" }, { src: DOG_URL, bytesKey: "b" }] })), "$.images[1].src"],
    ["an empty bytes key", () => serialiseBundle(bundle({ images: [{ src: DOG_URL, bytesKey: "" }] })), "$.images[0].bytesKey"],
    ["a credit link that is not http", () => serialiseBundle(bundle({ creditLines: [{ text: "x", link: "javascript:alert(1)" }] })), "$.creditLines[0].link"],
    ["a credit line with an undefined link", () => serialiseBundle(bundle({ creditLines: [{ text: "x", link: undefined }] })), '$.creditLines[0]["link"]'],
  ];

  it.each(cases)("rejects %s", (_name, run, path) => {
    expect(formatError(run).path).toBe(path);
  });

  it("rejects a cycle in sample data instead of looping", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(formatError(() => serialiseBundle(bundle({ secondSamples: [cyclic, POEM] }))).path).toBe('$.secondSamples[0]["self"]');
  });

  it("accepts every repository Second_Sample, trimmed, within the sample budget", () => {
    for (const id of Object.keys(BASELINE_SAMPLES)) {
      expect(serialisedByteLength(trimmed(id, "second")), id).toBeLessThanOrEqual(TRIMMED_SAMPLE_MAX_BYTES);
    }
  });
});

describe("checkExpectedResult (R25.6, OD-11)", () => {
  it("accepts the base view plus one list per button", () => {
    expect(checkExpectedResult([BASE, AFTER], [DOG, POEM])).toEqual({ ok: true, result: [BASE, AFTER] });
  });

  it("rejects a non-array, an empty array and a wrong number of lists", () => {
    for (const value of [undefined, {}, [], [BASE], [BASE, AFTER, AFTER]]) {
      expect(checkExpectedResult(value, [DOG, POEM])).toMatchObject({ ok: false, path: "$", rule: "result-shape" });
    }
  });

  it("reports the first invalid Block with its path in the Result", () => {
    expect(checkExpectedResult([BASE, [{ kind: "title", text: "x" }]], [DOG, POEM])).toMatchObject({ ok: false, path: "$[1]", rule: "block-count" });
  });

  it("checks image src against the Run's samples (R20.7)", () => {
    expect(checkExpectedResult([BASE, AFTER], [POEM, POEM])).toMatchObject({ ok: false, path: "$[0][1].src" });
  });
});
