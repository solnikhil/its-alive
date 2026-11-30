// The Bundle format, schema version 1 (task 22.1; R30.1, R30.6, R25.7;
// design.md "Bundle (R30) and versioning").
//
// A Bundle is the saved record of an ALIVE Run, from which the Gallery
// replays the creature with no model, upstream or other Server call (R30.2,
// R30.3). The Server builds it from its own copies and the Catalog (R25.3)
// and stores it as the text `serialiseBundle` returns; the Page loads it
// with `parseBundle`.
//
// Round trip (R30.6, Property 9). `parseBundle(serialiseBundle(b))` equals
// `b` for every Bundle `serialiseBundle` accepts. Both functions run the same
// validation, so a value that would not survive the trip is refused on the
// way out instead of changing silently: a number that is not finite or is
// -0, an `undefined` field, a missing or extra field, a value that is not
// plain JSON (a class instance, a getter, a sparse array, a cycle).
//
// Canonical form. `serialiseBundle` writes every schema record with its keys
// in the order of the `Bundle` interface (Blocks: `kind`, the kind's fields
// in BLOCK_FIELDS order, then `shake`, `glow`), so equal Bundles serialise
// to equal text whatever order their objects were built in. Sample data
// (Trimmed_Samples and Second_Samples) is the APIs' own JSON and keeps its
// key order exactly: a Creature may iterate a sample's keys, so reordering
// them could change what it shows.
//
// Validation, beyond the types:
// - `schema` is 1; any other integer is `UnsupportedBundleSchema`, so a
//   later version is never misread (design.md "versioning").
// - `runId` is a Run id (letters, digits, `_`, `-`, at most 64); `pair` is
//   two different Catalog-id-shaped ids; each Input_Record's `entryId` is
//   its side of the Pair; `fetchedAt` is a canonical ISO instant; an
//   `errorText` only on a Fossil record.
// - Every Trimmed_Sample is at most 1,536 UTF-8 bytes (R1.5, R10.3).
// - `creature.name` is non-empty and `mood` one of MOODS, as the Parse_Check
//   requires of `meta` (R19.3).
// - `expectedResult` is a Result (`checkExpectedResult`): the base Block list
//   then one list per button of it, each accepted by the Block_Checker
//   against the Bundle's own Trimmed_Samples (R20, R20.7, OD-11).
// - Every image names, by `src`, an image Block of the expected Result, at
//   most once, with a non-empty `bytesKey`.
// - Every Credit_Line has non-empty text and, if any, an http(s) link.
//
// Pure, with no platform API and no import outside this package.

import { checkBlocks, createBlockCheckContext, type BlockRule } from "./block-checker.ts";
import { BLOCK_EFFECT_FIELDS, BLOCK_FIELDS, isBlockKind, isMood } from "./creature-contract.ts";
import { TRIMMED_SAMPLE_MAX_BYTES, serialisedByteLength } from "./trim.ts";
import {
  BUNDLE_SCHEMA_VERSION,
  type Block,
  type Bundle,
  type BundleImage,
  type CreditLine,
  type InputRecord,
  type JsonValue,
  type Result,
  type TrimmedSample,
} from "./types.ts";

/** A Run_Id as the Server makes and accepts them. */
export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
export const RUN_ID_MAX_LENGTH = 64;

/** The shape of a Catalog id: lowercase words joined by single hyphens. */
const CATALOG_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CATALOG_ID_MAX_LENGTH = 64;
/** Longest image `bytesKey` and Credit_Line link accepted. */
const MAX_KEY_LENGTH = 2048;
/** JSON nesting deeper than this is refused (real samples are a few levels deep). */
const MAX_JSON_DEPTH = 64;

// ---------------------------------------------------------------------------
// Errors

/** Why a value is not a Bundle. */
export class BundleError extends Error {
  override readonly name: string = "BundleError";
}

/** The value is not a valid version 1 Bundle; `path` names the first bad field (`$` is the Bundle). */
export class BundleFormatError extends BundleError {
  override readonly name = "BundleFormatError";
  readonly path: string;
  constructor(path: string, problem: string) {
    super(`${path} ${problem}`);
    this.path = path;
  }
}

/** The Bundle declares a schema version this code does not read. */
export class UnsupportedBundleSchema extends BundleError {
  override readonly name = "UnsupportedBundleSchema";
  readonly version: number;
  constructor(version: number) {
    super(`Bundle schema version ${String(version)} is not supported; this code reads version ${String(BUNDLE_SCHEMA_VERSION)}`);
    this.version = version;
  }
}

// ---------------------------------------------------------------------------
// Entry points

/** The canonical JSON text of a Bundle. Throws `BundleError` for a value that is not a valid Bundle. */
export function serialiseBundle(bundle: Bundle): string {
  return JSON.stringify(canonicalBundle(bundle));
}

/** Loads a Bundle from its stored text. Throws `UnsupportedBundleSchema` or `BundleFormatError`. */
export function parseBundle(text: string): Bundle {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BundleFormatError("$", "is not JSON text");
  }
  return canonicalBundle(value);
}

/**
 * The Bundle `value` in canonical form (a fresh object; sample data is
 * shared, not copied), after full validation. Throws `BundleError`.
 */
export function canonicalBundle(value: unknown): Bundle {
  const root = record(value, "$", BUNDLE_KEYS);
  const schema = root.schema;
  if (typeof schema !== "number" || !Number.isInteger(schema)) throw new BundleFormatError("$.schema", "must be an integer schema version");
  if (schema !== BUNDLE_SCHEMA_VERSION) throw new UnsupportedBundleSchema(schema);

  const runId = text(root.runId, "$.runId", { min: 1, max: RUN_ID_MAX_LENGTH });
  if (!RUN_ID_PATTERN.test(runId)) throw new BundleFormatError("$.runId", "must hold only letters, digits, '_' and '-'");

  const pairValues = tuple(root.pair, "$.pair");
  const pair = [catalogId(pairValues[0], "$.pair[0]"), catalogId(pairValues[1], "$.pair[1]")] as const;
  if (pair[0] === pair[1]) throw new BundleFormatError("$.pair", "must name two different Catalog entries");

  const creatureValue = record(root.creature, "$.creature", ["name", "mood"]);
  const name = text(creatureValue.name, "$.creature.name", { min: 1 });
  if (name.trim() === "") throw new BundleFormatError("$.creature.name", "must not be blank");
  const mood = creatureValue.mood;
  if (!isMood(mood)) throw new BundleFormatError("$.creature.mood", "must be one of the moods");

  const creatureCode = text(root.creatureCode, "$.creatureCode", { min: 1 });
  const requirementsText = text(root.requirementsText, "$.requirementsText");
  const designText = text(root.designText, "$.designText");

  const inputValues = tuple(root.inputs, "$.inputs");
  const inputs = [inputRecord(inputValues[0], "$.inputs[0]", pair[0]), inputRecord(inputValues[1], "$.inputs[1]", pair[1])] as const;

  const secondValues = tuple(root.secondSamples, "$.secondSamples");
  const secondSamples = [sample(secondValues[0], "$.secondSamples[0]"), sample(secondValues[1], "$.secondSamples[1]")] as const;

  const checked = checkExpectedResult(root.expectedResult, [inputs[0].sample, inputs[1].sample]);
  if (!checked.ok) throw new BundleFormatError(`$.expectedResult${checked.path.slice(1)}`, `is not a valid Result: ${checked.message}`);
  json(checked.result, "$.expectedResult", 0, new Set());
  const expectedResult = checked.result.map((blocks) => blocks.map(canonicalBlock));

  const shownImages = new Set(expectedResult.flatMap((blocks) => blocks.flatMap((block) => (block.kind === "image" ? [block.src] : []))));
  const images = list(root.images, "$.images").map((item, i) => image(item, `$.images[${String(i)}]`));
  const seen = new Set<string>();
  for (const [i, { src }] of images.entries()) {
    if (!shownImages.has(src)) throw new BundleFormatError(`$.images[${String(i)}].src`, "is not the src of an image Block in the expected Result");
    if (seen.has(src)) throw new BundleFormatError(`$.images[${String(i)}].src`, "is listed twice");
    seen.add(src);
  }

  const creditLines = list(root.creditLines, "$.creditLines").map((item, i) => creditLine(item, `$.creditLines[${String(i)}]`));

  return {
    schema: BUNDLE_SCHEMA_VERSION,
    runId,
    pair,
    creature: { name, mood },
    creatureCode,
    requirementsText,
    designText,
    inputs,
    secondSamples,
    images,
    creditLines,
    expectedResult,
  };
}

// ---------------------------------------------------------------------------
// The expected Result (R20, R25.6, OD-11)

export type ExpectedResultCheck =
  | { readonly ok: true; readonly result: Result }
  | {
      readonly ok: false;
      /** `$` is the Result, e.g. `$[1][2].text`. */
      readonly path: string;
      /** The Block_Checker rule, or "result-shape" for the list of lists itself. */
      readonly rule: BlockRule | "result-shape";
      readonly message: string;
    };

/**
 * Checks that `value` is a Result for a Run with these Trimmed_Samples: a
 * non-empty array of Block lists, each accepted by the Block_Checker (image
 * `src` from the samples, R20.7), holding the base view and then exactly one
 * list per button of the base view, in Block order (OD-11). The same check
 * the Server applies to a publish (422, R25.6) and the loader to a Bundle.
 * Never throws.
 */
export function checkExpectedResult(value: unknown, samples: readonly unknown[]): ExpectedResultCheck {
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, path: "$", rule: "result-shape", message: "the Result must be a non-empty array of Block lists" };
  }
  const context = createBlockCheckContext(samples);
  const lists = value as readonly unknown[];
  for (let i = 0; i < lists.length; i += 1) {
    const checked = checkBlocks(lists[i], context);
    if (!checked.ok) return { ok: false, path: `$[${String(i)}]${checked.path.slice(1)}`, rule: checked.rule, message: checked.message };
  }
  const result = lists as Result;
  const buttons = (result[0] ?? []).filter((block) => block.kind === "button").length;
  if (result.length !== 1 + buttons) {
    return {
      ok: false,
      path: "$",
      rule: "result-shape",
      message: `the base view has ${String(buttons)} button(s), so the Result must hold ${String(1 + buttons)} Block list(s), not ${String(result.length)}`,
    };
  }
  return { ok: true, result };
}

// ---------------------------------------------------------------------------
// Records

const BUNDLE_KEYS = [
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
] as const satisfies readonly (keyof Bundle)[];

function inputRecord(value: unknown, path: string, entryId: string): InputRecord {
  const fields = record(value, path, ["entryId", "source", "sample", "fetchedAt"], ["errorText"]);
  if (fields.entryId !== entryId) throw new BundleFormatError(`${path}.entryId`, "must be this side's entry of the Pair");
  const fetchedAt = isoInstant(fields.fetchedAt, `${path}.fetchedAt`);
  const data = sample(fields.sample, `${path}.sample`);
  if (fields.source === "live") {
    if ("errorText" in fields) throw new BundleFormatError(`${path}.errorText`, "is only allowed on a fossil record");
    return { entryId, source: "live", sample: data, fetchedAt };
  }
  if (fields.source !== "fossil") throw new BundleFormatError(`${path}.source`, 'must be "live" or "fossil"');
  if (!("errorText" in fields)) return { entryId, source: "fossil", sample: data, fetchedAt };
  return { entryId, source: "fossil", sample: data, fetchedAt, errorText: text(fields.errorText, `${path}.errorText`) };
}

function image(value: unknown, path: string): BundleImage {
  const fields = record(value, path, ["src", "bytesKey"]);
  return { src: text(fields.src, `${path}.src`, { min: 1 }), bytesKey: text(fields.bytesKey, `${path}.bytesKey`, { min: 1, max: MAX_KEY_LENGTH }) };
}

function creditLine(value: unknown, path: string): CreditLine {
  const fields = record(value, path, ["text"], ["link"]);
  const lineText = text(fields.text, `${path}.text`, { min: 1 });
  if (!("link" in fields)) return { text: lineText };
  const link = text(fields.link, `${path}.link`, { min: 1, max: MAX_KEY_LENGTH });
  if (!/^https?:\/\//i.test(link)) throw new BundleFormatError(`${path}.link`, "must be an http or https URL");
  return { text: lineText, link };
}

/** A Block with its keys in canonical order: kind, the kind's fields in BLOCK_FIELDS order, then the effects. Assumes checkBlocks accepted it. */
function canonicalBlock(block: Block): Block {
  const fields = block as unknown as Readonly<Record<string, unknown>>;
  if (!isBlockKind(block.kind)) throw new BundleFormatError("$.expectedResult", "holds an unknown Block kind");
  const { required, optional } = BLOCK_FIELDS[block.kind];
  const out: Record<string, unknown> = { kind: block.kind };
  for (const key of [...required, ...optional, ...BLOCK_EFFECT_FIELDS]) {
    if (Object.hasOwn(fields, key)) out[key] = fields[key];
  }
  return out as unknown as Block;
}

// ---------------------------------------------------------------------------
// Values

interface TextLimits {
  readonly min?: number;
  readonly max?: number;
}

function text(value: unknown, path: string, limits: TextLimits = {}): string {
  if (typeof value !== "string") throw new BundleFormatError(path, "must be a string");
  if (value.length < (limits.min ?? 0)) throw new BundleFormatError(path, "must not be empty");
  if (limits.max !== undefined && value.length > limits.max) throw new BundleFormatError(path, `must be at most ${String(limits.max)} characters`);
  return value;
}

function catalogId(value: unknown, path: string): string {
  const id = text(value, path, { min: 1, max: CATALOG_ID_MAX_LENGTH });
  if (!CATALOG_ID.test(id)) throw new BundleFormatError(path, "must be a Catalog id");
  return id;
}

function isoInstant(value: unknown, path: string): string {
  const instant = text(value, path);
  const ms = Date.parse(instant);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== instant) throw new BundleFormatError(path, "must be an ISO 8601 UTC instant like 2026-12-01T09:30:00.000Z");
  return instant;
}

function sample(value: unknown, path: string): TrimmedSample {
  const data = json(value, path, 0, new Set());
  if (serialisedByteLength(data) > TRIMMED_SAMPLE_MAX_BYTES) throw new BundleFormatError(path, `must serialise to at most ${String(TRIMMED_SAMPLE_MAX_BYTES)} UTF-8 bytes`);
  return data;
}

/**
 * Checks that `value` survives `JSON.stringify` then `JSON.parse` unchanged:
 * null, booleans, strings, finite numbers other than -0, dense plain arrays
 * and plain objects with own enumerable data properties only.
 */
function json(value: unknown, path: string, depth: number, ancestors: Set<object>): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new BundleFormatError(path, "must be a finite number");
    if (Object.is(value, -0)) throw new BundleFormatError(path, "must not be -0 (JSON writes it as 0)");
    return value;
  }
  if (typeof value !== "object") throw new BundleFormatError(path, "must be a JSON value");
  if (depth >= MAX_JSON_DEPTH) throw new BundleFormatError(path, `is nested more than ${String(MAX_JSON_DEPTH)} levels deep`);
  if (ancestors.has(value)) throw new BundleFormatError(path, "contains itself");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) throw new BundleFormatError(path, "must be a plain array");
      const items = value as readonly unknown[];
      for (let i = 0; i < items.length; i += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(items, String(i));
        if (descriptor === undefined || !("value" in descriptor)) throw new BundleFormatError(`${path}[${String(i)}]`, "must be a JSON value (no holes or getters)");
        json(descriptor.value, `${path}[${String(i)}]`, depth + 1, ancestors);
      }
      if (Reflect.ownKeys(items).length !== items.length + 1) throw new BundleFormatError(path, "must hold only its items");
      return value as JsonValue;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new BundleFormatError(path, "must be a plain object");
    for (const key of Reflect.ownKeys(value)) {
      const keyPath = `${path}[${JSON.stringify(String(key))}]`;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (typeof key !== "string" || descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        throw new BundleFormatError(keyPath, "must be an enumerable data property with a string key");
      }
      json(descriptor.value, keyPath, depth + 1, ancestors);
    }
    return value as JsonValue;
  } finally {
    ancestors.delete(value);
  }
}

/** A plain object holding every `required` key, any of `optional`, and nothing else; no value is undefined. */
function record(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new BundleFormatError(path, "must be an object");
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new BundleFormatError(path, "must be a plain object");
  const out: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || (!required.includes(key) && !optional.includes(key))) {
      throw new BundleFormatError(`${path}.${String(key)}`, "is not a field of this record");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) throw new BundleFormatError(`${path}.${key}`, "must be a plain data field");
    if (descriptor.value === undefined) throw new BundleFormatError(`${path}.${key}`, "must not be undefined (leave an absent field out)");
    Object.defineProperty(out, key, { value: descriptor.value, enumerable: true, writable: true, configurable: true });
  }
  for (const key of required) if (!Object.hasOwn(out, key)) throw new BundleFormatError(`${path}.${key}`, "is missing");
  return out;
}

function list(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new BundleFormatError(path, "must be an array");
  return json(value, path, 0, new Set()) as readonly unknown[];
}

function tuple(value: unknown, path: string): readonly [unknown, unknown] {
  const items = list(value, path);
  if (items.length !== 2) throw new BundleFormatError(path, "must hold exactly two items, for A then B");
  return [items[0], items[1]];
}
