// Feature: its-alive, Property 1: Pair score is symmetric
// **Validates: Requirements 5.2**
//
// For all pairs of Catalog_Entries A and B, scorePair(A, B) equals
// scorePair(B, A) in both score and reason.
//
// How it is checked. The generator mixes the kinds of entry the Pair_Scorer
// can meet:
//
// - the fifteen real Catalog_Entries;
// - well-formed entries whose tags are drawn from the fixed lists, with
//   duplicates, empty arrays and any order;
// - tag arrays polluted with junk (unknown strings, near-miss spellings,
//   numbers, null, objects, nested arrays);
// - malformed entries: tag fields missing, non-array, or behind a getter that
//   throws, plus non-object values in place of an entry;
// - two entries sharing one id with different tags (the case an id sort
//   cannot order).
//
// Both orders are scored and must deep-equal, score and reason. The full
// breakdown from explainPairScore must match too, because the Deck and the
// MCP show it. Pairs drawn from the real catalog are also checked
// exhaustively, all 15 × 15 ordered pairs, since they are what visitors see.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { CATALOG } from "./catalog/entries.ts";
import { DATA_TYPE_TAGS, JOIN_TAGS, MOODS } from "./creature-contract.ts";
import { explainPairScore, scorePair } from "./pair-score.ts";
import type { PairScoreInput } from "./pair-score.ts";

const NUM_RUNS = 1000;

// Junk that must count as "no tag": near misses, other lists' tags in the
// wrong field are fine because they are generated across all fields.
const junkTag: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom("Place", "TIME", " place", "plain text", "plaintext", "Cute", "", "__proto__", "toString"),
  fc.string(),
  fc.integer(),
  fc.constantFrom(null, undefined, Number.NaN, true),
  fc.object(),
  fc.array(fc.constantFrom<unknown>(...JOIN_TAGS, ...MOODS), { maxLength: 2 }),
);

/** A tag field: valid tags with duplicates, sometimes junk, sometimes not an array at all. */
function tagField(valid: readonly string[]): fc.Arbitrary<unknown> {
  const validTag = fc.constantFrom<unknown>(...valid);
  return fc.oneof(
    { weight: 6, arbitrary: fc.array(validTag, { maxLength: 6 }) },
    { weight: 3, arbitrary: fc.array(fc.oneof(validTag, junkTag), { maxLength: 6 }) },
    { weight: 1, arbitrary: fc.constant([]) },
    { weight: 1, arbitrary: fc.oneof(fc.constant(undefined), fc.constant(null), fc.string(), fc.integer(), fc.object()) },
  );
}

const FIELDS = ["dataTypeTags", "moodTags", "joinTags"] as const;

const generatedEntry: fc.Arbitrary<unknown> = fc
  .record(
    {
      id: fc.oneof(fc.constantFrom(...CATALOG.map((e) => e.id)), fc.string()),
      dataTypeTags: tagField(DATA_TYPE_TAGS),
      moodTags: tagField(MOODS),
      joinTags: tagField(JOIN_TAGS),
    },
    { requiredKeys: ["id"] },
  )
  .chain((record) =>
    // Sometimes hide one tag field behind a getter that always throws.
    fc.option(fc.constantFrom(...FIELDS), { freq: 8 }).map((throwing) => {
      if (throwing === null) return record;
      const copy: Record<string, unknown> = { ...record };
      Reflect.deleteProperty(copy, throwing);
      Object.defineProperty(copy, throwing, {
        enumerable: true,
        get(): never {
          throw new Error(`hostile ${throwing}`);
        },
      });
      return copy;
    }),
  );

const realEntry: fc.Arbitrary<unknown> = fc.constantFrom(...CATALOG);

const notAnEntry: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom(null, undefined, 0, "", "place", [], ["place"]),
  fc.string(),
  fc.integer(),
);

const anyEntry: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 3, arbitrary: realEntry },
  { weight: 6, arbitrary: generatedEntry },
  { weight: 1, arbitrary: notAnEntry },
);

/** Two entries with the same id and independently drawn tags. */
const sameIdPair: fc.Arbitrary<readonly [unknown, unknown]> = fc
  .tuple(fc.constantFrom(...CATALOG.map((e) => e.id)), generatedEntry, generatedEntry)
  .map(([id, a, b]) => [withId(a, id), withId(b, id)] as const);

function withId(entry: unknown, id: string): unknown {
  if (typeof entry !== "object" || entry === null) return entry;
  // Keep throwing getters intact: copy descriptors, then set the id.
  const copy = Object.create(Object.getPrototypeOf(entry) as object | null, Object.getOwnPropertyDescriptors(entry)) as Record<string, unknown>;
  copy.id = id;
  return copy;
}

const pair: fc.Arbitrary<readonly [unknown, unknown]> = fc.oneof(
  { weight: 4, arbitrary: fc.tuple(anyEntry, anyEntry) },
  { weight: 1, arbitrary: sameIdPair },
  // One entry against itself.
  { weight: 1, arbitrary: anyEntry.map((e) => [e, e] as const) },
);

/** The scorer is typed for entries; the property feeds it any value, as R5.3 demands. */
function asInput(value: unknown): PairScoreInput {
  return value as PairScoreInput;
}

function assertSymmetric(a: unknown, b: unknown): void {
  const ab = scorePair(asInput(a), asInput(b));
  const ba = scorePair(asInput(b), asInput(a));
  expect(ba).toStrictEqual(ab);
  expect(explainPairScore(asInput(b), asInput(a))).toStrictEqual(explainPairScore(asInput(a), asInput(b)));
}

describe("Property 1: Pair score is symmetric (R5.2)", () => {
  it("scorePair(A, B) deep-equals scorePair(B, A), score and reason, for any two entries", () => {
    fc.assert(
      fc.property(pair, ([a, b]) => {
        assertSymmetric(a, b);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("holds for every ordered pair of real Catalog_Entries", () => {
    for (const a of CATALOG) for (const b of CATALOG) assertSymmetric(a, b);
  });
});
