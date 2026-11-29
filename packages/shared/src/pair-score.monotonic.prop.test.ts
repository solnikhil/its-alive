// Feature: its-alive, Property 3: Pair score responds monotonically to each scoring factor
// **Validates: Requirements 5.4, 5.5, 5.6**
//
// For all pairs that differ only in whether the two entries share a join tag,
// the Pair that shares it scores strictly higher; for all pairs that differ
// only in whether moods contrast, the contrasting Pair scores strictly higher;
// for all pairs that differ only in whether both entries are plain text, the
// both-plain-text Pair scores strictly lower.
//
// How it is checked. A base pair is drawn (real Catalog_Entries, or
// well-formed entries whose tag arrays hold valid tags with duplicates, any
// order and some junk). A variant is then built that changes exactly one
// factor, and the score must move in the direction R5 states:
//
// - join (R5.4): pick a join tag the two entries do not already share and add
//   it to both. Covers "shares none -> shares one" (the R5.4 case) and "shares
//   one -> shares both"; the score must rise strictly.
// - mood contrast (R5.5): from a base whose moods do not contrast, add at most
//   one mood to each side so that they do. The score must rise strictly.
// - plain text (R5.6): from a base that is not both plain text, add
//   "plain-text" to each side that lacks it. The score must fall strictly.
// - irrelevant changes: add data-type tags other than "plain-text", unknown or
//   malformed tags in any field, or duplicates of existing tags. Score and
//   reason must not change.
//
// The expectations come from R5's wording through the small oracle below, not
// from pair-score.ts. Each variant is also checked against the oracle to
// confirm it changed only the intended factor, so a wrong generator cannot
// make the property pass vacuously.
//
// Decisions recorded here:
// - Join tags are read from the entry's `joinTags` field (design Departure 6).
//   The data-type tags "place" and "time" are therefore irrelevant changes;
//   this asserts the scorer does not secretly read them as join tags.
// - "Contrasting moods" means each entry has a mood the other lacks. One entry
//   whose moods are a subset of the other's does not contrast (same reading
//   as the Pair_Scorer, recorded in docs/kiro-log.md for task 4.1).
// - Malformed entries (non-array fields, throwing getters, non-objects) are
//   Property 2's domain; "differ only in" is not defined for them, so this
//   property draws only entries with array tag fields.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { CATALOG } from "./catalog/entries.ts";
import { DATA_TYPE_TAGS, JOIN_TAGS, MOODS } from "./creature-contract.ts";
import { scorePair } from "./pair-score.ts";
import type { PairScoreInput } from "./pair-score.ts";

const NUM_RUNS = 1000;

type Field = "dataTypeTags" | "moodTags" | "joinTags";
const FIELDS: readonly Field[] = ["dataTypeTags", "moodTags", "joinTags"];

/** A well-formed entry as the property sees it: three tag arrays of any values. */
interface Entry {
  readonly dataTypeTags: readonly unknown[];
  readonly moodTags: readonly unknown[];
  readonly joinTags: readonly unknown[];
}

const ALL_VALID_TAGS: ReadonlySet<unknown> = new Set<unknown>([...DATA_TYPE_TAGS, ...MOODS, ...JOIN_TAGS]);

/** Values that are a tag in no list. */
const junkTag: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom<unknown>("Place", "TIME", " place", "plain text", "plaintext", "Cute", "OMINOUS", "", "__proto__", "toString"),
  fc.string().filter((s) => !ALL_VALID_TAGS.has(s)),
  fc.integer(),
  fc.constantFrom<unknown>(null, undefined, Number.NaN, true),
  fc.object(),
  fc.array(fc.constantFrom<unknown>(...JOIN_TAGS, ...MOODS, "plain-text"), { minLength: 1, maxLength: 2 }),
);

function tagArray(valid: readonly string[]): fc.Arbitrary<readonly unknown[]> {
  const validTag = fc.constantFrom<unknown>(...valid);
  return fc.oneof(
    { weight: 6, arbitrary: fc.array(validTag, { maxLength: 4 }) },
    { weight: 2, arbitrary: fc.array(fc.oneof(validTag, junkTag), { maxLength: 5 }) },
  );
}

const generatedEntry: fc.Arbitrary<Entry> = fc.record({
  dataTypeTags: tagArray(DATA_TYPE_TAGS),
  moodTags: tagArray(MOODS),
  joinTags: tagArray(JOIN_TAGS),
});

const realEntry: fc.Arbitrary<Entry> = fc.constantFrom(...CATALOG).map((e) => ({
  dataTypeTags: [...e.dataTypeTags],
  moodTags: [...e.moodTags],
  joinTags: [...e.joinTags],
}));

const entry: fc.Arbitrary<Entry> = fc.oneof({ weight: 1, arbitrary: realEntry }, { weight: 2, arbitrary: generatedEntry });
const pair = fc.tuple(entry, entry);

// ---- Oracle: R5's three factors, read straight from the tags. ----

function has(e: Entry, field: Field, tag: string): boolean {
  return e[field].includes(tag);
}

function sharedJoinTags(a: Entry, b: Entry): string[] {
  return JOIN_TAGS.filter((t) => has(a, "joinTags", t) && has(b, "joinTags", t));
}

function moodsContrast(a: Entry, b: Entry): boolean {
  const aOnly = MOODS.some((m) => has(a, "moodTags", m) && !has(b, "moodTags", m));
  const bOnly = MOODS.some((m) => has(b, "moodTags", m) && !has(a, "moodTags", m));
  return aOnly && bOnly;
}

function bothPlainText(a: Entry, b: Entry): boolean {
  return has(a, "dataTypeTags", "plain-text") && has(b, "dataTypeTags", "plain-text");
}

interface Factors {
  readonly sharedJoin: readonly string[];
  readonly contrast: boolean;
  readonly plain: boolean;
}

function factors(a: Entry, b: Entry): Factors {
  return { sharedJoin: sharedJoinTags(a, b), contrast: moodsContrast(a, b), plain: bothPlainText(a, b) };
}

// ---- Variant builders. ----

function withTag(e: Entry, field: Field, tag: unknown, at = e[field].length): Entry {
  const tags = [...e[field]];
  tags.splice(Math.min(at, tags.length), 0, tag);
  return { ...e, [field]: tags };
}

function score(a: Entry, b: Entry): number {
  return scorePair(a as unknown as PairScoreInput, b as unknown as PairScoreInput).score;
}

/** Every way of adding at most one mood to each side that makes the moods contrast. */
function contrastVariants(a: Entry, b: Entry): (readonly [Entry, Entry])[] {
  const choices: (string | null)[] = [null, ...MOODS];
  const out: (readonly [Entry, Entry])[] = [];
  for (const ma of choices) {
    for (const mb of choices) {
      if (ma === null && mb === null) continue;
      const va = ma === null ? a : withTag(a, "moodTags", ma);
      const vb = mb === null ? b : withTag(b, "moodTags", mb);
      if (moodsContrast(va, vb)) out.push([va, vb]);
    }
  }
  return out;
}

/** One change that no R5 factor depends on. */
type Irrelevant =
  | { readonly kind: "dataType"; readonly side: 0 | 1; readonly tag: string; readonly at: number }
  | { readonly kind: "junk"; readonly side: 0 | 1; readonly field: Field; readonly tag: unknown; readonly at: number }
  | { readonly kind: "duplicate"; readonly side: 0 | 1; readonly field: Field; readonly index: number; readonly at: number };

const side = fc.constantFrom<0 | 1>(0, 1);
const at = fc.nat({ max: 8 });

const irrelevant: fc.Arbitrary<Irrelevant> = fc.oneof(
  fc.record({
    kind: fc.constant("dataType" as const),
    side,
    tag: fc.constantFrom(...DATA_TYPE_TAGS.filter((t) => t !== "plain-text")),
    at,
  }),
  fc.record({ kind: fc.constant("junk" as const), side, field: fc.constantFrom(...FIELDS), tag: junkTag, at }),
  fc.record({ kind: fc.constant("duplicate" as const), side, field: fc.constantFrom(...FIELDS), index: fc.nat(), at }),
);

function applyIrrelevant(pairIn: readonly [Entry, Entry], change: Irrelevant): readonly [Entry, Entry] {
  const target = pairIn[change.side];
  let next: Entry;
  switch (change.kind) {
    case "dataType":
      next = withTag(target, "dataTypeTags", change.tag, change.at);
      break;
    case "junk":
      next = withTag(target, change.field, change.tag, change.at);
      break;
    case "duplicate": {
      const tags = target[change.field];
      if (tags.length === 0) return pairIn;
      next = withTag(target, change.field, tags[change.index % tags.length], change.at);
      break;
    }
  }
  return change.side === 0 ? [next, pairIn[1]] : [pairIn[0], next];
}

describe("Property 3: Pair score responds monotonically to each scoring factor (R5.4–R5.6)", () => {
  it("adding a join tag both entries now share strictly raises the score (R5.4)", () => {
    fc.assert(
      fc.property(pair, fc.constantFrom(...JOIN_TAGS), ([a, b], tag) => {
        const before = factors(a, b);
        fc.pre(!before.sharedJoin.includes(tag));
        const va = has(a, "joinTags", tag) ? a : withTag(a, "joinTags", tag);
        const vb = has(b, "joinTags", tag) ? b : withTag(b, "joinTags", tag);
        const after = factors(va, vb);
        // Only the join factor changed, and it gained exactly this tag.
        expect(after.contrast).toBe(before.contrast);
        expect(after.plain).toBe(before.plain);
        expect(after.sharedJoin).toEqual(JOIN_TAGS.filter((t) => t === tag || before.sharedJoin.includes(t)));
        expect(score(va, vb)).toBeGreaterThan(score(a, b));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("going from no shared join tag to one shared join tag strictly raises the score (R5.4)", () => {
    fc.assert(
      fc.property(pair, fc.constantFrom(...JOIN_TAGS), ([a, b], tag) => {
        // Strip every join tag, so the base shares none, then share exactly one.
        const base: [Entry, Entry] = [
          { ...a, joinTags: a.joinTags.filter((t) => !(JOIN_TAGS as readonly unknown[]).includes(t)) },
          { ...b, joinTags: b.joinTags.filter((t) => !(JOIN_TAGS as readonly unknown[]).includes(t)) },
        ];
        const variant: [Entry, Entry] = [withTag(base[0], "joinTags", tag), withTag(base[1], "joinTags", tag)];
        expect(factors(...base).sharedJoin).toEqual([]);
        expect(factors(...variant).sharedJoin).toEqual([tag]);
        expect(score(...variant)).toBeGreaterThan(score(...base));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("making the moods contrast strictly raises the score (R5.5)", () => {
    fc.assert(
      fc.property(pair, fc.nat(), ([a, b], pick) => {
        const before = factors(a, b);
        fc.pre(!before.contrast);
        const options = contrastVariants(a, b);
        fc.pre(options.length > 0);
        const [va, vb] = options[pick % options.length] ?? [a, b];
        const after = factors(va, vb);
        expect(after.contrast).toBe(true);
        expect(after.sharedJoin).toEqual(before.sharedJoin);
        expect(after.plain).toBe(before.plain);
        expect(score(va, vb)).toBeGreaterThan(score(a, b));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("making both entries plain text strictly lowers the score (R5.6)", () => {
    fc.assert(
      fc.property(pair, at, ([a, b], position) => {
        const before = factors(a, b);
        fc.pre(!before.plain);
        const va = has(a, "dataTypeTags", "plain-text") ? a : withTag(a, "dataTypeTags", "plain-text", position);
        const vb = has(b, "dataTypeTags", "plain-text") ? b : withTag(b, "dataTypeTags", "plain-text", position);
        const after = factors(va, vb);
        expect(after.plain).toBe(true);
        expect(after.sharedJoin).toEqual(before.sharedJoin);
        expect(after.contrast).toBe(before.contrast);
        expect(score(va, vb)).toBeLessThan(score(a, b));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("changes no factor depends on leave the score and reason unchanged", () => {
    fc.assert(
      fc.property(pair, fc.array(irrelevant, { minLength: 1, maxLength: 4 }), (base, changes) => {
        const variant = changes.reduce(applyIrrelevant, base);
        expect(factors(...variant)).toEqual(factors(...base));
        const asInput = (e: Entry): PairScoreInput => e as unknown as PairScoreInput;
        expect(scorePair(asInput(variant[0]), asInput(variant[1]))).toStrictEqual(scorePair(asInput(base[0]), asInput(base[1])));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
