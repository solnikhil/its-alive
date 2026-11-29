// Feature: its-alive, Property 2: Pair score is a bounded integer and total
// **Validates: Requirements 5.3**
//
// For all Catalog_Entries A and B (including arbitrary tag combinations),
// scorePair(A, B).score is an integer in [0, 100] and the call completes
// without throwing.
//
// How it is checked. The generator covers every kind of value the
// Pair_Scorer can be handed, because R5.3 promises totality, not just
// correctness on well-formed entries:
//
// - the fifteen real Catalog_Entries;
// - well-formed entries with tags drawn from the fixed lists (duplicates,
//   empty arrays, any order, every tag at once);
// - tag arrays polluted with junk (near-miss spellings, numbers, null, NaN,
//   objects, nested arrays);
// - hostile values: a tag field behind a throwing getter, an array whose
//   iterator or index getter throws, a Proxy whose every trap throws, a
//   revoked Proxy, a null-prototype object;
// - non-objects in place of an entry (null, undefined, numbers, strings,
//   symbols, functions, bigints).
//
// For every pair: scorePair does not throw; the score is a number for which
// Number.isInteger holds, lies in [0, 100] and is not -0; the reason is a
// non-empty single sentence (one line, starts with a capital letter, ends
// with the only full stop followed by nothing). explainPairScore must agree
// with scorePair on score and reason, because the Deck and the MCP show the
// breakdown and must never disagree with the score. The real catalog is also
// checked exhaustively, all 15 × 15 ordered pairs.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { CATALOG } from "./catalog/entries.ts";
import { DATA_TYPE_TAGS, JOIN_TAGS, MOODS } from "./creature-contract.ts";
import { explainPairScore, scorePair } from "./pair-score.ts";
import type { PairScoreInput } from "./pair-score.ts";

const NUM_RUNS = 1000;

const FIELDS = ["dataTypeTags", "moodTags", "joinTags"] as const;

const junkTag: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom(
    "Place",
    "TIME",
    " place",
    "plain text",
    "plaintext",
    "Cute",
    "",
    "__proto__",
    "toString",
    "constructor",
  ),
  fc.string(),
  fc.integer(),
  fc.double(),
  fc.constantFrom(
    null,
    undefined,
    Number.NaN,
    true,
    -0,
    Number.POSITIVE_INFINITY,
  ),
  fc.object(),
  fc.array(fc.constantFrom<unknown>(...JOIN_TAGS, ...MOODS), { maxLength: 2 }),
);

/** An array that throws when iterated or indexed. */
function hostileArray(valid: readonly string[]): fc.Arbitrary<unknown> {
  return fc.constantFrom(
    (() => {
      const arr: unknown[] = [...valid];
      Object.defineProperty(arr, Symbol.iterator, {
        value: () => {
          throw new Error("hostile iterator");
        },
      });
      return arr;
    })(),
    (() => {
      const arr: unknown[] = [...valid];
      Object.defineProperty(arr, 0, {
        enumerable: true,
        get(): never {
          throw new Error("hostile index");
        },
      });
      return arr;
    })(),
    new Proxy([...valid], {
      get(): never {
        throw new Error("hostile array proxy");
      },
    }),
  );
}

/** A tag field: valid tags, junk, hostile arrays, or not an array at all. */
function tagField(valid: readonly string[]): fc.Arbitrary<unknown> {
  const validTag = fc.constantFrom<unknown>(...valid);
  return fc.oneof(
    { weight: 6, arbitrary: fc.array(validTag, { maxLength: 8 }) },
    { weight: 1, arbitrary: fc.constant([...valid]) },
    {
      weight: 3,
      arbitrary: fc.array(fc.oneof(validTag, junkTag), { maxLength: 8 }),
    },
    { weight: 1, arbitrary: fc.constant([]) },
    { weight: 1, arbitrary: hostileArray(valid) },
    {
      weight: 1,
      arbitrary: fc.oneof(
        fc.constant(undefined),
        fc.constant(null),
        fc.string(),
        fc.integer(),
        fc.object(),
      ),
    },
  );
}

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
    fc
      .record({
        throwing: fc.option(fc.constantFrom(...FIELDS), { freq: 8 }),
        nullProto: fc.boolean(),
      })
      .map(({ throwing, nullProto }) => {
        const copy: Record<string, unknown> = nullProto
          ? (Object.create(null) as Record<string, unknown>)
          : {};
        Object.assign(copy, record);
        if (throwing !== null) {
          Reflect.deleteProperty(copy, throwing);
          Object.defineProperty(copy, throwing, {
            enumerable: true,
            get(): never {
              throw new Error(`hostile ${throwing}`);
            },
          });
        }
        return copy;
      }),
  );

/**
 * A value built only inside the property. fast-check runs `cloneMethod in
 * value` on every generated value, which a Proxy with a throwing `has` trap
 * (or a revoked Proxy) would break before the scorer ever sees it, so such
 * values travel through the generator as a recipe and are built per run.
 */
class Deferred {
  readonly build: () => unknown;
  readonly label: string;
  constructor(label: string, build: () => unknown) {
    this.label = label;
    this.build = build;
  }
  toString(): string {
    return `Deferred(${this.label})`;
  }
}

function materialise(value: unknown): unknown {
  return value instanceof Deferred ? value.build() : value;
}

/** An entry-shaped Proxy whose every trap throws, and a revoked Proxy. */
const hostileEntry: fc.Arbitrary<unknown> = fc.constantFrom(
  new Deferred(
    "throwing proxy",
    () =>
      new Proxy(
        {},
        {
          get(): never {
            throw new Error("hostile get");
          },
          has(): never {
            throw new Error("hostile has");
          },
          getPrototypeOf(): never {
            throw new Error("hostile prototype");
          },
          ownKeys(): never {
            throw new Error("hostile keys");
          },
          getOwnPropertyDescriptor(): never {
            throw new Error("hostile descriptor");
          },
        },
      ),
  ),
  new Deferred("revoked proxy", () => {
    const { proxy, revoke } = Proxy.revocable({ ...CATALOG[0] }, {});
    revoke();
    return proxy;
  }),
);

const notAnEntry: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom<unknown>(
    null,
    undefined,
    0,
    -0,
    Number.NaN,
    "",
    "place",
    [],
    ["place"],
    Symbol("entry"),
    () => 1,
    10n,
  ),
  fc.string(),
  fc.integer(),
);

const anyEntry: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom<unknown>(...CATALOG) },
  { weight: 6, arbitrary: generatedEntry },
  { weight: 1, arbitrary: hostileEntry },
  { weight: 1, arbitrary: notAnEntry },
);

const pair: fc.Arbitrary<readonly [unknown, unknown]> = fc.oneof(
  { weight: 5, arbitrary: fc.tuple(anyEntry, anyEntry) },
  { weight: 1, arbitrary: anyEntry.map((e) => [e, e] as const) },
);

/** The scorer is typed for entries; the property feeds it any value, as R5.3 demands. */
function asInput(value: unknown): PairScoreInput {
  return value as PairScoreInput;
}

/** One line, a capital first letter, and exactly one full stop, at the end. */
const ONE_SENTENCE = /^[A-Z][^.\n\r]*\.$/u;

function assertBoundedAndTotal(a: unknown, b: unknown): void {
  let result: ReturnType<typeof scorePair> | undefined;
  expect(() => {
    result = scorePair(asInput(a), asInput(b));
  }).not.toThrow();
  if (result === undefined) throw new Error("scorePair returned nothing");

  const { score, reason } = result;
  expect(typeof score).toBe("number");
  expect(Number.isInteger(score)).toBe(true);
  expect(Object.is(score, -0)).toBe(false);
  expect(score).toBeGreaterThanOrEqual(0);
  expect(score).toBeLessThanOrEqual(100);

  expect(typeof reason).toBe("string");
  expect(reason).toMatch(ONE_SENTENCE);

  const breakdown = explainPairScore(asInput(a), asInput(b));
  expect(breakdown.score).toBe(score);
  expect(breakdown.reason).toBe(reason);
}

describe("Property 2: Pair score is a bounded integer and total (R5.3)", () => {
  it("never throws and returns an integer score in [0, 100] with a one-sentence reason, for any two values", () => {
    fc.assert(
      fc.property(pair, ([a, b]) => {
        assertBoundedAndTotal(materialise(a), materialise(b));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("holds for every ordered pair of real Catalog_Entries", () => {
    for (const a of CATALOG)
      for (const b of CATALOG) assertBoundedAndTotal(a, b);
  });
});
