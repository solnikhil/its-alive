// Build-time catalog validation (R1.2, R1.3, R1.4, R1.5, R1.6, R6.3).
//
// `validateCatalog` checks the Catalog, the Worked_Examples and the files in
// `catalog/fossils/` and returns every problem it finds, each naming its
// offender: an entry id, a Pair key (`<smaller id>+<larger id>`) or a file
// name. It is pure: the caller loads the files and hashes their bytes, so
// this module stays in shared code with no platform APIs (tech.md). The Node
// entry point is `scripts/validate-catalog.ts`, the first step of
// `npm run build`, which fails when the list is not empty.
//
// Departure from design.md ("validate.ts ... throws"): it returns a list
// instead of throwing on the first problem, so one build run reports every
// problem. The script turns a non-empty list into a failing exit status.
//
// Checks beyond R1 and R6, all cheap and all about the same files:
// - each entry's `fields` and `trimRules` compile (`compileTrimSpec`);
// - each saved sample re-trims to itself under its entry's spec, so a Fossil
//   cannot drift from `fields` after the spec changes;
// - `<id>.tested.json` names the entry's current URLs and the SHA-256 of the
//   exact sample bytes, so a hand edit or a half-finished refresh shows up;
// - Dead_Cards have no Fossil, Second_Sample or test record (R3.3) and do
//   have `<id>.dead.json` recording the fixed URL in the Catalog (R3.2);
// - every URL string in a sample is on the entry's Allowed_Image_Hosts, which
//   is what lets the Block_Checker (R20.7) and Media_Proxy (R11.4) trust
//   sample URLs;
// - JokeAPI URLs carry `safe-mode` (R2.7) and Cleveland URLs `cc0=1` (R2.8),
//   matched by host so a renamed entry is still checked;
// - exactly twelve Live_Cards and three Dead_Cards (R2.1, R3.1).

import { isDataTypeTag, isJoinTag, isMood } from "../creature-contract.ts";
import { applyTrimSpec, compileTrimSpec, serialisedByteLength, TRIMMED_SAMPLE_MAX_BYTES, type TrimSpec } from "../trim.ts";
import type { CatalogEntry, JsonValue } from "../types.ts";
import { fossilFileName, parseFossilFileName, type CatalogSampleFileKind } from "./fossil-files.ts";
import { workedExampleKey } from "./worked-examples.ts";

// ---------------------------------------------------------------------------
// Public types

/** One file from the fossils directory, as loaded by the caller. */
export interface CatalogFile {
  /** The file name only, e.g. `dog-ceo.fossil.json`. */
  readonly name: string;
  /** The file's bytes decoded as UTF-8. */
  readonly text: string;
  /** Lowercase hex SHA-256 of the file's exact bytes, computed by the caller. */
  readonly sha256: string;
}

export interface CatalogValidationInput {
  /** The Catalog. Typed loosely: entries are checked field by field at run time (R1.6). */
  readonly catalog: readonly unknown[];
  /** The Worked_Examples, keyed by sorted id pair. */
  readonly workedExamples: Readonly<Record<string, unknown>>;
  /** Every file in the fossils directory. */
  readonly files: readonly CatalogFile[];
}

export const CATALOG_ERROR_CODES = [
  "catalog-count",
  "duplicate-id",
  "missing-field",
  "invalid-field",
  "invalid-trim-spec",
  "url-filter",
  "missing-file",
  "unexpected-file",
  "invalid-json",
  "sample-too-large",
  "sample-not-trimmed",
  "second-equals-fossil",
  "sample-url-host",
  "test-record",
  "hash-mismatch",
  "dead-record",
  "missing-worked-example",
  "unexpected-worked-example",
] as const;
export type CatalogErrorCode = (typeof CATALOG_ERROR_CODES)[number];

export interface CatalogValidationError {
  readonly code: CatalogErrorCode;
  /** The offender: an entry id (or `entry #<index>`), a Pair key, a file name, or `catalog`. */
  readonly subject: string;
  readonly message: string;
}

/** Twelve Live_Cards (R2.1) and three Dead_Cards (R3.1). */
export const EXPECTED_LIVE_CARDS = 12;
export const EXPECTED_DEAD_CARDS = 3;

/** One line per error: `<subject>: <message> [<code>]`. */
export function formatCatalogError(error: CatalogValidationError): string {
  return `${error.subject}: ${error.message} [${error.code}]`;
}

// ---------------------------------------------------------------------------
// Small helpers

type Report = (code: CatalogErrorCode, subject: string, message: string) => void;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
// scheme, host (no userinfo), optional port, then end or path/query/fragment.
const HTTP_URL = /^(https?):\/\/([^/?#@:\s]+)(?::\d+)?(?:[/?#]|$)/i;

/** The lowercase host of an http(s) URL, or undefined when the text is not one. */
export function urlHost(url: string): string | undefined {
  return HTTP_URL.exec(url)?.[2]?.toLowerCase();
}

/** The query parameters of a URL as raw `[name, value]` pairs; a bare name has value undefined. */
function queryParams(url: string): readonly (readonly [string, string | undefined])[] {
  const start = url.indexOf("?");
  if (start < 0) return [];
  const end = url.indexOf("#", start);
  const query = url.slice(start + 1, end < 0 ? undefined : end);
  return query
    .split("&")
    .filter((part) => part !== "")
    .map((part) => {
      const eq = part.indexOf("=");
      return eq < 0 ? ([part, undefined] as const) : ([part.slice(0, eq), part.slice(eq + 1)] as const);
    });
}

/** Every string in a JSON value that starts with http:// or https://, with its path in the sample. */
function urlStrings(value: unknown, path: string, out: { path: string; url: string }[]): void {
  if (typeof value === "string") {
    if (/^https?:\/\//i.test(value)) out.push({ path: path === "" ? "(root)" : path, url: value });
  } else if (Array.isArray(value)) {
    value.forEach((item: unknown, index) => {
      urlStrings(item, `${path}[${index}]`, out);
    });
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) urlStrings(child, path === "" ? key : `${path}.${key}`, out);
  }
}

function parseJson(text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error: unknown) {
    return { ok: false, message: error instanceof Error ? error.message : "unreadable JSON" };
  }
}

// ---------------------------------------------------------------------------
// Entries (R1.1, R1.2, R1.6, R2.1, R2.7, R2.8, R3.1)

/** What the file and pair checks need from an entry that has a usable id. */
interface KnownEntry {
  readonly id: string;
  readonly alive: boolean | undefined;
  readonly url: string | undefined;
  readonly secondUrl: string | undefined;
  readonly spec: TrimSpec | undefined;
  readonly allowedImageHosts: readonly string[];
}

/** The R1.1 fields every entry must carry, in the order R1.1 lists them. */
const REQUIRED_FIELDS = [
  "id",
  "name",
  "description",
  "url",
  "fields",
  "secondUrl",
  "allowedImageHosts",
  "creditLine",
  "dataTypeTags",
  "moodTags",
  "joinTags",
  "alive",
] as const satisfies readonly (keyof CatalogEntry)[];

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** URL rules for APIs whose terms or content need a fixed filter, matched by host. */
const URL_FILTERS: readonly { readonly host: string; readonly param: string; readonly value: string | undefined; readonly why: string }[] = [
  { host: "v2.jokeapi.dev", param: "safe-mode", value: undefined, why: "JokeAPI URLs must enable safe-mode (R2.7)" },
  { host: "openaccess-api.clevelandart.org", param: "cc0", value: "1", why: "Cleveland Museum of Art URLs must carry cc0=1 (R2.8)" },
];

function checkTagList(
  entry: Readonly<Record<string, unknown>>,
  field: "dataTypeTags" | "moodTags" | "joinTags",
  isTag: (value: unknown) => boolean,
  allowEmpty: boolean,
  subject: string,
  report: Report,
): void {
  const tags = entry[field];
  if (!Array.isArray(tags)) {
    report("invalid-field", subject, `${field} must be an array`);
    return;
  }
  if (!allowEmpty && tags.length === 0) report("invalid-field", subject, `${field} must not be empty`);
  tags.forEach((tag: unknown, index) => {
    if (!isTag(tag)) report("invalid-field", subject, `${field}[${index}] ${typeof tag === "string" ? JSON.stringify(tag) : typeof tag} is not a known tag`);
  });
  if (new Set(tags).size !== tags.length) report("invalid-field", subject, `${field} repeats a tag`);
}

function checkUrl(value: unknown, field: "url" | "secondUrl", subject: string, report: Report): string | undefined {
  if (typeof value !== "string") return undefined; // reported as missing or invalid already
  if (urlHost(value) === undefined) {
    report("invalid-field", subject, `${field} ${JSON.stringify(value)} is not an http(s) URL`);
    return undefined;
  }
  for (const filter of URL_FILTERS) {
    if (urlHost(value) !== filter.host) continue;
    const ok = queryParams(value).some(([name, paramValue]) => name === filter.param && (filter.value === undefined || paramValue === filter.value));
    if (!ok) report("url-filter", subject, `${field} ${JSON.stringify(value)}: ${filter.why}`);
  }
  return value;
}

/** Checks one entry and returns what the later checks need, or undefined when it has no usable id. */
function checkEntry(value: unknown, index: number, report: Report): KnownEntry | undefined {
  if (!isRecord(value)) {
    report("invalid-field", `entry #${index}`, "is not an object");
    return undefined;
  }
  const id = isNonEmptyString(value.id) ? value.id : undefined;
  const subject = id ?? `entry #${index}`;

  for (const field of REQUIRED_FIELDS) {
    if (!(field in value) || value[field] === undefined || value[field] === null) report("missing-field", subject, `is missing ${field}`);
  }

  for (const field of ["id", "name", "description"] as const) {
    const text = value[field];
    if (text !== undefined && text !== null && !isNonEmptyString(text)) report("invalid-field", subject, `${field} must be a non-empty string`);
  }
  if (typeof value.description === "string" && /[\r\n]/.test(value.description)) {
    report("invalid-field", subject, "description must be one line");
  }
  for (const field of ["url", "secondUrl"] as const) {
    const url = value[field];
    if (url !== undefined && url !== null && typeof url !== "string") report("invalid-field", subject, `${field} must be a string`);
  }
  const url = checkUrl(value.url, "url", subject, report);
  const secondUrl = checkUrl(value.secondUrl, "secondUrl", subject, report);
  if (url !== undefined && url === secondUrl) report("invalid-field", subject, "secondUrl must differ from url");

  let spec: TrimSpec | undefined;
  const fields = value.fields;
  if (fields !== undefined && fields !== null) {
    if (!Array.isArray(fields) || fields.length === 0 || !fields.every(isNonEmptyString)) {
      report("invalid-field", subject, "fields must be a non-empty array of field paths");
    } else {
      const compiled = compileTrimSpec(value as unknown as CatalogEntry);
      if (compiled.ok) spec = compiled.spec;
      else report("invalid-trim-spec", subject, `fields/trimRules do not compile: ${compiled.error.message}`);
    }
  }

  let allowedImageHosts: readonly string[] = [];
  const hosts = value.allowedImageHosts;
  if (hosts !== undefined && hosts !== null) {
    if (!Array.isArray(hosts) || !hosts.every((host: unknown) => typeof host === "string" && HOSTNAME.test(host))) {
      report("invalid-field", subject, "allowedImageHosts must be an array of lowercase hostnames");
    } else {
      allowedImageHosts = hosts as readonly string[];
    }
  }

  const credit = value.creditLine;
  if (credit !== undefined && credit !== null) {
    if (!isRecord(credit) || !isNonEmptyString(credit.text)) {
      report("invalid-field", subject, "creditLine.text must be a non-empty string");
    } else if (credit.link !== undefined && !(typeof credit.link === "string" && urlHost(credit.link) !== undefined)) {
      report("invalid-field", subject, "creditLine.link must be an http(s) URL when present");
    }
  }

  // A missing list is already reported as missing-field.
  if (isPresent(value.dataTypeTags)) checkTagList(value, "dataTypeTags", isDataTypeTag, false, subject, report);
  if (isPresent(value.moodTags)) checkTagList(value, "moodTags", isMood, false, subject, report);
  if (isPresent(value.joinTags)) checkTagList(value, "joinTags", isJoinTag, true, subject, report);

  const alive = value.alive;
  if (alive !== undefined && alive !== null && typeof alive !== "boolean") report("invalid-field", subject, "alive must be true or false");

  if (id === undefined) return undefined;
  return { id, alive: typeof alive === "boolean" ? alive : undefined, url, secondUrl, spec, allowedImageHosts };
}

// ---------------------------------------------------------------------------
// Saved samples and test records (R1.3, R1.4, R1.5, R3.2, R3.3)

/** Checks one Fossil or Second_Sample file; returns its parsed value when it is JSON. */
function checkSample(entry: KnownEntry, file: CatalogFile, what: string, report: Report): unknown {
  const parsed = parseJson(file.text);
  if (!parsed.ok) {
    report("invalid-json", file.name, `${what} for ${entry.id} is not JSON: ${parsed.message}`);
    return undefined;
  }
  const sample = parsed.value;

  const bytes = serialisedByteLength(sample as JsonValue);
  if (bytes > TRIMMED_SAMPLE_MAX_BYTES) {
    report("sample-too-large", file.name, `${what} for ${entry.id} is ${bytes} bytes, over the ${TRIMMED_SAMPLE_MAX_BYTES}-byte limit (R1.5)`);
  } else if (entry.spec !== undefined) {
    // A saved sample is already trimmed, so trimming it again under the
    // entry's current spec must give it back unchanged. Anything else means
    // `fields` or `trimRules` changed after the sample was captured.
    const again = applyTrimSpec(entry.spec, sample);
    if (!again.ok) {
      report("sample-not-trimmed", file.name, `${what} for ${entry.id} does not match the entry's fields: ${again.error.message}; re-run the Resurrect_Script`);
    } else if (JSON.stringify(again.sample) !== JSON.stringify(sample)) {
      report("sample-not-trimmed", file.name, `${what} for ${entry.id} changes when re-trimmed with the entry's fields and trimRules; re-run the Resurrect_Script`);
    }
  }

  const urls: { path: string; url: string }[] = [];
  urlStrings(sample, "", urls);
  for (const { path, url } of urls) {
    const host = urlHost(url);
    if (host === undefined || !entry.allowedImageHosts.includes(host)) {
      report(
        "sample-url-host",
        file.name,
        `${path} ${JSON.stringify(url)} is on host ${host ?? "(unreadable)"}, not in ${entry.id}'s allowedImageHosts [${entry.allowedImageHosts.join(", ")}]`,
      );
    }
  }
  return sample;
}

function checkTestRequest(
  value: unknown,
  label: "fossil" | "second",
  expectedUrl: string | undefined,
  sampleFile: CatalogFile | undefined,
  file: CatalogFile,
  report: Report,
): void {
  if (!isRecord(value)) {
    report("test-record", file.name, `${label} must be an object`);
    return;
  }
  if (typeof value.url !== "string") report("test-record", file.name, `${label}.url must be a string`);
  else if (expectedUrl !== undefined && value.url !== expectedUrl) {
    report(
      "test-record",
      file.name,
      `${label}.url ${JSON.stringify(value.url)} is not the entry's ${label === "fossil" ? "url" : "secondUrl"} ${JSON.stringify(expectedUrl)}; re-run the Resurrect_Script`,
    );
  }
  const status = value.httpStatus;
  if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 299) {
    report("test-record", file.name, `${label}.httpStatus must be a 2xx integer`);
  }
  const ms = value.responseMs;
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) report("test-record", file.name, `${label}.responseMs must be a non-negative number`);
  const sha = value.sha256;
  if (typeof sha !== "string" || !HEX_SHA256.test(sha)) {
    report("test-record", file.name, `${label}.sha256 must be 64 lowercase hex digits`);
  } else if (sampleFile !== undefined && sha !== sampleFile.sha256) {
    report("hash-mismatch", sampleFile.name, `SHA-256 is ${sampleFile.sha256} but ${file.name} recorded ${sha}; the file was edited by hand or a refresh did not finish`);
  }
}

function checkTestRecord(
  entry: KnownEntry,
  file: CatalogFile,
  fossil: CatalogFile | undefined,
  second: CatalogFile | undefined,
  report: Report,
): void {
  const parsed = parseJson(file.text);
  if (!parsed.ok) {
    report("invalid-json", file.name, `test record for ${entry.id} is not JSON: ${parsed.message}`);
    return;
  }
  const record = parsed.value;
  if (!isRecord(record)) {
    report("test-record", file.name, "must be a JSON object");
    return;
  }
  if (record.entryId !== entry.id) report("test-record", file.name, `entryId must be ${JSON.stringify(entry.id)}`);
  if (typeof record.testedAt !== "string" || !ISO_UTC.test(record.testedAt)) report("test-record", file.name, "testedAt must be an ISO 8601 UTC time");
  checkTestRequest(record.fossil, "fossil", entry.url, fossil, file, report);
  checkTestRequest(record.second, "second", entry.secondUrl, second, file, report);
}

function checkDeadRequest(value: unknown, label: "fixed" | "second", expectedUrl: string | undefined, file: CatalogFile, report: Report): boolean {
  if (!isRecord(value)) {
    report("dead-record", file.name, `${label} must be an object`);
    return false;
  }
  if (typeof value.url !== "string") report("dead-record", file.name, `${label}.url must be a string`);
  else if (expectedUrl !== undefined && value.url !== expectedUrl) {
    report(
      "dead-record",
      file.name,
      `${label}.url ${JSON.stringify(value.url)} is not the entry's ${label === "fixed" ? "url" : "secondUrl"} ${JSON.stringify(expectedUrl)} (R3.2)`,
    );
  }
  const status = value.httpStatus;
  if (status !== undefined && (typeof status !== "number" || !Number.isInteger(status))) report("dead-record", file.name, `${label}.httpStatus must be an integer when present`);
  const ms = value.responseMs;
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) report("dead-record", file.name, `${label}.responseMs must be a non-negative number`);
  const error = value.error;
  if (error !== undefined && !isNonEmptyString(error)) report("dead-record", file.name, `${label}.error must be a non-empty string when present`);
  return isNonEmptyString(error);
}

function checkDeadRecord(entry: KnownEntry, file: CatalogFile, report: Report): void {
  const parsed = parseJson(file.text);
  if (!parsed.ok) {
    report("invalid-json", file.name, `dead record for ${entry.id} is not JSON: ${parsed.message}`);
    return;
  }
  const record = parsed.value;
  if (!isRecord(record)) {
    report("dead-record", file.name, "must be a JSON object");
    return;
  }
  if (record.entryId !== entry.id) report("dead-record", file.name, `entryId must be ${JSON.stringify(entry.id)}`);
  if (typeof record.testedAt !== "string" || !ISO_UTC.test(record.testedAt)) report("dead-record", file.name, "testedAt must be an ISO 8601 UTC time");
  const fixedFailed = checkDeadRequest(record.fixed, "fixed", entry.url, file, report);
  const secondFailed = checkDeadRequest(record.second, "second", entry.secondUrl, file, report);
  if (!fixedFailed && !secondFailed) report("dead-record", file.name, "records no error, so it does not show the card is dead");
}

function checkEntryFiles(entry: KnownEntry, files: ReadonlyMap<CatalogSampleFileKind, CatalogFile>, report: Report): void {
  const fossil = files.get("fossil");
  const second = files.get("second");
  const tested = files.get("tested");
  const dead = files.get("dead");

  if (entry.alive === true) {
    if (fossil === undefined) report("missing-file", entry.id, `Live_Card has no Fossil (${fossilFileName(entry.id, "fossil")}) (R1.3)`);
    if (second === undefined) report("missing-file", entry.id, `Live_Card has no Second_Sample (${fossilFileName(entry.id, "second")}) (R1.3)`);
    if (tested === undefined) report("missing-file", entry.id, `Live_Card has no test record (${fossilFileName(entry.id, "tested")})`);
    if (dead !== undefined) {
      report("unexpected-file", dead.name, `${entry.id} is a Live_Card but still has a Dead_Card record; delete it once the card is confirmed alive`);
    }
    const fossilSample = fossil === undefined ? undefined : checkSample(entry, fossil, "Fossil", report);
    const secondSample = second === undefined ? undefined : checkSample(entry, second, "Second_Sample", report);
    if (fossilSample !== undefined && secondSample !== undefined && JSON.stringify(fossilSample) === JSON.stringify(secondSample)) {
      report("second-equals-fossil", entry.id, `Second_Sample equals its Fossil; ALIVE check 3 needs them to differ (R1.4)`);
    }
    if (tested !== undefined) checkTestRecord(entry, tested, fossil, second, report);
  } else if (entry.alive === false) {
    for (const file of [fossil, second, tested]) {
      if (file !== undefined) report("unexpected-file", file.name, `${entry.id} is a Dead_Card and must have no Fossil, Second_Sample or test record (R3.3)`);
    }
    if (dead === undefined) report("missing-file", entry.id, `Dead_Card has no dead record (${fossilFileName(entry.id, "dead")}) with its last real error (R3.2)`);
    else checkDeadRecord(entry, dead, report);
  }
}

// ---------------------------------------------------------------------------
// Worked_Examples (R6.1, R6.3)

function checkWorkedExamples(liveIds: readonly string[], examples: Readonly<Record<string, unknown>>, report: Report): void {
  const expected = new Set<string>();
  for (const [i, a] of liveIds.entries()) {
    for (const b of liveIds.slice(i + 1)) {
      const key = workedExampleKey(a, b);
      expected.add(key);
      const text = Object.hasOwn(examples, key) ? examples[key] : undefined;
      if (!isNonEmptyString(text)) report("missing-worked-example", key, `live Pair ${a} and ${b} has no Worked_Example (R6.3)`);
    }
  }
  for (const key of Object.keys(examples)) {
    if (!expected.has(key)) report("unexpected-worked-example", key, "Worked_Example key is not a sorted Pair of two different Live_Card ids");
  }
}

// ---------------------------------------------------------------------------
// Entry point

/**
 * Checks the Catalog, its Worked_Examples and its fossils directory. Returns
 * every problem found, in a stable order (entries in Catalog order, then
 * files by name, then Pairs); an empty list means the catalog is valid.
 * Never throws.
 */
export function validateCatalog(input: CatalogValidationInput): readonly CatalogValidationError[] {
  const errors: CatalogValidationError[] = [];
  const report: Report = (code, subject, message) => {
    errors.push({ code, subject, message });
  };

  // Entries, ids and counts.
  const known = new Map<string, KnownEntry>();
  input.catalog.forEach((value, index) => {
    const entry = checkEntry(value, index, report);
    if (entry === undefined) return;
    if (known.has(entry.id)) report("duplicate-id", entry.id, `id is used by more than one Catalog_Entry (R1.2)`);
    else known.set(entry.id, entry);
  });
  const entries = [...known.values()];
  const live = entries.filter((entry) => entry.alive === true).length;
  const dead = entries.filter((entry) => entry.alive === false).length;
  if (live !== EXPECTED_LIVE_CARDS || dead !== EXPECTED_DEAD_CARDS) {
    report("catalog-count", "catalog", `has ${live} Live_Cards and ${dead} Dead_Cards; expected ${EXPECTED_LIVE_CARDS} and ${EXPECTED_DEAD_CARDS} (R2.1, R3.1)`);
  }

  // Files, grouped by entry.
  const byEntry = new Map<string, Map<CatalogSampleFileKind, CatalogFile>>();
  for (const file of [...input.files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const parsed = parseFossilFileName(file.name);
    if (parsed === undefined) {
      report("unexpected-file", file.name, "is not named <id>.fossil.json, <id>.second.json, <id>.tested.json or <id>.dead.json");
      continue;
    }
    if (!known.has(parsed.id)) {
      report("unexpected-file", file.name, `names ${parsed.id}, which is not a Catalog_Entry id`);
      continue;
    }
    let kinds = byEntry.get(parsed.id);
    if (kinds === undefined) {
      kinds = new Map();
      byEntry.set(parsed.id, kinds);
    }
    kinds.set(parsed.kind, file);
  }
  for (const entry of entries) checkEntryFiles(entry, byEntry.get(entry.id) ?? new Map(), report);

  // Worked_Examples for every live Pair.
  checkWorkedExamples(
    entries.filter((entry) => entry.alive === true).map((entry) => entry.id),
    input.workedExamples,
    report,
  );

  return errors;
}
