// Feature: its-alive, Property 8: Trimmed_Sample stays within budget and only drops trailing items
// **Validates: Requirements 10.3, 10.4, 1.5**
//
// For all upstream JSON responses, the Trimmed_Sample keeps only the named
// fields, serialises to at most 1,536 UTF-8 bytes, and any array it shortens
// retains a prefix of the original array's items (a suffix, then a prefix of
// that suffix, for a `lastItems` cap).
//
// How it is checked. A generator builds a random field tree ("shape"): object
// keys with `|` alternatives, `[]` arrays, `[n]` indices and leaves, plus
// `maxItems`/`lastItems` caps. The shape is rendered as a Catalog_Entry's
// `fields` and `trimRules` (sometimes with a final `{a,b}` group) and a second
// generator builds a response shaped to match it, occasionally with a field
// missing. An independent model projects the shape over the response with no
// byte budget. The builder's result must then be the model's value with only
// trailing array items removed: same keys in the same order, equal leaves,
// every array a prefix of the model's array. The byte count uses an oracle
// built on encodeURIComponent, independent of trim.ts's own utf8ByteLength.
// Arbitrary JSON and `fc.anything()` inputs go through the same model, and
// arbitrary (mostly malformed) specs check that the builder never throws.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { TRIMMED_SAMPLE_MAX_BYTES, compileTrimSpec, trimSample, type TrimErrorKind, type TrimResult } from "./trim.ts";
import type { TrimRules } from "./types.ts";

// ---------------------------------------------------------------------------
// Shapes: a field tree with caps, the generator's view of a trim spec

interface Cap {
  readonly count: number;
  readonly from: "start" | "end";
  /** Write the cap path with an optional trailing `[]` (`a` and `a[]` name the same array). */
  readonly slash: boolean;
}

interface KeyChild {
  /** Upstream names in order of preference; the output name is `names[0]`. */
  readonly names: readonly string[];
  readonly node: Shape;
}

interface IndexChild {
  readonly index: number;
  readonly node: Shape;
}

type Shape =
  | { readonly kind: "leaf"; readonly cap: Cap | undefined }
  /** `group`: render the keys as one final `{a,b}` step (only when every child is a leaf). */
  | { readonly kind: "keys"; readonly group: boolean; readonly children: readonly KeyChild[] }
  | { readonly kind: "each"; readonly cap: Cap | undefined; readonly child: Shape }
  /** Children sorted by ascending index. */
  | { readonly kind: "indices"; readonly children: readonly IndexChild[] };

// Names allowed by the FieldPath grammar, including keys that are hard for
// plain objects: integer-like keys (reordered by Object.fromEntries),
// `__proto__` and `constructor` (inherited names), and non-ASCII text.
const NAME_POOL = [
  "a", "b", "c", "d", "e", "f", "Kp", "kp", "time_tag", "lines", "features",
  "0", "7", "__proto__", "constructor", "é", "$x", "名前",
] as const;

// Response keys no generated field ever names.
const NOISE_KEYS = ["zz", "noise", "metadata", "url", "x y"] as const;

const capArb: fc.Arbitrary<Cap | undefined> = fc.option(
  fc.record({ count: fc.integer({ min: 1, max: 6 }), from: fc.constantFrom("start" as const, "end" as const), slash: fc.boolean() }),
  { nil: undefined, freq: 2 },
);

const shapes = fc.letrec<{ shape: Shape; root: Shape; leaf: Shape; keys: Shape; each: Shape; indices: Shape }>((tie) => ({
  // Leaf first so shrinking moves towards leaves.
  shape: fc.oneof({ depthSize: "small", maxDepth: 4, withCrossShrink: true }, tie("leaf"), tie("keys"), tie("each"), tie("indices")),
  // A root leaf would be the empty path, which the grammar rejects.
  root: fc.oneof(tie("keys"), tie("each"), tie("indices")),
  leaf: capArb.map((cap): Shape => ({ kind: "leaf", cap })),
  keys: fc
    .array(fc.record({ alternatives: fc.integer({ min: 1, max: 2 }), node: tie("shape") }), { minLength: 1, maxLength: 4 })
    .chain((children) => {
      const total = children.reduce((n, c) => n + c.alternatives, 0);
      return fc
        .record({ names: fc.shuffledSubarray([...NAME_POOL], { minLength: total, maxLength: total }), group: fc.boolean() })
        .map(({ names, group }): Shape => {
          let next = 0;
          const keyed = children.map((c): KeyChild => {
            const taken = names.slice(next, next + c.alternatives);
            next += c.alternatives;
            return { names: taken, node: c.node };
          });
          return { kind: "keys", group: group && keyed.every((c) => c.node.kind === "leaf"), children: keyed };
        });
    }),
  each: fc.record({ cap: capArb, child: tie("shape") }).map(({ cap, child }): Shape => ({ kind: "each", cap, child })),
  indices: fc
    .uniqueArray(fc.record({ index: fc.integer({ min: 0, max: 4 }), node: tie("shape") }), {
      selector: (c) => c.index,
      minLength: 1,
      maxLength: 3,
    })
    .map((children): Shape => ({ kind: "indices", children: [...children].sort((x, y) => x.index - y.index) })),
}));

// ---------------------------------------------------------------------------
// Rendering a shape as `fields` and `trimRules`

type Step =
  | { readonly t: "key"; readonly names: readonly string[] }
  | { readonly t: "each" }
  | { readonly t: "index"; readonly index: number };

/** FieldPath text for steps; `output` writes keys by their first name only, as cap paths require. */
function renderSteps(steps: readonly Step[], output: boolean): string {
  let text = "";
  for (const step of steps) {
    if (step.t === "key") {
      const key = output ? (step.names[0] ?? "") : step.names.join("|");
      text = text === "" ? key : `${text}.${key}`;
    } else if (step.t === "each") text += "[]";
    else text += `[${step.index}]`;
  }
  return text;
}

interface RenderedSpec {
  readonly fields: string[];
  readonly trimRules: TrimRules;
}

function renderSpec(root: Shape): RenderedSpec {
  const fields: string[] = [];
  // Entries, not assignments: a cap path of `__proto__` assigned to a plain
  // object would set its prototype instead of adding a key.
  const maxItems: [string, number][] = [];
  const lastItems: [string, number][] = [];

  const addCap = (cap: Cap | undefined, steps: readonly Step[]): void => {
    if (cap === undefined) return;
    // A trailing `[]` is optional on a cap path, so one is always needed at
    // the root and after a `[]` step (else it would name the outer array).
    const needsSlash = cap.slash || steps.length === 0 || steps.at(-1)?.t === "each";
    const path = renderSteps(steps, true) + (needsSlash ? "[]" : "");
    (cap.from === "start" ? maxItems : lastItems).push([path, cap.count]);
  };

  const walk = (node: Shape, steps: readonly Step[]): void => {
    switch (node.kind) {
      case "leaf":
        fields.push(renderSteps(steps, false));
        addCap(node.cap, steps);
        return;
      case "keys":
        if (node.group) {
          const prefix = renderSteps(steps, false);
          const group = `{${node.children.map((c) => c.names.join("|")).join(",")}}`;
          fields.push(prefix === "" ? group : `${prefix}.${group}`);
          for (const c of node.children) {
            if (c.node.kind === "leaf") addCap(c.node.cap, [...steps, { t: "key", names: c.names }]);
          }
          return;
        }
        for (const c of node.children) walk(c.node, [...steps, { t: "key", names: c.names }]);
        return;
      case "each":
        addCap(node.cap, steps);
        walk(node.child, [...steps, { t: "each" }]);
        return;
      case "indices":
        for (const c of node.children) walk(c.node, [...steps, { t: "index", index: c.index }]);
        return;
    }
  };

  walk(root, []);
  return { fields, trimRules: { maxItems: Object.fromEntries(maxItems), lastItems: Object.fromEntries(lastItems) } };
}

// ---------------------------------------------------------------------------
// Responses shaped to match a shape

// Mostly ASCII, with 2-, 3- and 4-byte characters, lone surrogates (escaped
// by JSON.stringify) and characters JSON escapes.
const charArb = fc.oneof(
  { weight: 6, arbitrary: fc.string({ unit: "grapheme-ascii", minLength: 1, maxLength: 1 }) },
  { weight: 1, arbitrary: fc.constantFrom("é", "€", "😀", "\ud800", "\udfff", '"', "\\", "\n", "\u0001") },
);

const jsonArb: fc.Arbitrary<unknown> = fc.jsonValue({ maxDepth: 2, stringUnit: charArb });

// A whole kept value: small JSON, a longer string, or (now and then) a string
// that alone exceeds the budget, which must end as `too-large`. At weight 1
// in 17 the 500-run property reached no `too-large` case in about one run in
// 20 and the coverage guard failed (docs/kiro-log.md, 30 Nov 2026); weight 3
// makes that vanishingly rare without changing what is checked.
const leafValueArb: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 10, arbitrary: jsonArb },
  { weight: 6, arbitrary: fc.string({ unit: charArb, maxLength: 80 }) },
  { weight: 3, arbitrary: fc.string({ unit: "grapheme-ascii", minLength: 1540, maxLength: 1700 }) },
);

/** Present (as `{ v }`) nine times in ten, else absent. */
function sometimesAbsent(arb: fc.Arbitrary<unknown>): fc.Arbitrary<{ readonly v: unknown } | undefined> {
  return fc.oneof(
    { weight: 9, arbitrary: arb.map((v) => ({ v })) },
    { weight: 1, arbitrary: fc.constant(undefined) },
  );
}

function responseFor(shape: Shape): fc.Arbitrary<unknown> {
  switch (shape.kind) {
    case "leaf":
      return shape.cap === undefined ? leafValueArb : fc.array(leafValueArb, { maxLength: 12 });
    case "each":
      return fc.array(responseFor(shape.child), { maxLength: 10 });
    case "keys": {
      // Each upstream name is independently present or absent, so the model
      // also sees "first alternative present wins" and missing fields.
      const named = shape.children.flatMap((c) => c.names.map((name) => ({ name, node: c.node })));
      return fc
        .record({
          values: fc.tuple(...named.map((n) => sometimesAbsent(responseFor(n.node)))),
          noise: fc.dictionary(fc.constantFrom(...NOISE_KEYS), jsonArb, { maxKeys: 2 }),
        })
        .map(({ values, noise }) => {
          const entries: [string, unknown][] = Object.entries(noise);
          values.forEach((value, i) => {
            const name = named[i]?.name;
            if (value !== undefined && name !== undefined) entries.push([name, value.v]);
          });
          return Object.fromEntries(entries);
        });
    }
    case "indices": {
      const last = Math.max(...shape.children.map((c) => c.index));
      const slots = Array.from({ length: last + 1 }, (_, i) => {
        const child = shape.children.find((c) => c.index === i);
        return child === undefined ? jsonArb : responseFor(child.node);
      });
      return fc
        .record({
          items: fc.tuple(...slots),
          extra: fc.array(jsonArb, { maxLength: 2 }),
          // One time in ten the array ends before the highest kept index.
          short: fc.oneof({ weight: 9, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
        })
        .map(({ items, extra, short }) => (short ? items.slice(0, last) : [...items, ...extra]));
    }
  }
}

// ---------------------------------------------------------------------------
// The model: what the sample must be before the byte budget applies

type Model = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly kind: TrimErrorKind; readonly path: string };

const NOT_JSON = Symbol("not JSON");

/** A fresh plain copy of a JSON value, or NOT_JSON for anything JSON cannot represent unchanged. */
function modelJson(value: unknown, ancestors: Set<object>): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : NOT_JSON;
  if (typeof value !== "object") return NOT_JSON;
  if (ancestors.has(value)) return NOT_JSON;
  ancestors.add(value);
  let copy: unknown = NOT_JSON;
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    let good = true;
    for (let i = 0; i < value.length && good; i++) {
      const item = modelJson((value as unknown[])[i], ancestors);
      if (item === NOT_JSON) good = false;
      else items.push(item);
    }
    if (good) copy = items;
  } else {
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const entries: [string, unknown][] = [];
      let good = true;
      for (const key of Object.keys(value)) {
        const item = modelJson((value as Record<string, unknown>)[key], ancestors);
        if (item === NOT_JSON) {
          good = false;
          break;
        }
        entries.push([key, item]);
      }
      if (good) copy = Object.fromEntries(entries);
    }
  }
  ancestors.delete(value);
  return copy;
}

/** The items a cap keeps: the first `count` (maxItems) or the last `count` (lastItems). */
function capped<T>(items: readonly T[], cap: Cap | undefined): readonly T[] {
  if (cap === undefined) return items;
  return cap.from === "start" ? items.slice(0, cap.count) : items.slice(Math.max(0, items.length - cap.count));
}

function modelProject(shape: Shape, value: unknown, at: string): Model {
  switch (shape.kind) {
    case "leaf": {
      let kept = value;
      if (shape.cap !== undefined) {
        if (!Array.isArray(value)) return { ok: false, kind: "wrong-shape", path: at };
        kept = capped(value as unknown[], shape.cap);
      }
      const copy = modelJson(kept, new Set());
      return copy === NOT_JSON ? { ok: false, kind: "not-json", path: at } : { ok: true, value: copy };
    }
    case "keys": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, kind: "wrong-shape", path: at };
      const entries: [string, unknown][] = [];
      for (const { names, node } of shape.children) {
        const output = names[0] ?? "";
        const path = at === "" ? output : `${at}.${output}`;
        const found = names.find((name) => Object.hasOwn(value, name));
        if (found === undefined) return { ok: false, kind: "missing-field", path };
        const child = modelProject(node, (value as Record<string, unknown>)[found], path);
        if (!child.ok) return child;
        entries.push([output, child.value]);
      }
      return { ok: true, value: Object.fromEntries(entries) };
    }
    case "each": {
      if (!Array.isArray(value)) return { ok: false, kind: "wrong-shape", path: at };
      const items = value as unknown[];
      const start = shape.cap?.from === "end" ? Math.max(0, items.length - shape.cap.count) : 0;
      const end = shape.cap?.from === "start" ? Math.min(items.length, shape.cap.count) : items.length;
      const out: unknown[] = [];
      for (let i = start; i < end; i++) {
        const child = modelProject(shape.child, items[i], `${at}[${i}]`);
        if (!child.ok) return child;
        out.push(child.value);
      }
      return { ok: true, value: out };
    }
    case "indices": {
      if (!Array.isArray(value)) return { ok: false, kind: "wrong-shape", path: at };
      const items = value as unknown[];
      const out: unknown[] = [];
      for (const { index, node } of shape.children) {
        const path = `${at}[${index}]`;
        if (index >= items.length) return { ok: false, kind: "missing-field", path };
        const child = modelProject(node, items[index], path);
        if (!child.ok) return child;
        out.push(child.value);
      }
      return { ok: true, value: out };
    }
  }
}

// ---------------------------------------------------------------------------
// Oracles

/** UTF-8 bytes of JSON text, counted via encodeURIComponent (JSON.stringify never emits a lone surrogate). */
function utf8Bytes(text: string): number {
  return encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, "x").length;
}

function jsonBytes(value: unknown): number {
  return utf8Bytes(JSON.stringify(value));
}

/** The model's value with every array emptied: the smallest sample dropping items could reach. */
function emptied(value: unknown): unknown {
  if (Array.isArray(value)) return [];
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, emptied(v)]));
  }
  return value;
}

/**
 * Checks that `actual` is `expected` with only trailing array items removed:
 * the same keys in the same order, equal leaves (Object.is), and every array
 * a prefix of the expected array. Returns the number of items removed, or a
 * description of the first difference.
 */
function trailingTrimOf(actual: unknown, expected: unknown, at: string): number | string {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${at || "(root)"}: expected an array`;
    const kept = actual as unknown[];
    const full = expected as unknown[];
    if (kept.length > full.length) return `${at || "(root)"}: ${kept.length} items, more than the ${full.length} kept fields`;
    let dropped = full.length - kept.length;
    for (let i = 0; i < kept.length; i++) {
      const inner = trailingTrimOf(kept[i], full[i], `${at}[${i}]`);
      if (typeof inner === "string") return inner;
      dropped += inner;
    }
    return dropped;
  }
  if (typeof expected === "object" && expected !== null) {
    if (typeof actual !== "object" || actual === null || Array.isArray(actual)) return `${at || "(root)"}: expected an object`;
    if (Object.getPrototypeOf(actual) !== Object.prototype) return `${at || "(root)"}: not a plain object`;
    const keys = Object.keys(actual);
    const wanted = Object.keys(expected);
    if (JSON.stringify(keys) !== JSON.stringify(wanted)) {
      return `${at || "(root)"}: keys ${JSON.stringify(keys)}, expected exactly ${JSON.stringify(wanted)}`;
    }
    let dropped = 0;
    for (const key of keys) {
      const inner = trailingTrimOf((actual as Record<string, unknown>)[key], (expected as Record<string, unknown>)[key], `${at}.${key}`);
      if (typeof inner === "string") return inner;
      dropped += inner;
    }
    return dropped;
  }
  return Object.is(actual, expected) ? 0 : `${at || "(root)"}: leaf ${String(actual)} differs from ${String(expected)}`;
}

/** How often each outcome occurred, so a vacuous generator fails the test. */
interface Coverage {
  fitted: number;
  trimmed: number;
  tooLarge: number;
  failed: number;
}

/** Asserts Property 8 for one spec, response and result against the model. */
function checkAgainstModel(shape: Shape, response: unknown, result: TrimResult, coverage: Coverage): void {
  const model = modelProject(shape, response, "");
  if (!model.ok) {
    // A response the model cannot project is a returned failure naming the same place.
    expect(result.ok).toBe(false);
    if (!result.ok) expect({ kind: result.error.kind, path: result.error.path }).toEqual({ kind: model.kind, path: model.path });
    coverage.failed++;
    return;
  }
  if (!result.ok) {
    // The only allowed failure: the sample is over budget even with every array emptied.
    expect(result.error.kind).toBe("too-large");
    expect(jsonBytes(emptied(model.value))).toBeGreaterThan(TRIMMED_SAMPLE_MAX_BYTES);
    coverage.tooLarge++;
    return;
  }
  // Within budget, and the reported size is the real UTF-8 size.
  const bytes = jsonBytes(result.sample);
  expect(bytes).toBeLessThanOrEqual(TRIMMED_SAMPLE_MAX_BYTES);
  expect(result.bytes).toBe(bytes);
  // Only named fields, and every array a prefix of its capped source.
  const dropped = trailingTrimOf(result.sample, model.value, "");
  if (typeof dropped === "string") expect.fail(dropped);
  expect(result.droppedItems).toBe(dropped);
  // Nothing is dropped from a sample that already fits.
  if (jsonBytes(model.value) <= TRIMMED_SAMPLE_MAX_BYTES) {
    expect(dropped).toBe(0);
    coverage.fitted++;
  } else {
    expect(dropped).toBeGreaterThan(0);
    coverage.trimmed++;
  }
}

// ---------------------------------------------------------------------------
// Properties

const anythingArb = fc.anything({
  withNullPrototype: true,
  withSparseArray: true,
  withBoxedValues: true,
  withMap: true,
  withSet: true,
  withDate: true,
  withTypedArray: true,
  withBigInt: true,
  withObjectString: true,
  stringUnit: charArb,
});

// These runs are CPU-bound: the first takes about 4 s on an idle machine,
// close to Vitest's 5 s default, and timed out when the full suite ran it
// beside the Phase 0 sandbox tests' child processes (task 6.4). The budget
// is for a loaded machine; the run counts are unchanged.
const PROPERTY_TIMEOUT_MS = 30_000;

describe("Property 8: Trimmed_Sample stays within budget and only drops trailing items", () => {
  it("keeps only named fields, fits 1,536 bytes and drops only trailing items, for matching responses", () => {
    const coverage: Coverage = { fitted: 0, trimmed: 0, tooLarge: 0, failed: 0 };
    const cases = shapes.root.chain((shape) => fc.record({ shape: fc.constant(shape), response: responseFor(shape) }));
    fc.assert(
      fc.property(cases, ({ shape, response }) => {
        const source = renderSpec(shape);
        const compiled = compileTrimSpec(source);
        if (!compiled.ok) expect.fail(`generated spec ${JSON.stringify(source)} rejected: ${compiled.error.message}`);
        const before = JSON.stringify(response);
        const result = trimSample(source, response);
        // Deterministic, and the response is left as it was.
        expect(trimSample(source, response)).toEqual(result);
        expect(JSON.stringify(response)).toBe(before);
        checkAgainstModel(shape, response, result, coverage);
      }),
      { numRuns: 500 },
    );
    // Guard against a generator that never reaches the interesting cases.
    expect(coverage.fitted).toBeGreaterThan(0);
    expect(coverage.trimmed).toBeGreaterThan(0);
    expect(coverage.tooLarge).toBeGreaterThan(0);
    expect(coverage.failed).toBeGreaterThan(0);
  }, PROPERTY_TIMEOUT_MS);

  it("holds for arbitrary JSON and arbitrary JavaScript values as responses, never throwing", () => {
    const coverage: Coverage = { fitted: 0, trimmed: 0, tooLarge: 0, failed: 0 };
    const cases = shapes.root.chain((shape) =>
      fc.record({ shape: fc.constant(shape), response: fc.oneof(responseFor(shape), jsonArb, anythingArb) }),
    );
    fc.assert(
      fc.property(cases, ({ shape, response }) => {
        const source = renderSpec(shape);
        const result = trimSample(source, response);
        expect(trimSample(source, response)).toEqual(result);
        checkAgainstModel(shape, response, result, coverage);
      }),
      { numRuns: 500 },
    );
  }, PROPERTY_TIMEOUT_MS);

  it("never throws for any spec and any value, and any sample it returns fits the budget", () => {
    // Mostly malformed specs, drawn from the FieldPath grammar's own characters.
    const pathArb = fc.string({ unit: fc.constantFrom("a", "b", "|", ".", "[", "]", "{", "}", ",", "0", "1", " ", "é"), maxLength: 8 });
    const countArb = fc.oneof(fc.integer({ min: -1, max: 5 }), fc.double());
    const sourceArb = fc.record(
      {
        fields: fc.array(pathArb, { maxLength: 4 }),
        trimRules: fc.record(
          { maxItems: fc.dictionary(pathArb, countArb, { maxKeys: 2 }), lastItems: fc.dictionary(pathArb, countArb, { maxKeys: 2 }) },
          { requiredKeys: [] },
        ),
      },
      { requiredKeys: ["fields"] },
    );
    const kinds: readonly TrimErrorKind[] = ["invalid-spec", "missing-field", "wrong-shape", "not-json", "too-large"];
    fc.assert(
      fc.property(sourceArb, fc.oneof(jsonArb, anythingArb), (source, response) => {
        const result = trimSample(source, response);
        expect(trimSample(source, response)).toEqual(result);
        if (result.ok) {
          expect(jsonBytes(result.sample)).toBeLessThanOrEqual(TRIMMED_SAMPLE_MAX_BYTES);
          expect(result.bytes).toBe(jsonBytes(result.sample));
        } else {
          expect(kinds).toContain(result.error.kind);
          expect(typeof result.error.message).toBe("string");
        }
      }),
      { numRuns: 1000 },
    );
  }, PROPERTY_TIMEOUT_MS);
});
