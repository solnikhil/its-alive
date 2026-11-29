// Core of the Resurrect_Script (R7), shared with the api-morgue MCP
// server's `resurrect` tool (R8.4) so both run the same re-test and return
// the same report.
//
// A re-test of one Catalog_Entry:
//
// 1. Fetches the fixed URL, then the second URL, live, each abandoned after
//    4 s (body included) and sent with the IT'S ALIVE! User-Agent (R4.1,
//    R7.1). Requests to one host are at least 1 s apart, also across entries
//    when one HostSpacer is shared (R4.2).
// 2. Trims each response with the entry's fields and rules (R10.3, R10.4).
// 3. Only when both requests succeed with every field, and the two samples
//    differ (R1.4), replaces `<id>.fossil.json` and `<id>.second.json` and
//    records the test in `<id>.tested.json` (R7.2). Anything else leaves
//    every file untouched and reports the real error (R7.3).
// 4. Reports when the result disagrees with the alive flag, and changes the
//    flag only when asked (R7.4).
//
// Decisions recorded here (task 3.5):
//
// - The re-test says "alive" only when both URLs answer with every field.
// - A Dead_Card keeps no Fossil (R3.3). If one answers again, the mismatch is
//   reported and nothing is written unless `updateAlive` turns it live first.
// - A Dead_Card that is still dead gets `<id>.dead.json`, recording the real
//   error of each request (task 3.7, R3.2). Its old record stays when it
//   answers again, until the maintainer reviews the catalog.
// - A Live_Card turned dead with `updateAlive` keeps its sample files; they
//   are tracked in git and removing them is left to the maintainer, who must
//   review the catalog anyway (the report says so).
// - Sample files are pretty-printed JSON with a trailing newline, for
//   readable diffs. The 1,536-byte budget applies to the compact
//   `JSON.stringify` form, as everywhere else (R1.5).

import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleepFor } from "node:timers/promises";
import { inspect } from "node:util";
import {
  DEAD_CARD_FILE_KIND,
  fossilFileName,
  trimSample,
  UPSTREAM_HOST_SPACING_MS,
  UPSTREAM_TIMEOUT_MS,
  UPSTREAM_USER_AGENT,
  type CatalogEntry,
  type DeadCardTestRecord,
  type DeadCardTestRequest,
  type FossilTestRecord,
  type IsoTimestamp,
  type TrimmedSample,
} from "@its-alive/shared";
import { setAliveFlag } from "./alive-flag.ts";
import { writeFilesAtomically } from "./atomic-write.ts";

/** Responses larger than this are refused rather than read into memory. */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Time and politeness

export interface Clock {
  /** Wall-clock time, for `testedAt`. */
  now(): Date;
  /** Monotonic milliseconds, for response times and spacing. */
  monotonicMs(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => new Date(),
  monotonicMs: () => performance.now(),
  sleep: async (ms) => {
    await sleepFor(ms);
  },
};

/**
 * Keeps requests to one host at least `spacingMs` apart, measured from the
 * end of the previous request to the start of the next (R4.2). Callers make
 * requests one at a time; share one spacer across a whole run.
 */
export class HostSpacer {
  readonly #clock: Clock;
  readonly #spacingMs: number;
  readonly #lastEnd = new Map<string, number>();

  constructor(clock: Clock = systemClock, spacingMs: number = UPSTREAM_HOST_SPACING_MS) {
    this.#clock = clock;
    this.#spacingMs = spacingMs;
  }

  /** Waits until a request to `host` may start. */
  async before(host: string): Promise<void> {
    const last = this.#lastEnd.get(host);
    if (last === undefined) return;
    const wait = last + this.#spacingMs - this.#clock.monotonicMs();
    if (wait > 0) await this.#clock.sleep(wait);
  }

  /** Records that a request to `host` has just finished. */
  after(host: string): void {
    this.#lastEnd.set(host, this.#clock.monotonicMs());
  }
}

// ---------------------------------------------------------------------------
// One request

export type RequestRole = "fixed" | "second";

export type RequestReport =
  | {
      readonly role: RequestRole;
      readonly url: string;
      readonly ok: true;
      readonly httpStatus: number;
      readonly responseMs: number;
      readonly sample: TrimmedSample;
      /** UTF-8 bytes of the compact sample (at most 1,536). */
      readonly sampleBytes: number;
    }
  | {
      readonly role: RequestRole;
      readonly url: string;
      readonly ok: false;
      /** Absent when no HTTP response arrived (network error, timeout). */
      readonly httpStatus: number | undefined;
      readonly responseMs: number;
      /** The real error text (R7.3). */
      readonly error: string;
    };

export interface RequestContext {
  readonly fetch: typeof fetch;
  readonly clock: Clock;
  readonly spacer: HostSpacer;
  readonly timeoutMs: number;
}

function formatSeconds(ms: number): string {
  return `${String(Number((ms / 1000).toFixed(3)))} s`;
}

/**
 * The real error text for a failed fetch: every message in the `cause`
 * chain, with system error codes, e.g.
 * `fetch failed: certificate has expired (CERT_HAS_EXPIRED)`.
 */
export function describeFetchError(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && error.name === "TimeoutError") return `timed out after ${formatSeconds(timeoutMs)}`;
  const parts: string[] = [];
  const seen = new Set<unknown>();
  for (let current: unknown = error; current !== undefined && current !== null && !seen.has(current); ) {
    seen.add(current);
    if (current instanceof Error) {
      if (current.name === "TimeoutError") return `timed out after ${formatSeconds(timeoutMs)}`;
      const code = (current as { readonly code?: unknown }).code;
      const message = current.message === "" ? current.name : current.message;
      parts.push(typeof code === "string" && !message.includes(code) ? `${message} (${code})` : message);
      current = current.cause;
    } else {
      parts.push(typeof current === "string" ? current : inspect(current));
      break;
    }
  }
  return parts.length === 0 ? "unknown fetch error" : parts.join(": ");
}

async function readBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new Error(`response is ${String(declared)} bytes, over the ${String(MAX_RESPONSE_BYTES)}-byte limit`);
  }
  if (response.body === null) return "";
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error(`response is over the ${String(MAX_RESPONSE_BYTES)}-byte limit`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Fetches one URL live and trims the response for `entry`. Never throws. */
export async function fetchAndTrim(entry: CatalogEntry, role: RequestRole, url: string, ctx: RequestContext): Promise<RequestReport> {
  const host = new URL(url).host;
  await ctx.spacer.before(host);
  const started = ctx.clock.monotonicMs();
  let httpStatus: number | undefined;
  let outcome: { readonly sample: TrimmedSample; readonly sampleBytes: number } | { readonly error: string };
  try {
    const response = await ctx.fetch(url, {
      headers: { "user-agent": UPSTREAM_USER_AGENT, accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(ctx.timeoutMs),
    });
    httpStatus = response.status;
    const text = await readBody(response);
    if (!response.ok) {
      outcome = { error: `HTTP ${`${String(response.status)} ${response.statusText}`.trim()}` };
    } else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
        const trimmed = trimSample(entry, parsed);
        outcome = trimmed.ok ? { sample: trimmed.sample, sampleBytes: trimmed.bytes } : { error: trimmed.error.message };
      } catch (error: unknown) {
        outcome = { error: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
      }
    }
  } catch (error: unknown) {
    outcome = { error: describeFetchError(error, ctx.timeoutMs) };
  } finally {
    ctx.spacer.after(host);
  }
  const responseMs = Math.round(ctx.clock.monotonicMs() - started);
  if ("error" in outcome) return { role, url, ok: false, httpStatus, responseMs, error: outcome.error };
  if (httpStatus === undefined) return { role, url, ok: false, httpStatus, responseMs, error: "no HTTP status" };
  return { role, url, ok: true, httpStatus, responseMs, ...outcome };
}

// ---------------------------------------------------------------------------
// One entry

export interface RetestOptions {
  /** Directory holding `<id>.fossil.json`, `<id>.second.json` and `<id>.tested.json`. */
  readonly fossilDir: string;
  /** The entries.ts file to edit when `updateAlive` changes a flag. */
  readonly entriesPath: string;
  /** Change the alive flag to match the re-test (R7.4). */
  readonly updateAlive: boolean;
  readonly fetch?: typeof fetch;
  readonly clock?: Clock;
  /** Share one across every entry of a run so host spacing holds across entries. */
  readonly spacer?: HostSpacer;
  readonly timeoutMs?: number;
}

export interface RetestReport {
  readonly entryId: string;
  readonly name: string;
  readonly testedAt: IsoTimestamp;
  readonly requests: readonly [RequestReport, RequestReport];
  /** The alive flag before the re-test. */
  readonly aliveFlag: boolean;
  /** True when both URLs answered with every field to keep. */
  readonly retestAlive: boolean;
  readonly aliveFlagUpdated: boolean;
  readonly fossilRefreshed: boolean;
  /** True when `<id>.dead.json` was written with this re-test's errors. */
  readonly deadRecordWritten: boolean;
  /** Why the Fossil was not refreshed, mismatches, and follow-ups for the maintainer. */
  readonly notes: readonly string[];
  /** False when the maintainer should look at this entry (drives the exit status). */
  readonly asExpected: boolean;
}

function sampleFileText(sample: TrimmedSample): string {
  return `${JSON.stringify(sample, null, 2)}\n`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function describeFlag(alive: boolean): string {
  return alive ? "alive (Live_Card)" : "dead (Dead_Card)";
}

function deadRequest(request: RequestReport): DeadCardTestRequest {
  const base = request.httpStatus === undefined ? { url: request.url, responseMs: request.responseMs } : { url: request.url, httpStatus: request.httpStatus, responseMs: request.responseMs };
  return request.ok ? base : { ...base, error: request.error };
}

/** Re-tests one Catalog_Entry live; see the module comment. Throws only when writing files or the flag fails. */
export async function retestEntry(entry: CatalogEntry, options: RetestOptions): Promise<RetestReport> {
  const clock = options.clock ?? systemClock;
  const ctx: RequestContext = {
    fetch: options.fetch ?? globalThis.fetch,
    clock,
    spacer: options.spacer ?? new HostSpacer(clock),
    timeoutMs: options.timeoutMs ?? UPSTREAM_TIMEOUT_MS,
  };
  const testedAt = clock.now().toISOString();
  const fixed = await fetchAndTrim(entry, "fixed", entry.url, ctx);
  const second = await fetchAndTrim(entry, "second", entry.secondUrl, ctx);
  const notes: string[] = [];

  const retestAlive = fixed.ok && second.ok;
  let aliveAfter = entry.alive;
  let aliveFlagUpdated = false;
  if (retestAlive !== entry.alive) {
    if (options.updateAlive) {
      await setAliveFlag(options.entriesPath, entry.id, retestAlive);
      aliveAfter = retestAlive;
      aliveFlagUpdated = true;
      notes.push(
        `alive flag changed from ${describeFlag(entry.alive)} to ${describeFlag(retestAlive)} in entries.ts; ` +
          "review its comments, its Deck section and the 12 live / 3 dead counts (R2.1, R3.1)",
      );
      if (!retestAlive) notes.push("its Fossil and Second_Sample files were kept; a Dead_Card holds no Fossil (R3.3), so remove them on review");
    } else {
      notes.push(
        `MISMATCH: the alive flag says ${describeFlag(entry.alive)} but the re-test says ${retestAlive ? "alive" : "dead"}; ` +
          "the flag is unchanged (pass --update-alive to change it)",
      );
    }
  }

  let fossilRefreshed = false;
  if (fixed.ok && second.ok) {
    const fossilText = sampleFileText(fixed.sample);
    const secondText = sampleFileText(second.sample);
    if (!aliveAfter) {
      notes.push("not refreshed: a Dead_Card keeps no Fossil (R3.3)");
    } else if (JSON.stringify(fixed.sample) === JSON.stringify(second.sample)) {
      notes.push("not refreshed: the Second_Sample is identical to the Fossil (R1.4); choose a different second URL");
    } else {
      const record: FossilTestRecord = {
        entryId: entry.id,
        testedAt,
        fossil: { url: fixed.url, httpStatus: fixed.httpStatus, responseMs: fixed.responseMs, sha256: sha256(fossilText) },
        second: { url: second.url, httpStatus: second.httpStatus, responseMs: second.responseMs, sha256: sha256(secondText) },
      };
      // The test record goes last: it names the hashes of the files it vouches for.
      await writeFilesAtomically([
        { path: join(options.fossilDir, fossilFileName(entry.id, "fossil")), text: fossilText },
        { path: join(options.fossilDir, fossilFileName(entry.id, "second")), text: secondText },
        { path: join(options.fossilDir, fossilFileName(entry.id, "tested")), text: `${JSON.stringify(record, null, 2)}\n` },
      ]);
      fossilRefreshed = true;
    }
  } else if (aliveAfter) {
    notes.push("not refreshed: the existing Fossil and Second_Sample are unchanged");
  }

  // A Dead_Card that is still dead gets its real errors recorded (R3.2): the
  // fixed URL it was last tested at and what each request said.
  let deadRecordWritten = false;
  if (!aliveAfter && !retestAlive) {
    const record: DeadCardTestRecord = { entryId: entry.id, testedAt, fixed: deadRequest(fixed), second: deadRequest(second) };
    await writeFilesAtomically([
      { path: join(options.fossilDir, fossilFileName(entry.id, DEAD_CARD_FILE_KIND)), text: `${JSON.stringify(record, null, 2)}\n` },
    ]);
    deadRecordWritten = true;
  }

  // A Live_Card is fine once refreshed; a Dead_Card is fine while it stays dead.
  const asExpected = aliveAfter ? fossilRefreshed : !retestAlive;
  return {
    entryId: entry.id,
    name: entry.name,
    testedAt,
    requests: [fixed, second],
    aliveFlag: entry.alive,
    retestAlive,
    aliveFlagUpdated,
    fossilRefreshed,
    deadRecordWritten,
    notes,
    asExpected,
  };
}

/** Re-tests entries one after another, sharing host spacing; calls `onReport` as each finishes. */
export async function retestEntries(
  entries: readonly CatalogEntry[],
  options: RetestOptions,
  onReport: (report: RetestReport) => void = () => undefined,
): Promise<readonly RetestReport[]> {
  const clock = options.clock ?? systemClock;
  const shared: RetestOptions = { ...options, clock, spacer: options.spacer ?? new HostSpacer(clock) };
  const reports: RetestReport[] = [];
  for (const entry of entries) {
    const report = await retestEntry(entry, shared);
    reports.push(report);
    onReport(report);
  }
  return reports;
}

// ---------------------------------------------------------------------------
// Reporting (R7.6)

function formatRequest(request: RequestReport): string {
  const status = request.httpStatus === undefined ? "no response" : `HTTP ${String(request.httpStatus)}`;
  const result = request.ok ? `ok, ${String(request.sampleBytes)} bytes` : `error: ${request.error}`;
  return `  ${request.role.padEnd(6)}  ${status.padEnd(11)}  ${`${String(request.responseMs)} ms`.padStart(8)}  ${result}\n          ${request.url}`;
}

/** The printed report: id, each request's HTTP status and response time, and whether the Fossil was refreshed. */
export function formatReport(report: RetestReport): string {
  const lines = [
    `${report.entryId} (${report.name}) tested ${report.testedAt}`,
    ...report.requests.map(formatRequest),
    `  alive flag: ${String(report.aliveFlag)}${report.aliveFlagUpdated ? ` -> ${String(!report.aliveFlag)}` : ""}; re-test: ${report.retestAlive ? "alive" : "dead"}`,
    `  Fossil refreshed: ${report.fossilRefreshed ? "yes" : "no"}`,
    ...(report.deadRecordWritten ? [`  dead record written: ${report.entryId}.dead.json`] : []),
    ...report.notes.map((note) => `  - ${note}`),
  ];
  return lines.join("\n");
}

/** One summary line for a multi-entry run. */
export function formatSummary(reports: readonly RetestReport[]): string {
  const refreshed = reports.filter((r) => r.fossilRefreshed).length;
  const dead = reports.filter((r) => !r.retestAlive && r.asExpected).length;
  const attention = reports.filter((r) => !r.asExpected).map((r) => r.entryId);
  return (
    `${String(reports.length)} entries: ${String(refreshed)} refreshed, ${String(dead)} dead as expected, ` +
    `${String(attention.length)} need attention${attention.length > 0 ? ` (${attention.join(", ")})` : ""}`
  );
}
