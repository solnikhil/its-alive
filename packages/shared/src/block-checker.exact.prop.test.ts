// Feature: its-alive, Property 5: Block_Checker accepts exactly the valid block lists
// **Validates: Requirements 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7**
//
// For all block lists generated to satisfy every rule (3–8 blocks, a single
// leading title, at least one button and one Result_Block, valid per-kind
// fields, shake/glow in [0, 1], image src present in the Run's samples) the
// checker accepts; for all such lists mutated to break exactly one rule, the
// checker rejects with a path pointing at the broken field.
//
// How it is checked. The generators are written from R20 and the Blocks
// section of `.kiro/steering/creature-codegen.md`, not from the checker: the
// per-kind field table, the shown-text rule and the unit interval below are
// restated here and nothing is imported from creature-contract.ts. A Run
// context is generated as two samples with URL strings planted at random
// depths among plain-text leaves, so the set of valid image srcs is known by
// construction. Each mutation family then breaks exactly one rule of an
// otherwise valid list, at one generated location, and names the rule id and
// the path it expects. Because the rest of the list stays valid, the first
// invalid field is the mutated one. Boundary values (3 and 8 blocks, 1 and 6
// list items, 0, -0, 1, Number.MIN_VALUE and 1 - ε/2 accepted; 1 + ε and
// -Number.MIN_VALUE rejected) are drawn with high weight.
//
// Two conventions come from the checker's documented design rather than from
// R20 itself (docs/kiro-log.md, task 4.5): "shown text" is rejected when it is
// empty or whitespace only by the ECMAScript definition of whitespace (the
// set `String.prototype.trim` strips), and a "URL string" is one starting
// with http:// or https:// in any case. Paths use the checker's `$`, `.key`,
// `["key"]`, `[Symbol(x)]` format.
//
// A third convention is R20.6 as clarified on 29 Nov 2026 (docs/kiro-log.md,
// task 6.8): shown text must not carry a stringified non-text value. The
// tokens are `undefined`, `null`, `NaN` and `Infinity` standing alone (no
// ASCII letter, digit or `_` on either side, case-sensitive) and the
// `[object Tag]` form of a default object-to-string. A token that occurs in
// one of the Run's sample strings is the API's own word and is accepted.
// Valid shown text is generated free of tokens, plus decoys that only look
// like them ("nullable", "Undefined", "NaNa") and, for Runs whose samples
// contain a token, text quoting it; the mutation family plants a token the
// samples lack, between non-word characters.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { checkBlocks, createBlockCheckContext, type BlockCheckContext, type BlockRule } from "./block-checker.ts";

// ---------------------------------------------------------------------------
// The contract, restated from R20.4, R20.5 and creature-codegen.md

type Kind = "title" | "text" | "stat" | "meter" | "list" | "quote" | "image" | "button";

/** How a field's value is judged. */
type Spec =
  | "text" // a non-blank string (R20.4, R20.6, "text fields are non-empty strings")
  | "action" // any string; passed to `on`, never shown
  | "stat-value" // a non-blank string or a finite number
  | "unit" // a finite number from 0 to 1 inclusive (meter value, shake, glow)
  | "items" // 1 to 6 non-blank strings
  | "src"; // a URL string present in the Run's samples (R20.7)

interface FieldDef {
  readonly name: string;
  readonly spec: Spec;
  readonly optional: boolean;
}

const req = (name: string, spec: Spec): FieldDef => ({ name, spec, optional: false });
const opt = (name: string, spec: Spec): FieldDef => ({ name, spec, optional: true });

const FIELDS: Readonly<Record<Kind, readonly FieldDef[]>> = {
  title: [req("text", "text")],
  text: [req("text", "text")],
  stat: [req("label", "text"), req("value", "stat-value"), opt("unit", "text")],
  meter: [req("label", "text"), req("value", "unit")],
  list: [req("items", "items")],
  quote: [req("text", "text"), opt("by", "text")],
  image: [req("src", "src"), req("alt", "text")],
  button: [req("label", "text"), req("action", "action")],
};
const EFFECTS: readonly FieldDef[] = [opt("shake", "unit"), opt("glow", "unit")];

const KINDS = Object.keys(FIELDS) as Kind[];
const NON_TITLE_KINDS = KINDS.filter((k) => k !== "title");
const RESULT_KINDS: readonly Kind[] = ["text", "stat", "meter", "list", "quote", "image"];

const allFields = (kind: Kind): readonly FieldDef[] => [...FIELDS[kind], ...EFFECTS];
const allowedKeys = (kind: Kind): ReadonlySet<string> => new Set(["kind", ...allFields(kind).map((f) => f.name)]);

// ---------------------------------------------------------------------------
// Primitive generators

/** ECMAScript WhiteSpace and LineTerminator code points: what `trim` strips. */
const WHITESPACE = [
  " ", "\t", "\n", "\r", "\v", "\f", "\u00a0", "\u1680", "\u2000", "\u2005", "\u200a",
  "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff",
] as const;

/** Empty or whitespace-only strings. */
const blankString = fc.array(fc.constantFrom(...WHITESPACE), { maxLength: 6 }).map((parts) => parts.join(""));

/** One visible (non-whitespace) character, including zero-width and lone-surrogate edge cases. */
const visibleChar = fc
  .oneof(
    fc.string({ minLength: 1, maxLength: 1 }),
    fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 }),
    fc.constantFrom("\u200b", "\ud800", "0", "x", "@@END@@"),
  )
  .filter((s) => s.trim() !== "");

/** Coercion leftovers (R20.6, clarified): restated from the contract, not imported. */
const PLACEHOLDER_TOKENS = ["undefined", "null", "NaN", "Infinity", "[object Object]", "[object Array]", "[object Map]"] as const;
const PLACEHOLDER = /(?<![A-Za-z0-9_])(?:undefined|null|NaN|Infinity)(?![A-Za-z0-9_])|\[object [A-Z][A-Za-z]*\]/g;
const placeholderTokensIn = (text: string): string[] => [...text.matchAll(PLACEHOLDER)].map((m) => m[0]);
const hasPlaceholder = (text: string): boolean => placeholderTokensIn(text).length > 0;

/** Text that only looks like a leftover: a token inside a word, or in another case. */
const decoyText = fc.constantFrom("nullable", "Undefined", "nan", "NaNa", "infinity", "undefined_x", "x2null", "[object object]", "Nullius in verba");

/** Shown text: non-empty, not whitespace only, and free of coercion leftovers. */
const shownText = fc
  .oneof(
    fc.string({ maxLength: 40 }).filter((s) => s.trim() !== ""),
    fc.string({ unit: "grapheme", maxLength: 20 }).filter((s) => s.trim() !== ""),
    fc.tuple(blankString, visibleChar, fc.string({ maxLength: 20 }), blankString).map((parts) => parts.join("")),
    decoyText,
  )
  .filter((s) => !hasPlaceholder(s));

/** What may sit just before a planted token: nothing, or text ending in a non-word character. */
const leftEdge = fc.constantFrom("", " ", "-", "(", ": ", "km ", "\u00e9");
/** What may sit just after a planted token: nothing, or text starting with a non-word character. */
const rightEdge = fc.constantFrom("", " ", "-", ")", ".", "%", " km", "\u00e9");

/** Shown text holding `token` as a whole word. */
const textWithToken = (token: fc.Arbitrary<string>): fc.Arbitrary<string> =>
  fc
    .tuple(fc.constantFrom("", "by", "Depth", "Quake"), leftEdge, token, rightEdge, fc.constantFrom("", "km", "left"))
    .map(([before, left, t, right, after]) => {
      // Keep the token's edges non-word even when the edge piece is empty.
      const l = before !== "" && left === "" ? " " : left;
      const r = after !== "" && right === "" ? " " : right;
      return `${before}${l}${t}${r}${after}`;
    });

const finiteNumber = fc.oneof(
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.constantFrom(0, -0, Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MAX_SAFE_INTEGER),
);

/** [0, 1] with the edges weighted: 0, -0 (equal to 0), 1, the smallest positive double, the largest double below 1. */
const unitValue = fc.oneof(
  fc.constantFrom(0, -0, 1, Number.MIN_VALUE, 1 - Number.EPSILON / 2, 0.5),
  fc.double({ min: 0, max: 1, noNaN: true }),
);

/** Finite numbers outside [0, 1], with the closest neighbours weighted. */
const outOfUnit = fc.oneof(
  fc.constantFrom(1 + Number.EPSILON, -Number.MIN_VALUE, -1, 2, Number.MAX_VALUE, -Number.MAX_VALUE),
  fc.double({ min: 1, minExcluded: true, noNaN: true, noDefaultInfinity: true }),
  // max is -MIN_VALUE, not 0 with maxExcluded, because fast-check orders -0 below 0 and would yield -0.
  fc.double({ max: -Number.MIN_VALUE, noNaN: true, noDefaultInfinity: true }),
);

const notFinite = fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);

class Thing {
  readonly text = "a class instance";
}

/** Values that are neither strings nor numbers: undefined, null, booleans, bigints, objects, arrays, functions. */
const neitherStringNorNumber: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom(undefined, null, true, false, 1n, Symbol.for("block"), () => "fn"),
  fc.constant(null).map(() => ({})),
  fc.constant(null).map(() => new Date(0)),
  fc.constant(null).map(() => new Thing()),
  fc.array(shownText, { maxLength: 2 }),
  fc.dictionary(fc.string({ maxLength: 4 }), shownText, { maxKeys: 2 }),
);

const notString: fc.Arbitrary<unknown> = fc.oneof(neitherStringNorNumber, finiteNumber, notFinite);
const notNumber: fc.Arbitrary<unknown> = fc.oneof(
  neitherStringNorNumber,
  fc.constantFrom("0", "1", "0.5", "", "NaN"),
  shownText,
);
const notArray: fc.Arbitrary<unknown> = fc.oneof(
  neitherStringNorNumber.filter((v) => !Array.isArray(v)),
  shownText,
  finiteNumber,
  fc.constant(null).map(() => ({ length: 1, 0: "array-like" })),
  fc.constant(null).map(() => new Set(["a set"])),
);

// ---------------------------------------------------------------------------
// Run context: two samples with known URL strings (R20.7)

const URL_START = /^https?:\/\//i;

interface Run {
  readonly samples: readonly [unknown, unknown];
  /** Every URL string planted in the samples; nothing else in them starts with http(s)://. */
  readonly urls: readonly string[];
  /** Plain-text leaves planted in the samples. */
  readonly texts: readonly string[];
  /** The placeholder tokens those texts contain: shown text may quote them. */
  readonly tokens: readonly string[];
  readonly context: BlockCheckContext;
}

const urlString = fc.oneof(
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
  fc.webUrl().map((u) => u.replace(/^https?/, (scheme) => scheme.toUpperCase())),
);
const plainText = fc.oneof(
  fc.string({ minLength: 1, maxLength: 24 }).filter((s) => !URL_START.test(s) && !hasPlaceholder(s)),
  // Now and then the API's own text holds a token, as a PoetryDB line can.
  fc.constantFrom("Hold Infinity in the palm", "null and void", "NaN the goat"),
);

/** Wraps a leaf in up to three arrays or single-key objects. `null` stands for an array. */
const wrapSteps = fc.array(fc.option(fc.string({ maxLength: 8 }), { nil: null }), { maxLength: 3 });
function wrap(leaf: string, steps: readonly (string | null)[]): unknown {
  return steps.reduce<unknown>((inner, key) => (key === null ? [inner] : { [key]: inner }), leaf);
}

const runArb: fc.Arbitrary<Run> = fc
  .record({
    urls: fc.uniqueArray(urlString, { minLength: 1, maxLength: 4 }),
    texts: fc.uniqueArray(plainText, { minLength: 1, maxLength: 4 }),
  })
  .chain(({ urls, texts }) =>
    fc
      .tuple(...[...urls, ...texts].map((leaf) => fc.tuple(fc.boolean(), wrapSteps).map(([inB, steps]) => ({ inB, value: wrap(leaf, steps) }))))
      .map((placed): Run => {
        const a = { entries: placed.filter((p) => !p.inB).map((p) => p.value), count: placed.length };
        const b = placed.filter((p) => p.inB).map((p) => p.value);
        const samples = [a, b] as const;
        const tokens = [...new Set(texts.flatMap(placeholderTokensIn))];
        return { samples, urls, texts, tokens, context: createBlockCheckContext(samples) };
      }),
  );

// ---------------------------------------------------------------------------
// Valid blocks and lists

type Block = Record<string | symbol, unknown>;

const ABSENT: unique symbol = Symbol("absent");

function validValue(spec: Spec, run: Run): fc.Arbitrary<unknown> {
  switch (spec) {
    case "text":
      return runText(run);
    case "action":
      return fc.string({ maxLength: 20 });
    case "stat-value":
      return fc.oneof(runText(run), finiteNumber);
    case "unit":
      return unitValue;
    case "items":
      return fc.oneof(
        fc.array(runText(run), { minLength: 1, maxLength: 1 }),
        fc.array(runText(run), { minLength: 6, maxLength: 6 }),
        fc.array(runText(run), { minLength: 1, maxLength: 6 }),
      );
    case "src":
      return fc.constantFrom(...run.urls);
  }
}

/** Valid shown text for this Run: token-free, or quoting a token the Run's samples contain. */
function runText(run: Run): fc.Arbitrary<string> {
  return run.tokens.length === 0 ? shownText : fc.oneof(shownText, textWithToken(fc.constantFrom(...run.tokens)));
}

/** A valid block of the given kind: required fields, optional fields and effects each present or absent. */
function blockArb(kind: Kind, run: Run): fc.Arbitrary<Block> {
  const fields = allFields(kind);
  const values = fields.map((f) => (f.optional ? fc.option(validValue(f.spec, run), { nil: ABSENT }) : validValue(f.spec, run)));
  return fc.tuple(fc.boolean(), ...values).map(([nullPrototype, ...picked]) => {
    const block: Block = nullPrototype ? (Object.create(null) as Block) : {};
    block.kind = kind;
    fields.forEach((f, i) => {
      const value = picked[i];
      if (value !== ABSENT) block[f.name] = value;
    });
    return block;
  });
}

const blockCount = fc.oneof(fc.constant(3), fc.constant(8), fc.integer({ min: 3, max: 8 }));

/**
 * A valid list: a title, then a shuffle of one button, one Result_Block
 * (`resultKind` when given) and any other non-title blocks.
 */
function validBlocksArb(run: Run, resultKind?: Kind): fc.Arbitrary<Block[]> {
  return fc
    .tuple(
      blockCount,
      resultKind === undefined ? fc.constantFrom(...RESULT_KINDS) : fc.constant(resultKind),
    )
    .chain(([count, result]) =>
      fc
        .array(fc.constantFrom(...NON_TITLE_KINDS), { minLength: count - 3, maxLength: count - 3 })
        .map((extra): Kind[] => ["button", result, ...extra]),
    )
    .chain((rest) => fc.shuffledSubarray(rest, { minLength: rest.length, maxLength: rest.length }))
    .chain((rest) => fc.tuple(blockArb("title", run), ...rest.map((kind) => blockArb(kind, run))));
}

interface ValidCase {
  readonly run: Run;
  readonly blocks: readonly Block[];
}

const validCaseArb = (resultKind?: Kind): fc.Arbitrary<ValidCase> =>
  runArb.chain((run) => validBlocksArb(run, resultKind).map((blocks) => ({ run, blocks })));

// ---------------------------------------------------------------------------
// Mutation helpers

function cloneBlock(block: Block): Block {
  const copy: Block = Object.getPrototypeOf(block) === null ? (Object.create(null) as Block) : {};
  for (const key of Reflect.ownKeys(block)) {
    const value = block[key];
    copy[key] = Array.isArray(value) ? [...(value as unknown[])] : value;
  }
  return copy;
}

const cloneList = (blocks: readonly Block[]): Block[] => blocks.map(cloneBlock);

/** The block at `index`; the generators only pass indexes inside the list. */
function at(blocks: readonly Block[], index: number): Block {
  const block = blocks[index];
  if (block === undefined) throw new Error(`generator bug: no block at ${index}`);
  return block;
}

function kindOf(block: Block): Kind {
  return block.kind as Kind;
}

/** A copy of `items` with a hole at `index` (same length, no own property there). */
function withHole(items: readonly unknown[], index: number): unknown[] {
  const sparse: unknown[] = [];
  sparse.length = items.length;
  items.forEach((item, i) => {
    if (i !== index) sparse[i] = item;
  });
  return sparse;
}

function setOwn(target: object, key: string | symbol, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

interface Target {
  readonly index: number;
  readonly field: string;
}

/** Every (block, field) pair whose field has one of the given specs, present or not. */
function targets(blocks: readonly Block[], specs: readonly Spec[]): Target[] {
  return blocks.flatMap((block, index) =>
    allFields(kindOf(block))
      .filter((f) => specs.includes(f.spec))
      .map((f) => ({ index, field: f.name })),
  );
}

function pickTarget(blocks: readonly Block[], specs: readonly Spec[]): fc.Arbitrary<Target> {
  const found = targets(blocks, specs);
  if (found.length === 0) throw new Error(`generator bug: no field with spec ${specs.join("/")}`);
  return fc.constantFrom(...found);
}

/** A plain object: not an array, prototype Object.prototype or null (what structured clone and JSON.parse produce). */
function isPlainObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
function keyPath(key: string | symbol): string {
  if (typeof key === "symbol") return `[${String(key)}]`;
  return IDENTIFIER.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
}

interface Mutation {
  readonly value: unknown;
  readonly path: string;
}

/** Sets one field of block `index` (a copy) to a value and expects the failure at that field. */
function setField(c: ValidCase, target: Target, value: unknown): Mutation {
  const blocks = cloneList(c.blocks);
  const block = at(blocks, target.index);
  setOwn(block, target.field, value);
  return { value: blocks, path: `$[${target.index}].${target.field}` };
}

function replaceAt(blocks: readonly Block[], index: number, item: unknown): unknown[] {
  const copy: unknown[] = cloneList(blocks);
  copy[index] = item;
  return copy;
}

function listIndex(c: ValidCase): number {
  const index = c.blocks.findIndex((b) => kindOf(b) === "list");
  if (index < 0) throw new Error("generator bug: no list block");
  return index;
}

const anyIndex = (c: ValidCase): fc.Arbitrary<number> => fc.integer({ min: 0, max: c.blocks.length - 1 });

/** A list (title first) made only of the given kinds after the title. */
function listOnly(run: Run, kinds: readonly Kind[]): fc.Arbitrary<Block[]> {
  return fc
    .array(fc.constantFrom(...kinds), { minLength: 2, maxLength: 7 })
    .chain((rest) => fc.tuple(blockArb("title", run), ...rest.map((k) => blockArb(k, run))));
}

// ---------------------------------------------------------------------------
// Mutation families: each breaks exactly one rule

interface Family {
  readonly label: string;
  readonly rule: BlockRule;
  /** A Result_Block kind the valid list must contain for this mutation to apply. */
  readonly needs?: Kind;
  readonly mutate: (c: ValidCase) => fc.Arbitrary<Mutation>;
}

const FAMILIES: readonly Family[] = [
  // R20.1: an array of 3 to 8 Blocks.
  {
    label: "R20.1 the value is not an array",
    rule: "wrong-type",
    mutate: () =>
      fc
        .oneof(fc.anything().filter((v) => !Array.isArray(v)), notArray)
        .map((value) => ({ value, path: "$" })),
  },
  {
    label: "R20.1 fewer than 3 blocks (0, 1, 2)",
    rule: "block-count",
    mutate: (c) => fc.constantFrom(0, 1, 2).map((n) => ({ value: cloneList(c.blocks.slice(0, n)), path: "$" })),
  },
  {
    label: "R20.1 more than 8 blocks (9 to 12)",
    rule: "block-count",
    mutate: (c) =>
      fc
        .array(fc.constantFrom(...NON_TITLE_KINDS).chain((k) => blockArb(k, c.run)), {
          minLength: 9 - c.blocks.length,
          maxLength: 12 - c.blocks.length,
        })
        .map((extra) => ({ value: [...cloneList(c.blocks), ...extra], path: "$" })),
  },
  {
    label: "R20.1 a block that is not a plain object",
    rule: "wrong-type",
    mutate: (c) =>
      fc
        .tuple(anyIndex(c), fc.oneof(notString, shownText, fc.constant(null).map(() => [{ kind: "text", text: "boxed" }])))
        // Plain objects (prototype Object.prototype or null, which fc.anything also yields) are blocks; keep only non-blocks.
        .filter(([, item]) => !isPlainObject(item))
        .map(([index, item]) => ({ value: replaceAt(c.blocks, index, item), path: `$[${index}]` })),
  },
  {
    label: "R20.1 a hole in the block list",
    rule: "missing-field",
    mutate: (c) => anyIndex(c).map((index) => ({ value: withHole(cloneList(c.blocks), index), path: `$[${index}]` })),
  },

  // R20.2: the first block is the only title.
  {
    label: "R20.2 the first block is not a title",
    rule: "title-first",
    mutate: (c) =>
      fc
        .constantFrom(...NON_TITLE_KINDS)
        .chain((k) => blockArb(k, c.run))
        .map((block) => ({ value: replaceAt(c.blocks, 0, block), path: "$[0].kind" })),
  },
  {
    label: "R20.2 a second title, replacing or inserted after the first block",
    rule: "single-title",
    mutate: (c) =>
      fc.tuple(blockArb("title", c.run), fc.integer({ min: 1, max: c.blocks.length }), fc.boolean()).map(([title, index, insert]) => {
        if (insert && c.blocks.length < 8) {
          const value = [...cloneList(c.blocks)];
          value.splice(index, 0, title);
          return { value, path: `$[${index}].kind` };
        }
        const at = Math.min(index, c.blocks.length - 1);
        return { value: replaceAt(c.blocks, at, title), path: `$[${at}].kind` };
      }),
  },

  // R20.3: at least one button and one Result_Block.
  {
    label: "R20.3 no button block",
    rule: "needs-button",
    mutate: (c) => listOnly(c.run, RESULT_KINDS).map((value) => ({ value, path: "$" })),
  },
  {
    label: "R20.3 no Result_Block",
    rule: "needs-result-block",
    mutate: (c) => listOnly(c.run, ["button"]).map((value) => ({ value, path: "$" })),
  },

  // R20.4: kinds and their exact fields.
  {
    label: "R20.4 kind is missing",
    rule: "missing-field",
    mutate: (c) =>
      anyIndex(c).map((index) => {
        const blocks = cloneList(c.blocks);
        Reflect.deleteProperty(at(blocks, index), "kind");
        return { value: blocks, path: `$[${index}].kind` };
      }),
  },
  {
    label: "R20.4 kind is not a string",
    rule: "wrong-type",
    mutate: (c) => fc.tuple(anyIndex(c), notString).map(([index, kind]) => setField(c, { index, field: "kind" }, kind)),
  },
  {
    label: "R20.4 kind is not one of the eight kinds",
    rule: "unknown-kind",
    mutate: (c) =>
      fc
        .tuple(
          anyIndex(c),
          fc.oneof(fc.constantFrom("Title", "TEXT", " text", "button ", "chart", "", "image\u200b"), fc.string({ maxLength: 12 })),
        )
        .filter(([, kind]) => !(KINDS as readonly string[]).includes(kind))
        .map(([index, kind]) => setField(c, { index, field: "kind" }, kind)),
  },
  {
    label: "R20.4 a field the kind does not have (string or symbol key)",
    rule: "unknown-field",
    mutate: (c) =>
      anyIndex(c).chain((index) => {
        const kind = kindOf(at(c.blocks, index));
        const allowed = allowedKeys(kind);
        const otherFields = KINDS.flatMap((k) => allFields(k).map((f) => f.name));
        const stringKey = fc
          .oneof(
            fc.constantFrom(...otherFields, "colour", "__proto__", "constructor", "toString", "Kind", "my key", "0", ""),
            fc.stringMatching(/^[A-Za-z_$][A-Za-z0-9_$]{0,15}$/),
            fc.string({ maxLength: 10 }),
          )
          .filter((key) => !allowed.has(key));
        const symbolKey = fc.stringMatching(/^[a-z]{0,8}$/).map((d) => Symbol(d));
        return fc
          .tuple(fc.oneof(stringKey, symbolKey), fc.oneof(shownText, finiteNumber, fc.constant(undefined)))
          .map(([key, value]) => {
            const blocks = cloneList(c.blocks);
            setOwn(at(blocks, index), key, value);
            return { value: blocks, path: `$[${index}]${keyPath(key)}` };
          });
      }),
  },
  {
    label: "R20.4 a required field is missing",
    rule: "missing-field",
    mutate: (c) => {
      const required = c.blocks.flatMap((block, index) =>
        FIELDS[kindOf(block)].filter((f) => !f.optional).map((f) => ({ index, field: f.name })),
      );
      return fc.constantFrom(...required).map((target) => {
        const blocks = cloneList(c.blocks);
        Reflect.deleteProperty(at(blocks, target.index), target.field);
        return { value: blocks, path: `$[${target.index}].${target.field}` };
      });
    },
  },
  {
    label: "R20.4 a list block with 0 or 7 to 10 items",
    rule: "list-length",
    needs: "list",
    mutate: (c) =>
      fc
        .oneof(fc.constant([]), fc.array(shownText, { minLength: 7, maxLength: 10 }))
        .map((items) => setField(c, { index: listIndex(c), field: "items" }, items)),
  },
  {
    label: "R20.4 list items that are not an array",
    rule: "wrong-type",
    needs: "list",
    mutate: (c) => notArray.map((items) => setField(c, { index: listIndex(c), field: "items" }, items)),
  },
  {
    label: "R20.4 a hole in a list block's items",
    rule: "missing-field",
    needs: "list",
    mutate: (c) => {
      const index = listIndex(c);
      const items = at(c.blocks, index).items as readonly unknown[];
      return fc.integer({ min: 0, max: items.length - 1 }).map((j) => {
        const blocks = cloneList(c.blocks);
        at(blocks, index).items = withHole(items, j);
        return { value: blocks, path: `$[${index}].items[${j}]` };
      });
    },
  },
  {
    label: "R20.4 a button action that is not a string",
    rule: "wrong-type",
    mutate: (c) => fc.tuple(pickTarget(c.blocks, ["action"]), notString).map(([t, v]) => setField(c, t, v)),
  },

  // R20.5: shake and glow are numbers from 0 to 1 (meter value shares the rule, R20.4).
  {
    label: "R20.4/R20.5 meter value, shake or glow outside [0, 1]",
    rule: "out-of-range",
    mutate: (c) => fc.tuple(pickTarget(c.blocks, ["unit"]), outOfUnit).map(([t, v]) => setField(c, t, v)),
  },

  // R20.6: nothing shown is undefined, null, NaN, infinite, an object or an array.
  {
    label: "R20.6 a text field (text, label, unit, by, alt) that is not a string",
    rule: "wrong-type",
    mutate: (c) => fc.tuple(pickTarget(c.blocks, ["text"]), notString).map(([t, v]) => setField(c, t, v)),
  },
  {
    label: "R20.6 a text field or string stat value that is empty or whitespace only",
    rule: "blank-text",
    mutate: (c) => fc.tuple(pickTarget(c.blocks, ["text", "stat-value"]), blankString).map(([t, v]) => setField(c, t, v)),
  },
  {
    label: "R20.6 a stat value that is neither a string nor a number",
    rule: "wrong-type",
    needs: "stat",
    mutate: (c) => fc.tuple(pickTarget(c.blocks, ["stat-value"]), neitherStringNorNumber).map(([t, v]) => setField(c, t, v)),
  },
  {
    label: "R20.6 a stat value that is NaN or infinite",
    rule: "not-finite",
    needs: "stat",
    mutate: (c) => fc.tuple(pickTarget(c.blocks, ["stat-value"]), notFinite).map(([t, v]) => setField(c, t, v)),
  },
  {
    label: "R20.6 meter value, shake or glow that is not a number",
    rule: "wrong-type",
    mutate: (c) => fc.tuple(pickTarget(c.blocks, ["unit"]), notNumber).map(([t, v]) => setField(c, t, v)),
  },
  {
    label: "R20.6 meter value, shake or glow that is NaN or infinite",
    rule: "not-finite",
    mutate: (c) => fc.tuple(pickTarget(c.blocks, ["unit"]), notFinite).map(([t, v]) => setField(c, t, v)),
  },
  {
    label: "R20.6 a list item that is not a string",
    rule: "wrong-type",
    needs: "list",
    mutate: (c) => listItemMutation(c, notString),
  },
  {
    label: "R20.6 a text field or string stat value showing undefined, null, NaN, Infinity or [object …]",
    rule: "placeholder-text",
    mutate: (c) =>
      fc.tuple(pickTarget(c.blocks, ["text", "stat-value"]), textWithToken(leftoverToken(c))).map(([t, v]) => setField(c, t, v)),
  },
  {
    label: "R20.6 a list item showing undefined, null, NaN, Infinity or [object …]",
    rule: "placeholder-text",
    needs: "list",
    mutate: (c) => listItemMutation(c, textWithToken(leftoverToken(c))),
  },
  {
    label: "R20.6 a list item that is empty or whitespace only",
    rule: "blank-text",
    needs: "list",
    mutate: (c) => listItemMutation(c, blankString),
  },

  // R20.7: an image src is a URL string present in the Run's samples.
  {
    label: "R20.7 an image src that is not a string",
    rule: "wrong-type",
    needs: "image",
    mutate: (c) => fc.tuple(pickTarget(c.blocks, ["src"]), notString).map(([t, v]) => setField(c, t, v)),
  },
  {
    label: "R20.7 an image src that is not a URL in the samples",
    rule: "image-src-unknown",
    needs: "image",
    mutate: (c) => {
      const known = new Set(c.run.urls);
      const nearMiss = fc
        .tuple(fc.constantFrom(...c.run.urls), fc.constantFrom("upper", "lower", "space", "slash", "suffix", "prefix"))
        .map(([url, how]) => {
          switch (how) {
            case "upper":
              return url.toUpperCase();
            case "lower":
              return url.toLowerCase();
            case "space":
              return ` ${url}`;
            case "slash":
              return url.endsWith("/") ? url.slice(0, -1) : `${url}/`;
            case "suffix":
              return `${url}x`;
            case "prefix":
              return url.replace(/^(https?)/i, "$1s");
          }
        });
      const src = fc.oneof(nearMiss, urlString, fc.constantFrom(...c.run.texts), shownText).filter((s) => !known.has(s));
      return fc.tuple(pickTarget(c.blocks, ["src"]), src).map(([t, v]) => setField(c, t, v));
    },
  },
];

/** A token the Run's samples do not contain, so showing it is a leftover. */
function leftoverToken(c: ValidCase): fc.Arbitrary<string> {
  const lacking = PLACEHOLDER_TOKENS.filter((t) => !c.run.tokens.includes(t));
  return fc.constantFrom(...lacking);
}

function listItemMutation(c: ValidCase, bad: fc.Arbitrary<unknown>): fc.Arbitrary<Mutation> {
  const index = listIndex(c);
  const items = at(c.blocks, index).items as readonly unknown[];
  return fc.tuple(fc.integer({ min: 0, max: items.length - 1 }), bad).map(([j, value]) => {
    const blocks = cloneList(c.blocks);
    const copy = [...items];
    copy[j] = value;
    at(blocks, index).items = copy;
    return { value: blocks, path: `$[${index}].items[${j}]` };
  });
}

// ---------------------------------------------------------------------------
// The property

const RUNS = 300;

describe("Property 5: Block_Checker accepts exactly the valid block lists", () => {
  it("plants exactly the generated URLs in the Run's samples", () => {
    fc.assert(
      fc.property(runArb, (run) => {
        expect([...run.context.sampleUrls].sort()).toEqual([...run.urls].sort());
      }),
      { numRuns: 100 },
    );
  });

  it("generates valid text free of leftovers except the tokens the samples hold", () => {
    fc.assert(
      fc.property(runArb.chain((run) => runText(run).map((text) => ({ run, text }))), ({ run, text }) => {
        for (const token of placeholderTokensIn(text)) expect(run.tokens).toContain(token);
        expect([...run.context.sampleTokens].sort()).toEqual([...run.tokens].sort());
      }),
      { numRuns: 100 },
    );
  });

  it("accepts every valid block list (R20.1–R20.7)", () => {
    fc.assert(
      fc.property(validCaseArb(), ({ run, blocks }) => {
        expect(checkBlocks(blocks, run.context)).toEqual({ ok: true });
      }),
      { numRuns: 1000 },
    );
  });

  it("accepts valid lists holding each kind, so every kind's fields are exercised", () => {
    fc.assert(
      fc.property(fc.constantFrom(...RESULT_KINDS).chain((kind) => validCaseArb(kind)), ({ run, blocks }) => {
        expect(checkBlocks(blocks, run.context)).toEqual({ ok: true });
      }),
      { numRuns: RUNS },
    );
  });

  describe("rejects every single-rule violation with its rule and the mutated path", () => {
    it.each(FAMILIES.map((f) => [f.label, f] as const))("%s", (_label, family) => {
      fc.assert(
        fc.property(
          validCaseArb(family.needs).chain((c) => family.mutate(c).map((m) => ({ c, m }))),
          ({ c, m }) => {
            const result = checkBlocks(m.value, c.run.context);
            expect(result.ok).toBe(false);
            if (result.ok) return;
            expect({ rule: result.rule, path: result.path }).toEqual({ rule: family.rule, path: m.path });
          },
        ),
        { numRuns: RUNS },
      );
    });
  });
});
