// Trimmed_Sample builder (R1.5, R2.6, R10.3, R10.4).
//
// Turns an upstream JSON response into the small sample a creature reads with
// `alive.fetch`: only the Catalog_Entry's named fields, per-entry array caps,
// then trailing array items dropped until the UTF-8 JSON is at most 1,536
// bytes. Pure, deterministic and total: any input, including a response of
// the wrong shape, produces a value. A bad shape is a returned failure that
// the Fetcher turns into a fossil fallback with the real error text (R10.5).
//
// Uses only the ECMAScript standard library (no TextEncoder, no DOM, no Node),
// so the Page, the Worker and the repo tools run the identical code.

import type { CatalogEntry, FieldPath, JsonValue, TrimmedSample } from "./types.ts";

/** The largest serialised Trimmed_Sample, in UTF-8 bytes of `JSON.stringify` (R1.5, R10.3). */
export const TRIMMED_SAMPLE_MAX_BYTES = 1536;

// ---------------------------------------------------------------------------
// Public result types

/**
 * Why a sample could not be built.
 *
 * - `invalid-spec`: the entry's `fields` or `trimRules` are malformed. A
 *   catalog bug, caught at build time by `compileTrimSpec` (task 3.10).
 * - `missing-field`: the response lacks a field to keep (R10.5).
 * - `wrong-shape`: a value on a kept path has the wrong JSON type, e.g. an
 *   object where the path expects an array.
 * - `not-json`: the input is not a JSON value (e.g. `undefined`, a function,
 *   a cycle, a non-finite number) or could not be read.
 * - `too-large`: still over the byte limit with every array emptied, e.g. one
 *   kept string longer than the limit.
 */
export type TrimErrorKind = "invalid-spec" | "missing-field" | "wrong-shape" | "not-json" | "too-large";

export interface TrimError {
  readonly kind: TrimErrorKind;
  /** Concrete location, e.g. `features[3].properties.mag`; empty for the whole response. */
  readonly path: string;
  /** Plain-language error text, suitable as an Input_Record's `errorText` (R10.5). */
  readonly message: string;
}

export type TrimResult =
  | {
      readonly ok: true;
      readonly sample: TrimmedSample;
      /** UTF-8 byte length of `JSON.stringify(sample)`; at most TRIMMED_SAMPLE_MAX_BYTES. */
      readonly bytes: number;
      /** Array items removed to meet the byte limit (not counting `maxItems` caps). */
      readonly droppedItems: number;
    }
  | { readonly ok: false; readonly error: TrimError };

// ---------------------------------------------------------------------------
// Compiled spec

/** One node of a compiled field tree. */
export type TrimSpecNode =
  /** Keep the value here whole. `cap` keeps only the first `cap` items of an array value. */
  | { readonly kind: "leaf"; readonly cap: number | undefined }
  /** An object; keep these keys, in this order. */
  | { readonly kind: "keys"; readonly children: ReadonlyMap<string, TrimSpecNode> }
  /** An array; project every item (the first `cap` items when capped). */
  | { readonly kind: "each"; readonly child: TrimSpecNode; readonly cap: number | undefined }
  /** An array; keep these indices, ascending, as a new compact array. */
  | { readonly kind: "indices"; readonly children: readonly (readonly [number, TrimSpecNode])[] };

/** A Catalog_Entry's `fields` and `trimRules`, checked and compiled into one tree. */
export interface TrimSpec {
  readonly root: TrimSpecNode;
}

export type CompileResult = { readonly ok: true; readonly spec: TrimSpec } | { readonly ok: false; readonly error: TrimError };

/** The parts of a Catalog_Entry the builder reads. */
export type TrimSource = Pick<CatalogEntry, "fields" | "trimRules">;

// ---------------------------------------------------------------------------
// Field-path grammar

type Step =
  | { readonly t: "key"; readonly key: string }
  | { readonly t: "each" }
  | { readonly t: "index"; readonly index: number };

const KEY = /^[^.[\]{},\s]+$/;
const SEGMENT = /^([^.[\]{},\s]*)((?:\[[^\]]*\])*)$/;
const BRACKET = /\[([^\]]*)\]/g;
const INDEX = /^(?:0|[1-9][0-9]*)$/;

type ParseResult = { readonly ok: true; readonly paths: readonly (readonly Step[])[] } | { readonly ok: false; readonly message: string };

/**
 * Parses one FieldPath into the step lists it stands for (more than one when
 * it ends with a `{...}` group). Grammar:
 *
 *     path    := segment ("." segment)*
 *     segment := key bracket* | bracket+   (bracket-only: first segment only)
 *              | "{" key ("," key)* "}"     (last segment only, when allowed)
 *     bracket := "[]" | "[" index "]"       (index: 0 or a number without leading zeros)
 *     key     := one or more characters other than . [ ] { } , and whitespace
 */
function parsePath(text: string, allowGroup: boolean): ParseResult {
  if (text === "") return { ok: false, message: "empty field path" };
  const segments = text.split(".");
  const prefix: Step[] = [];
  for (const [n, segment] of segments.entries()) {
    const last = n === segments.length - 1;
    if (segment.startsWith("{")) {
      if (!allowGroup) return { ok: false, message: `"${text}": a {…} group is not allowed here` };
      if (!last) return { ok: false, message: `"${text}": a {…} group must be the last step` };
      if (!segment.endsWith("}")) return { ok: false, message: `"${text}": unclosed {…} group` };
      const keys = segment.slice(1, -1).split(",");
      const bad = keys.find((k) => !KEY.test(k));
      if (bad !== undefined) return { ok: false, message: `"${text}": invalid key "${bad}" in {…} group` };
      return { ok: true, paths: keys.map((key) => [...prefix, { t: "key", key }]) };
    }
    const match = SEGMENT.exec(segment);
    if (match === null) return { ok: false, message: `"${text}": invalid step "${segment}"` };
    const key = match[1] ?? "";
    const brackets = match[2] ?? "";
    if (key === "" && brackets === "") return { ok: false, message: `"${text}": empty step` };
    if (key === "" && n > 0) return { ok: false, message: `"${text}": write "a[]" rather than "a.[]"` };
    if (key !== "") prefix.push({ t: "key", key });
    for (const [, inner = ""] of brackets.matchAll(BRACKET)) {
      if (inner === "") {
        prefix.push({ t: "each" });
        continue;
      }
      const index = Number(inner);
      if (!INDEX.test(inner) || !Number.isSafeInteger(index)) {
        return { ok: false, message: `"${text}": invalid array index "[${inner}]"` };
      }
      prefix.push({ t: "index", index });
    }
  }
  return { ok: true, paths: [prefix] };
}

/** Writes steps back as FieldPath text, for error messages. */
function formatSteps(steps: readonly Step[]): string {
  let out = "";
  for (const step of steps) {
    if (step.t === "key") out = out === "" ? step.key : `${out}.${step.key}`;
    else if (step.t === "each") out += "[]";
    else out += `[${step.index}]`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Compiling

type MutableNode =
  | { kind: "leaf"; cap: number | undefined }
  | { kind: "keys"; children: Map<string, MutableNode> }
  | { kind: "each"; child: MutableNode; cap: number | undefined }
  | { kind: "indices"; children: Map<number, MutableNode> };

function specError(message: string): { readonly ok: false; readonly error: TrimError } {
  return { ok: false, error: { kind: "invalid-spec", path: "", message } };
}

/** Adds one step list under `existing`; returns the updated node or an error message. */
function insert(existing: MutableNode | undefined, steps: readonly Step[], i: number): MutableNode | string {
  const here = (): string => formatSteps(steps.slice(0, i)) || "(root)";
  if (i === steps.length) {
    return existing === undefined ? { kind: "leaf", cap: undefined } : `field paths repeat or overlap at "${here()}"`;
  }
  if (existing?.kind === "leaf") return `field paths repeat or overlap at "${here()}"`;
  const step = steps[i];
  if (step === undefined) return `internal: missing step ${i}`;
  const clash = `field paths disagree about the shape at "${here()}"`;
  switch (step.t) {
    case "key": {
      const node = existing ?? { kind: "keys", children: new Map<string, MutableNode>() };
      if (node.kind !== "keys") return clash;
      const child = insert(node.children.get(step.key), steps, i + 1);
      if (typeof child === "string") return child;
      node.children.set(step.key, child);
      return node;
    }
    case "each": {
      if (existing !== undefined && existing.kind !== "each") return clash;
      const child = insert(existing?.child, steps, i + 1);
      if (typeof child === "string") return child;
      if (existing === undefined) return { kind: "each", child, cap: undefined };
      existing.child = child;
      return existing;
    }
    case "index": {
      const node = existing ?? { kind: "indices", children: new Map<number, MutableNode>() };
      if (node.kind !== "indices") return clash;
      const child = insert(node.children.get(step.index), steps, i + 1);
      if (typeof child === "string") return child;
      node.children.set(step.index, child);
      return node;
    }
  }
}

/** Finds the node a cap path names, or explains why it names none. */
function findNode(root: MutableNode, steps: readonly Step[]): MutableNode | string {
  let node: MutableNode | undefined = root;
  for (const step of steps) {
    if (node.kind === "leaf") return "names a value inside a field that is kept whole";
    let next: MutableNode | undefined;
    if (step.t === "key") next = node.kind === "keys" ? node.children.get(step.key) : undefined;
    else if (step.t === "each") next = node.kind === "each" ? node.child : undefined;
    else next = node.kind === "indices" ? node.children.get(step.index) : undefined;
    if (next === undefined) return "is not one of the kept fields";
    node = next;
  }
  return node;
}

function freeze(node: MutableNode): TrimSpecNode {
  switch (node.kind) {
    case "leaf":
      return { kind: "leaf", cap: node.cap };
    case "each":
      return { kind: "each", child: freeze(node.child), cap: node.cap };
    case "keys":
      return { kind: "keys", children: new Map([...node.children].map(([k, c]) => [k, freeze(c)])) };
    case "indices":
      return {
        kind: "indices",
        children: [...node.children].sort(([a], [b]) => a - b).map(([i, c]) => [i, freeze(c)] as const),
      };
  }
}

/**
 * Checks and compiles a Catalog_Entry's `fields` and `trimRules`. Never
 * throws; a malformed spec is an `invalid-spec` failure naming the problem.
 * Build-time catalog validation calls this for every entry (task 3.10).
 */
export function compileTrimSpec(source: TrimSource): CompileResult {
  const fields: readonly FieldPath[] = source.fields;
  if (fields.length === 0) return specError("no fields to keep");
  let root: MutableNode | undefined;
  for (const field of fields) {
    const parsed = parsePath(field, true);
    if (!parsed.ok) return specError(parsed.message);
    for (const steps of parsed.paths) {
      const next = insert(root, steps, 0);
      if (typeof next === "string") return specError(`"${field}": ${next}`);
      root = next;
    }
  }
  if (root === undefined) return specError("no fields to keep");

  for (const [path, max] of Object.entries(source.trimRules?.maxItems ?? {})) {
    if (!Number.isSafeInteger(max) || max < 1) {
      return specError(`maxItems "${path}": ${String(max)} is not a whole number of at least 1`);
    }
    const parsed = parsePath(path, false);
    if (!parsed.ok) return specError(`maxItems ${parsed.message}`);
    const [parsedSteps] = parsed.paths;
    if (parsedSteps === undefined) return specError(`maxItems "${path}": empty path`);
    // A cap names an array, so a final `[]` is optional: `features` and
    // `features[]` are the same cap, and the root array is written `[]`.
    const steps = parsedSteps.at(-1)?.t === "each" ? parsedSteps.slice(0, -1) : parsedSteps;
    const node = findNode(root, steps);
    if (typeof node === "string") return specError(`maxItems "${path}" ${node}`);
    if (node.kind !== "leaf" && node.kind !== "each") {
      return specError(`maxItems "${path}" names ${node.kind === "keys" ? "an object" : "indexed items"}, not an array`);
    }
    node.cap = max;
  }
  return { ok: true, spec: { root: freeze(root) } };
}

// ---------------------------------------------------------------------------
// Projection

/** Mutable JSON used while trimming; assignable to the readonly JsonValue. */
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

type Projected = { readonly ok: true; readonly value: Json } | { readonly ok: false; readonly error: TrimError };

function fail(kind: TrimErrorKind, path: string, message: string): { readonly ok: false; readonly error: TrimError } {
  return { ok: false, error: { kind, path, message } };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

function shown(path: string): string {
  return path === "" ? "the response" : `"${path}"`;
}

function keyPath(at: string, key: string): string {
  return at === "" ? key : `${at}.${key}`;
}

/**
 * Deep-copies a JSON value into fresh plain objects and arrays, or returns
 * undefined for anything JSON cannot represent unchanged. Objects are built
 * with Object.fromEntries so a `__proto__` key stays an ordinary own key.
 */
function copyJson(value: unknown, ancestors: Set<object>): Json | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "object") return undefined;
  if (ancestors.has(value)) return undefined;
  if (Array.isArray(value)) {
    ancestors.add(value);
    const out: Json[] = [];
    for (const entry of value as readonly unknown[]) {
      // The array iterator visits holes as undefined, which is then rejected.
      const item = copyJson(entry, ancestors);
      if (item === undefined) return undefined;
      out.push(item);
    }
    ancestors.delete(value);
    return out;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  ancestors.add(value);
  const entries: [string, Json][] = [];
  for (const key of Object.keys(value)) {
    const item = copyJson((value as Readonly<Record<string, unknown>>)[key], ancestors);
    if (item === undefined) return undefined;
    entries.push([key, item]);
  }
  ancestors.delete(value);
  return Object.fromEntries(entries);
}

function project(node: TrimSpecNode, value: unknown, at: string): Projected {
  switch (node.kind) {
    case "leaf": {
      let kept = value;
      if (node.cap !== undefined) {
        if (!Array.isArray(value)) return fail("wrong-shape", at, `expected an array at ${shown(at)} but found ${describe(value)}`);
        kept = value.slice(0, node.cap);
      }
      const copy = copyJson(kept, new Set());
      if (copy === undefined) return fail("not-json", at, `${shown(at)} is not a JSON value`);
      return { ok: true, value: copy };
    }
    case "keys": {
      if (!isRecord(value)) return fail("wrong-shape", at, `expected an object at ${shown(at)} but found ${describe(value)}`);
      const entries: [string, Json][] = [];
      for (const [key, child] of node.children) {
        const path = keyPath(at, key);
        if (!Object.hasOwn(value, key)) return fail("missing-field", path, `missing field "${path}"`);
        const projected = project(child, value[key], path);
        if (!projected.ok) return projected;
        entries.push([key, projected.value]);
      }
      return { ok: true, value: Object.fromEntries(entries) };
    }
    case "each": {
      if (!Array.isArray(value)) return fail("wrong-shape", at, `expected an array at ${shown(at)} but found ${describe(value)}`);
      const items: readonly unknown[] = value;
      const count = node.cap === undefined ? items.length : Math.min(node.cap, items.length);
      const out: Json[] = [];
      for (let i = 0; i < count; i++) {
        const projected = project(node.child, items[i], `${at}[${i}]`);
        if (!projected.ok) return projected;
        out.push(projected.value);
      }
      return { ok: true, value: out };
    }
    case "indices": {
      if (!Array.isArray(value)) return fail("wrong-shape", at, `expected an array at ${shown(at)} but found ${describe(value)}`);
      const items: readonly unknown[] = value;
      const out: Json[] = [];
      for (const [index, child] of node.children) {
        const path = `${at}[${index}]`;
        if (index >= items.length) return fail("missing-field", path, `missing field "${path}"`);
        const projected = project(child, items[index], path);
        if (!projected.ok) return projected;
        out.push(projected.value);
      }
      return { ok: true, value: out };
    }
  }
}

// ---------------------------------------------------------------------------
// Byte budget

/**
 * UTF-8 byte length of a string, matching TextEncoder: a surrogate pair is 4
 * bytes and a lone surrogate counts as U+FFFD (3 bytes). `JSON.stringify`
 * escapes lone surrogates, so serialised samples never contain one.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** UTF-8 byte length of a JSON value's `JSON.stringify` form (R1.5). */
export function serialisedByteLength(value: JsonValue): number {
  return utf8ByteLength(JSON.stringify(value));
}

/** An array in the projected sample, with its nearest enclosing array for liveness checks. */
interface ArrayRecord {
  readonly items: Json[];
  readonly parent: ArrayRecord | undefined;
  /** Index, in `parent.items`, of the item that contains this array. */
  readonly indexInParent: number;
  /** Document order (depth-first, pre-order), the tie-breaker. */
  readonly order: number;
}

function collectArrays(value: Json, parent: ArrayRecord | undefined, indexInParent: number, out: ArrayRecord[]): void {
  if (Array.isArray(value)) {
    const record: ArrayRecord = { items: value, parent, indexInParent, order: out.length };
    out.push(record);
    value.forEach((item, i) => {
      collectArrays(item, record, i, out);
    });
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectArrays(item, parent, indexInParent, out);
  }
}

/** False once an enclosing array has dropped the item that holds this array. */
function stillPresent(record: ArrayRecord): boolean {
  for (let r = record; r.parent !== undefined; r = r.parent) {
    if (r.indexInParent >= r.parent.items.length) return false;
  }
  return true;
}

/** Heap order: longest array first, then earliest in document order. */
function before(a: ArrayRecord, b: ArrayRecord): boolean {
  return a.items.length !== b.items.length ? a.items.length > b.items.length : a.order < b.order;
}

function heapPush(heap: ArrayRecord[], record: ArrayRecord): void {
  heap.push(record);
  let i = heap.length - 1;
  while (i > 0) {
    const up = (i - 1) >> 1;
    const parent = heap[up];
    if (parent === undefined || !before(record, parent)) break;
    heap[i] = parent;
    i = up;
  }
  heap[i] = record;
}

function heapPop(heap: ArrayRecord[]): ArrayRecord | undefined {
  const top = heap[0];
  const last = heap.pop();
  if (top === undefined || last === undefined || heap.length === 0) return top;
  let i = 0;
  for (;;) {
    const l = 2 * i + 1;
    const r = l + 1;
    let best = last;
    let at = i;
    const left = heap[l];
    const right = heap[r];
    if (left !== undefined && before(left, best)) {
      best = left;
      at = l;
    }
    if (right !== undefined && before(right, best)) {
      best = right;
      at = r;
    }
    if (at === i) break;
    heap[i] = best;
    i = at;
  }
  heap[i] = last;
  return top;
}

/**
 * Removes trailing array items, always from the longest array still in the
 * sample (ties: first in document order), until the serialised sample fits.
 * Every array keeps a prefix of its items. The running size is updated by
 * subtracting each removed item's own bytes plus its comma, so the cost is
 * proportional to the sample, not to the sample times the items removed.
 */
function fitBudget(sample: Json, limit: number): TrimResult {
  let bytes = utf8ByteLength(JSON.stringify(sample));
  let droppedItems = 0;
  if (bytes > limit) {
    const arrays: ArrayRecord[] = [];
    collectArrays(sample, undefined, 0, arrays);
    const heap: ArrayRecord[] = [];
    for (const record of arrays) if (record.items.length > 0) heapPush(heap, record);
    while (bytes > limit) {
      const record = heapPop(heap);
      if (record === undefined) {
        return fail(
          "too-large",
          "",
          `sample is ${bytes} bytes with every array emptied; the limit is ${limit} bytes`,
        );
      }
      if (!stillPresent(record)) continue;
      const item = record.items.pop();
      if (item === undefined) continue;
      bytes -= utf8ByteLength(JSON.stringify(item)) + (record.items.length > 0 ? 1 : 0);
      droppedItems++;
      if (record.items.length > 0) heapPush(heap, record);
    }
  }
  return { ok: true, sample, bytes, droppedItems };
}

// ---------------------------------------------------------------------------
// Entry points

/**
 * Builds a Trimmed_Sample from a parsed upstream response with a compiled
 * spec. Pure, deterministic and total; see `trimSample`.
 */
export function applyTrimSpec(spec: TrimSpec, response: unknown): TrimResult {
  try {
    const projected = project(spec.root, response, "");
    if (!projected.ok) return projected;
    return fitBudget(projected.value, TRIMMED_SAMPLE_MAX_BYTES);
  } catch (error: unknown) {
    // Totality boundary. Parsed JSON cannot throw here; this catches only
    // engine-level failures on hostile non-JSON input (a throwing Proxy, or a
    // nesting depth that exhausts the stack) and reports them as data.
    const reason = error instanceof Error ? error.name : "unknown error";
    return fail("not-json", "", `the response could not be read (${reason})`);
  }
}

/**
 * Builds the Trimmed_Sample for one Catalog_Entry from a parsed upstream
 * response (R10.3), applying the entry's caps (R2.6) and the 1,536-byte
 * budget (R1.5, R10.4).
 *
 * Steps:
 * 1. Keep only the values named by `entry.fields`, rebuilding the same
 *    nesting. Object keys come out in the order the fields list first names
 *    them. A missing key or index is a `missing-field` failure; a value of the
 *    wrong JSON type on a path is a `wrong-shape` failure (R10.5).
 * 2. Apply `trimRules.maxItems` caps by keeping each capped array's first
 *    items. Items past a cap are never read, so they cannot cause a failure.
 * 3. While `JSON.stringify(sample)` exceeds 1,536 UTF-8 bytes, drop the last
 *    item of the longest array (ties: first in document order). If the sample
 *    is still too large with every array empty, return `too-large`.
 *
 * Field-path syntax (`FieldPath` in types.ts): dotted keys; `[]` for every
 * item of an array; `[n]` for index n (several indices of one array come out
 * as a compact array in ascending index order); a final `{a,b}` group for
 * sibling keys. Two paths may not overlap (one a prefix of the other) or
 * disagree about the shape at a step. Examples for the catalog:
 *
 * - USGS all_day GeoJSON:
 *   `fields: ["features[].properties.{mag,place,time}"]`
 *   gives `{ features: [{ properties: { mag, place, time } }, …] }`, with
 *   trailing earthquakes dropped to fit. Add
 *   `trimRules: { maxItems: { features: 10 } }` to keep only the first ten.
 * - NOAA planetary K-index as an array of objects:
 *   `fields: ["[].{time_tag,Kp}"]`. As an array of arrays whose first row is
 *   the header: `fields: ["[][0]", "[][1]"]` keeps columns 0 and 1 of every
 *   row, header included. Both keep the oldest rows first, because only
 *   trailing items are dropped; prefer a URL whose leading rows are the ones
 *   worth keeping.
 * - NOAA Tides (`datagetter`, JSON): `fields: ["data[].{t,v}"]`; add
 *   `"metadata.name"` to keep the station name.
 * - PoetryDB title search (an array of poems):
 *   `fields: ["[].{title,author,lines}"]`,
 *   `trimRules: { maxItems: { "[]": 1, "[].lines": 12 } }`
 *   keeps one poem and at most 12 lines (R2.6).
 * - A plain object: `fields: ["rates.{EUR,GBP,JPY,INR}", "base", "date"]`.
 */
export function trimSample(entry: TrimSource, response: unknown): TrimResult {
  const compiled = compileTrimSpec(entry);
  if (!compiled.ok) return compiled;
  return applyTrimSpec(compiled.spec, response);
}
