// Block_Checker (R20): the one function that decides whether a value returned
// by a Creature's `view` is a valid list of Blocks. The Page runs it on every
// Execution's output (ALIVE check 2, R21.4) and the Server runs it on the
// expected Result of a publish request (R25.6). Both import this module, so
// the two runtimes cannot disagree (R20.9).
//
// The rules are those of R20 and of `.kiro/steering/creature-codegen.md`,
// which is the contract the model is given:
//
// - the value is an array of 3 to 8 Blocks (R20.1);
// - the first Block is a title and no other Block is (R20.2);
// - at least one button and at least one Result_Block (R20.3);
// - each kind carries exactly its fields from BLOCK_FIELDS, plus optional
//   `shake`/`glow` (R20.4, R20.5). Unknown fields are rejected, not ignored:
//   the prompt says "use exactly these fields", BLOCK_FIELDS says "no other
//   field is allowed", and an ignored field would be a value the Renderer
//   never draws but the replay comparison still sees;
// - shown strings (text, label, unit, by, alt, list items, a string stat
//   value) are non-empty and not whitespace only, because the prompt says
//   "text fields are non-empty strings". `action` is never shown, so any
//   string is accepted; `src` must match a sample URL exactly (R20.7);
// - shown strings also carry no coercion leftovers (R20.6, as interpreted in
//   docs/kiro-log.md on 29 Nov 2026): a standalone `undefined`, `null`,
//   `NaN` or `Infinity`, or an `[object Object]`-style tag, means a missing
//   or non-text value was turned into text ("by undefined", "NaN km") and is
//   what R20.6 forbids, only stringified. Tokens are case-sensitive and
//   whole-word, where a word character is an ASCII letter, digit or `_`, so
//   "nullable", "Undefined" or "nan" are ordinary text. A token that occurs
//   in a string of the Run's samples is real data, not a leftover, and is
//   accepted (PoetryDB lines such as "Hold Infinity in the palm of your
//   hand"). `action` is exempt because it is never shown;
// - numbers are finite; meter `value`, `shake` and `glow` lie in [0, 1]
//   (R20.4–R20.6);
// - `undefined`, `null`, NaN, ±Infinity, objects and arrays are rejected
//   wherever a string or number is required, including an own property set
//   to `undefined` (R20.6).
//
// Totality (R20.8). In production the value arrives by structured clone from
// the Creature_Worker or by JSON.parse on the Server, but the checker must
// complete for every JavaScript value, including Proxies whose traps throw,
// revoked Proxies, getters that throw, cyclic objects and symbol keys. So:
//
// - every reflective operation (Array.isArray, Object.getPrototypeOf,
//   Reflect.ownKeys, Object.getOwnPropertyDescriptor) runs inside try/catch;
// - properties are read only through their own data descriptors. Getters
//   are never called; an accessor property is rejected as "unreadable".
//   Structured clone and JSON.parse never produce accessors, so this rejects
//   nothing a real Creature can return;
// - caught exceptions are never inspected, because a thrown value can itself
//   be a hostile object;
// - the walk has a fixed depth (list, block, list items), so cycles cannot
//   recurse. The sample walker in `createBlockCheckContext` has a visited set
//   and a depth and node budget;
// - messages describe values by type and never call `String()` on objects;
// - a last-resort catch around the whole check turns any missed throw into a
//   rejection at the root.
//
// Blocks must be plain objects (prototype `Object.prototype` or null). Both
// structured clone and JSON.parse create plain objects in the receiving
// realm, so a class instance, Date, Map or function is rejected.
//
// The result is plain data, so the Verdict_Engine can put it straight into a
// repair prompt: `{ ok: true }` or `{ ok: false, path, rule, message }`, where
// `path` names the first invalid field (`$` is the returned value, e.g.
// `$[2].items[1]`), `rule` comes from BLOCK_RULES and `message` is at most
// HARNESS_LIMITS.maxErrorMessageChars characters.

import {
  BLOCK_EFFECT_FIELDS,
  BLOCK_FIELDS,
  BLOCK_KINDS,
  BLOCK_LIMITS,
  HARNESS_LIMITS,
  isBlockKind,
  isResultBlockKind,
  type BlockEffectField,
  type BlockKind,
} from "./creature-contract.ts";

// ---------------------------------------------------------------------------
// Public types

/** The rules a Block list can break, one id per kind of failure. */
export const BLOCK_RULES = [
  "unreadable", // a property could not be read without running code: accessor, throwing or revoked Proxy (R20.8)
  "wrong-type", // a value has the wrong type, e.g. a list that is not an array, a block that is not a plain object (R20.1, R20.4, R20.6)
  "not-finite", // NaN or ±Infinity where a number is shown (R20.4, R20.6)
  "blank-text", // an empty or whitespace-only string where text is shown (creature-codegen.md)
  "placeholder-text", // shown text holding a stringified undefined, null, NaN, Infinity or [object …] (R20.6)
  "out-of-range", // meter value, shake or glow outside [0, 1] (R20.4, R20.5)
  "block-count", // fewer than 3 or more than 8 blocks (R20.1)
  "list-length", // a list block with fewer than 1 or more than 6 items (R20.4)
  "unknown-kind", // `kind` is not one of the eight Block kinds (R20.4)
  "title-first", // the first block is not a title (R20.2)
  "single-title", // a title block after the first block (R20.2)
  "missing-field", // a required field, or an array item, is absent (R20.4, R20.6)
  "unknown-field", // a field the block kind does not have, or a symbol key (R20.4)
  "image-src-unknown", // an image src that is not a URL string in the Run's samples (R20.7)
  "needs-button", // no button block (R20.3)
  "needs-result-block", // no block other than titles and buttons (R20.3)
] as const;
export type BlockRule = (typeof BLOCK_RULES)[number];

/** A rejection: the first invalid field, the rule it breaks and a sentence for the repair prompt. */
export interface BlockCheckFailure {
  readonly ok: false;
  /** `$` is the checked value; e.g. `$[2].items[1]` or `$[0].kind`. */
  readonly path: string;
  readonly rule: BlockRule;
  /** At most HARNESS_LIMITS.maxErrorMessageChars characters. */
  readonly message: string;
}

export interface BlockCheckSuccess {
  readonly ok: true;
}

export type BlockCheckResult = BlockCheckSuccess | BlockCheckFailure;

/**
 * What the checker needs to know about the Run: the URL strings present in
 * the Trimmed_Samples the Execution could read (R20.7). Build it once per set
 * of samples with `createBlockCheckContext`.
 */
export interface BlockCheckContext {
  readonly sampleUrls: ReadonlySet<string>;
  /**
   * The PLACEHOLDER_TEXT tokens that occur in the samples' strings. Shown
   * text may carry these, because then they are the API's own words.
   */
  readonly sampleTokens: ReadonlySet<string>;
}

// ---------------------------------------------------------------------------
// Sample URLs (R20.7)

/**
 * A "URL string" is a string that starts with `http://` or `https://` (any
 * case), the same definition the build-time catalog validation uses for
 * sample URLs (catalog/validate.ts). The image src must equal one exactly.
 */
const SAMPLE_URL = /^https?:\/\//i;

/** Limits on the sample walk. Stored samples are at most 1,536 bytes, so real samples stay far below these. */
const SAMPLE_WALK_LIMITS = { maxDepth: 64, maxNodes: 10_000 } as const;

/**
 * What a non-text value becomes when JavaScript turns it into text: the
 * words `undefined`, `null`, `NaN` and `Infinity` standing alone (no ASCII
 * letter, digit or `_` on either side; case-sensitive), and the default
 * object tag `[object Object]` or its kin (`[object Array]`, `[object Map]`).
 * Exported so the Prompt_Builder and tests can name the same tokens.
 */
export const PLACEHOLDER_TEXT = /(?<![A-Za-z0-9_])(?:undefined|null|NaN|Infinity)(?![A-Za-z0-9_])|\[object [A-Z][A-Za-z]*\]/;

const PLACEHOLDER_TEXT_ALL = new RegExp(PLACEHOLDER_TEXT.source, "g");

/**
 * The first coercion leftover in shown text that is not one of `allowed`
 * (the tokens the samples themselves contain), or undefined when there is none.
 */
export function findPlaceholderText(text: string, allowed: ReadonlySet<string> = new Set()): string | undefined {
  for (const match of text.matchAll(PLACEHOLDER_TEXT_ALL)) {
    if (!allowed.has(match[0])) return match[0];
  }
  return undefined;
}


/**
 * Collects every URL string in the given Trimmed_Samples. Pass the samples
 * the Execution being checked could read: the Run's two Input_Record samples,
 * or for an ALIVE check 3 Execution the samples with the Second_Sample
 * swapped in. Total like `checkBlocks`: odd input yields fewer URLs, never a
 * throw.
 */
export function createBlockCheckContext(samples: readonly unknown[]): BlockCheckContext {
  const urls = new Set<string>();
  const tokens = new Set<string>();
  const visited = new Set<object>();
  let nodes = 0;

  const walk = (value: unknown, depth: number): void => {
    nodes += 1;
    if (nodes > SAMPLE_WALK_LIMITS.maxNodes) return;
    if (typeof value === "string") {
      if (SAMPLE_URL.test(value)) urls.add(value);
      for (const match of value.matchAll(PLACEHOLDER_TEXT_ALL)) tokens.add(match[0]);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    if (depth >= SAMPLE_WALK_LIMITS.maxDepth || visited.has(value)) return;
    visited.add(value);
    const keys = ownKeys(value);
    if (keys === UNREADABLE) return;
    for (const key of keys) {
      // Stop reading keys once the budget is spent, not just stop recursing:
      // a huge array would otherwise cost one descriptor read per element.
      if (nodes > SAMPLE_WALK_LIMITS.maxNodes) return;
      if (typeof key !== "string") continue;
      const read = readOwn(value, key);
      if (read.state === "value") walk(read.value, depth + 1);
    }
  };

  try {
    const count = readArrayLength(samples);
    if (count !== UNREADABLE) {
      // Every index costs a node, holes included, so `new Array(2 ** 32 - 1)`
      // stops after maxNodes reads instead of four billion (Property 4).
      for (let i = 0; i < count && nodes <= SAMPLE_WALK_LIMITS.maxNodes; i += 1) {
        const read = readOwn(samples, String(i));
        if (read.state === "value") walk(read.value, 0);
        else nodes += 1;
      }
    }
  } catch {
    // Unreachable by construction; the URLs found so far still stand.
  }
  return { sampleUrls: urls, sampleTokens: tokens };
}

// ---------------------------------------------------------------------------
// The checker

const OK: BlockCheckSuccess = Object.freeze({ ok: true });
const ROOT = "$";

/**
 * Checks a value returned by `view` against every rule of R20. Returns
 * `{ ok: true }` or the first invalid field. Never throws (R20.8).
 */
export function checkBlocks(value: unknown, context: BlockCheckContext): BlockCheckResult {
  try {
    return checkList(value, context) ?? OK;
  } catch {
    return fail(ROOT, "unreadable", "the blocks could not be read");
  }
}

function checkList(value: unknown, context: BlockCheckContext): BlockCheckFailure | undefined {
  const list = readArray(value, ROOT, {
    min: BLOCK_LIMITS.minBlocks,
    max: BLOCK_LIMITS.maxBlocks,
    rule: "block-count",
    what: "the list of blocks",
    noun: "blocks",
  });
  if (!list.ok) return list.failure;

  let hasButton = false;
  let hasResultBlock = false;
  for (const [index, item] of list.items.entries()) {
    const path = `${ROOT}[${String(index)}]`;
    const present = presentValue(item, path, "a block object");
    if (!present.ok) return present.failure;
    const kind = checkBlock(present.value, index, path, context);
    if (typeof kind !== "string") return kind;
    if (kind === "button") hasButton = true;
    if (isResultBlockKind(kind)) hasResultBlock = true;
  }

  if (!hasButton) {
    return fail(ROOT, "needs-button", "the blocks must include at least one button block");
  }
  if (!hasResultBlock) {
    return fail(
      ROOT,
      "needs-result-block",
      "the blocks must include at least one block that is neither a title nor a button (text, stat, meter, list, quote or image)",
    );
  }
  return undefined;
}

/** Checks one block; returns its kind when valid. */
function checkBlock(
  value: unknown,
  index: number,
  path: string,
  context: BlockCheckContext,
): BlockKind | BlockCheckFailure {
  const plain = checkPlainObject(value, path, "a block object");
  if (plain !== undefined) return plain;
  const block = value as object;

  // kind, and the title's position (R20.2).
  const kindPath = `${path}.kind`;
  const kindRead = readOwn(block, "kind");
  if (kindRead.state === "absent") return fail(kindPath, "missing-field", `${kindPath} is missing; every block needs a kind`);
  if (kindRead.state === "unreadable") return unreadableAt(kindPath, kindRead);
  const kind = kindRead.value;
  if (typeof kind !== "string") return wrongType(kindPath, "a string naming the block kind", kind);
  if (!isBlockKind(kind)) {
    return fail(kindPath, "unknown-kind", `${kindPath} is ${describe(kind)}; it must be one of ${BLOCK_KINDS.join(", ")}`);
  }
  if (index === 0 && kind !== "title") {
    return fail(kindPath, "title-first", `${kindPath} is "${kind}"; the first block must be a title block`);
  }
  if (index > 0 && kind === "title") {
    return fail(kindPath, "single-title", `${kindPath} is "title"; only the first block may be a title block`);
  }

  // No fields beyond the kind's own (R20.4).
  const keys = ownKeys(block);
  if (keys === UNREADABLE) return fail(path, "unreadable", `${path} could not be read`);
  const allowed = ALLOWED_FIELDS[kind];
  for (const key of keys) {
    if (typeof key === "string" && allowed.has(key)) continue;
    const keyPath = path + segment(key);
    return fail(
      keyPath,
      "unknown-field",
      `${keyPath} is not a field of a ${kind} block; a ${kind} block has only ${FIELD_SUMMARY[kind]}`,
    );
  }

  // Required, optional and effect fields, in table order.
  const fields = BLOCK_FIELDS[kind];
  const specs: Readonly<Record<string, FieldSpec>> = FIELD_SPECS[kind];
  for (const field of fields.required) {
    const failure = checkNamedField(block, field, specs, path, true, context);
    if (failure !== undefined) return failure;
  }
  for (const field of fields.optional) {
    const failure = checkNamedField(block, field, specs, path, false, context);
    if (failure !== undefined) return failure;
  }
  for (const field of BLOCK_EFFECT_FIELDS) {
    const failure = checkNamedField(block, field, EFFECT_SPECS, path, false, context);
    if (failure !== undefined) return failure;
  }
  return kind;
}

function checkNamedField(
  block: object,
  field: string,
  specs: Readonly<Record<string, FieldSpec>>,
  blockPath: string,
  required: boolean,
  context: BlockCheckContext,
): BlockCheckFailure | undefined {
  const path = `${blockPath}.${field}`;
  const read = readOwn(block, field);
  if (read.state === "absent") {
    return required ? fail(path, "missing-field", `${path} is missing`) : undefined;
  }
  if (read.state === "unreadable") return unreadableAt(path, read);
  const spec = specs[field];
  if (spec === undefined) return fail(path, "unknown-field", `${path} is not a known field`);
  return checkField(spec, read.value, path, context);
}

// ---------------------------------------------------------------------------
// Field specs

/** How a field's value is checked. */
type FieldSpec =
  | "text" // a shown, non-blank string
  | "action" // any string; passed to `on`, never shown
  | "stat-value" // a non-blank string or a finite number
  | "unit-interval" // a finite number in [0, 1]
  | "items" // 1 to 6 non-blank strings
  | "image-src"; // a URL string present in the Run's samples

type FieldsOfKind<K extends BlockKind> =
  | (typeof BLOCK_FIELDS)[K]["required"][number]
  | (typeof BLOCK_FIELDS)[K]["optional"][number];

/** One spec for every field of every kind; the type makes a missing entry a compile error. */
const FIELD_SPECS: { readonly [K in BlockKind]: Readonly<Record<FieldsOfKind<K>, FieldSpec>> } = {
  title: { text: "text" },
  text: { text: "text" },
  stat: { label: "text", value: "stat-value", unit: "text" },
  meter: { label: "text", value: "unit-interval" },
  list: { items: "items" },
  quote: { text: "text", by: "text" },
  image: { src: "image-src", alt: "text" },
  button: { label: "text", action: "action" },
};

const EFFECT_SPECS: Readonly<Record<BlockEffectField, FieldSpec>> = {
  shake: "unit-interval",
  glow: "unit-interval",
};

/** The own keys each kind may carry: `kind`, its fields and the effect fields. */
const ALLOWED_FIELDS: Readonly<Record<BlockKind, ReadonlySet<string>>> = mapKinds(
  (kind) => new Set<string>(["kind", ...BLOCK_FIELDS[kind].required, ...BLOCK_FIELDS[kind].optional, ...BLOCK_EFFECT_FIELDS]),
);

/** Field lists for messages, e.g. "kind, label, value, unit (optional), shake (optional), glow (optional)". */
const FIELD_SUMMARY: Readonly<Record<BlockKind, string>> = mapKinds((kind) =>
  [
    "kind",
    ...BLOCK_FIELDS[kind].required,
    ...BLOCK_FIELDS[kind].optional.map((f) => `${f} (optional)`),
    ...BLOCK_EFFECT_FIELDS.map((f) => `${f} (optional)`),
  ].join(", "),
);

function mapKinds<T>(build: (kind: BlockKind) => T): Readonly<Record<BlockKind, T>> {
  const out: Partial<Record<BlockKind, T>> = {};
  for (const kind of BLOCK_KINDS) out[kind] = build(kind);
  return out as Readonly<Record<BlockKind, T>>;
}

function checkField(
  spec: FieldSpec,
  value: unknown,
  path: string,
  context: BlockCheckContext,
): BlockCheckFailure | undefined {
  switch (spec) {
    case "text":
      return checkText(value, path, context);
    case "action":
      return typeof value === "string" ? undefined : wrongType(path, "a string", value);
    case "stat-value":
      if (typeof value === "string") return checkText(value, path, context);
      if (typeof value === "number") return checkFinite(value, path);
      return wrongType(path, "a string or a finite number", value);
    case "unit-interval": {
      if (typeof value !== "number") return wrongType(path, "a number from 0 to 1", value);
      const finite = checkFinite(value, path);
      if (finite !== undefined) return finite;
      if (value < BLOCK_LIMITS.unitMin || value > BLOCK_LIMITS.unitMax) {
        return fail(path, "out-of-range", `${path} is ${describe(value)}; it must be from 0 to 1`);
      }
      return undefined;
    }
    case "items":
      return checkItems(value, path, context);
    case "image-src":
      if (typeof value !== "string") return wrongType(path, "a URL string copied from a sample", value);
      if (!context.sampleUrls.has(value)) {
        return fail(
          path,
          "image-src-unknown",
          `${path} is ${describe(value)}, which is not a URL in the samples; copy an image URL exactly from sample A or B`,
        );
      }
      return undefined;
  }
}

const BLANK = /^\s*$/u;

function checkText(value: unknown, path: string, context: BlockCheckContext): BlockCheckFailure | undefined {
  if (typeof value !== "string") return wrongType(path, "a non-empty string", value);
  if (BLANK.test(value)) return fail(path, "blank-text", `${path} is ${describe(value)}; shown text must not be empty`);
  const token = findPlaceholderText(value, context.sampleTokens);
  if (token !== undefined) {
    return fail(
      path,
      "placeholder-text",
      `${path} is ${describe(value)}, which shows "${token}"; a missing or non-text value was turned into text. ` +
        "Check the field's type and show a fixed fallback instead",
    );
  }
  return undefined;
}

function checkFinite(value: number, path: string): BlockCheckFailure | undefined {
  return Number.isFinite(value)
    ? undefined
    : fail(path, "not-finite", `${path} is ${describe(value)}; it must be a finite number`);
}

function checkItems(value: unknown, path: string, context: BlockCheckContext): BlockCheckFailure | undefined {
  const list = readArray(value, path, {
    min: BLOCK_LIMITS.minListItems,
    max: BLOCK_LIMITS.maxListItems,
    rule: "list-length",
    what: path,
    noun: "strings",
  });
  if (!list.ok) return list.failure;
  for (const [index, item] of list.items.entries()) {
    const itemPath = `${path}[${String(index)}]`;
    const present = presentValue(item, itemPath, "a non-empty string");
    if (!present.ok) return present.failure;
    const failure = checkText(present.value, itemPath, context);
    if (failure !== undefined) return failure;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Safe reflection. Every operation that can run user code (Proxy traps) is
// wrapped; getters are never invoked; caught values are never touched.

const UNREADABLE: unique symbol = Symbol("unreadable");

type OwnRead =
  | { readonly state: "value"; readonly value: unknown }
  | { readonly state: "absent" }
  | { readonly state: "unreadable"; readonly reason: "accessor" | "threw" };

const ABSENT: OwnRead = { state: "absent" };
const ACCESSOR: OwnRead = { state: "unreadable", reason: "accessor" };
const THREW: OwnRead = { state: "unreadable", reason: "threw" };

/** Reads an own data property without running getters. */
function readOwn(target: object, key: string): OwnRead {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (descriptor === undefined) return ABSENT;
    // The engine returns a fresh ordinary descriptor object, even for Proxies.
    if (!Object.hasOwn(descriptor, "value")) return ACCESSOR;
    return { state: "value", value: descriptor.value };
  } catch {
    return THREW;
  }
}

function ownKeys(target: object): readonly (string | symbol)[] | typeof UNREADABLE {
  try {
    return Reflect.ownKeys(target);
  } catch {
    return UNREADABLE;
  }
}

function isArraySafe(value: unknown): boolean | typeof UNREADABLE {
  try {
    return Array.isArray(value);
  } catch {
    return UNREADABLE; // a revoked Proxy
  }
}

/** The length of a real array, read from its own data property. */
function readArrayLength(value: unknown): number | typeof UNREADABLE {
  if (isArraySafe(value) !== true) return UNREADABLE;
  const read = readOwn(value as object, "length");
  if (read.state !== "value") return UNREADABLE;
  const length = read.value;
  return typeof length === "number" && Number.isSafeInteger(length) && length >= 0 ? length : UNREADABLE;
}

/** Index keys of an array of the given length: "0" .. String(length - 1), canonical form only. */
const INDEX_KEY = /^(?:0|[1-9][0-9]*)$/;

interface ArrayBounds {
  readonly min: number;
  readonly max: number;
  readonly rule: Extract<BlockRule, "block-count" | "list-length">;
  /** How the array is named in a count message. */
  readonly what: string;
  /** What the array holds, for messages. */
  readonly noun: string;
}

type ArrayRead =
  | { readonly ok: true; readonly items: readonly OwnRead[] }
  | { readonly ok: false; readonly failure: BlockCheckFailure };

/**
 * Reads a dense array of min..max items with no own keys besides its indexes
 * and `length`. The bound is checked before any item is read.
 */
function readArray(value: unknown, path: string, bounds: ArrayBounds): ArrayRead {
  const isArray = isArraySafe(value);
  if (isArray === UNREADABLE) return { ok: false, failure: fail(path, "unreadable", `${path} could not be read`) };
  if (!isArray) {
    return { ok: false, failure: wrongType(path, `an array of ${String(bounds.min)} to ${String(bounds.max)} ${bounds.noun}`, value) };
  }
  const length = readArrayLength(value);
  if (length === UNREADABLE) return { ok: false, failure: fail(path, "unreadable", `${path} could not be read`) };
  if (length < bounds.min || length > bounds.max) {
    return {
      ok: false,
      failure: fail(
        path,
        bounds.rule,
        `${bounds.what} must hold ${String(bounds.min)} to ${String(bounds.max)} ${bounds.noun}; it holds ${String(length)}`,
      ),
    };
  }
  const array = value as object;
  const keys = ownKeys(array);
  if (keys === UNREADABLE) return { ok: false, failure: fail(path, "unreadable", `${path} could not be read`) };
  for (const key of keys) {
    if (key === "length") continue;
    if (typeof key === "string" && INDEX_KEY.test(key) && Number(key) < length) continue;
    const keyPath = path + segment(key);
    return { ok: false, failure: fail(keyPath, "unknown-field", `${keyPath} is not an item; ${path} must be a plain array`) };
  }
  const items: OwnRead[] = [];
  for (let i = 0; i < length; i += 1) items.push(readOwn(array, String(i)));
  return { ok: true, items };
}

type Present = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: BlockCheckFailure };

/** Turns an array item read into its value, or a failure for a hole or an unreadable item. */
function presentValue(read: OwnRead, path: string, expected: string): Present {
  if (read.state === "value") return { ok: true, value: read.value };
  if (read.state === "absent") return { ok: false, failure: fail(path, "missing-field", `${path} is missing; expected ${expected}`) };
  return { ok: false, failure: unreadableAt(path, read) };
}

/** Rejects anything but a plain object: prototype Object.prototype or null, not an array. */
function checkPlainObject(value: unknown, path: string, expected: string): BlockCheckFailure | undefined {
  if (typeof value !== "object" || value === null) return wrongType(path, expected, value);
  const isArray = isArraySafe(value);
  if (isArray === UNREADABLE) return fail(path, "unreadable", `${path} could not be read`);
  if (isArray) return wrongType(path, expected, value);
  let proto: unknown;
  try {
    proto = Object.getPrototypeOf(value);
  } catch {
    return fail(path, "unreadable", `${path} could not be read`);
  }
  if (proto !== null && proto !== Object.prototype) {
    return fail(path, "wrong-type", `${path} must be ${expected} with plain fields; got an object of another class`);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Messages and paths

const MAX_MESSAGE = HARNESS_LIMITS.maxErrorMessageChars;
const MAX_KEY_CHARS = 64;
const MAX_QUOTED_CHARS = 60;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function fail(path: string, rule: BlockRule, message: string): BlockCheckFailure {
  return { ok: false, path, rule, message: message.length > MAX_MESSAGE ? message.slice(0, MAX_MESSAGE) : message };
}

function wrongType(path: string, expected: string, value: unknown): BlockCheckFailure {
  return fail(path, "wrong-type", `${path} must be ${expected}; got ${describe(value)}`);
}

function unreadableAt(path: string, read: Extract<OwnRead, { state: "unreadable" }>): BlockCheckFailure {
  return fail(
    path,
    "unreadable",
    read.reason === "accessor"
      ? `${path} is a getter; blocks must hold plain values`
      : `${path} could not be read`,
  );
}

/** A path segment for an own key: `.name`, `["odd key"]` or `[Symbol(x)]`. Long keys are cut. */
function segment(key: string | symbol): string {
  if (typeof key === "symbol") return `[${cut(String(key), MAX_KEY_CHARS)}]`;
  if (IDENTIFIER.test(key) && key.length <= MAX_KEY_CHARS) return `.${key}`;
  return `[${JSON.stringify(cut(key, MAX_KEY_CHARS))}]`;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Describes a value for a message by its type, never by calling code on it. */
function describe(value: unknown): string {
  switch (typeof value) {
    case "undefined":
      return "undefined";
    case "string":
      return value.length === 0 ? "an empty string" : JSON.stringify(cut(value, MAX_QUOTED_CHARS));
    case "number":
      return Number.isNaN(value) ? "NaN" : String(value);
    case "boolean":
      return String(value);
    case "bigint":
      return "a bigint";
    case "symbol":
      return "a symbol";
    case "function":
      return "a function";
    case "object": {
      if (value === null) return "null";
      return isArraySafe(value) === true ? "an array" : "an object";
    }
  }
}
