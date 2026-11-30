// The Phase 2 gate (task 23.2; build plan "Phase 2 gate", checkpoint task 24;
// R21.2, R22.1, R37.2): the 10 recorded Phase 0 Pairs (docs/phase0/pairs.json)
// run through the deployed build's run screen, the same pipeline a visitor
// uses, and a report of the ALIVE count, the failed checks and the repairs.
// The user decides whether the gate passes.
//
// This module is the gate's logic, with no browser in it: reading what the
// run screen showed (readObservation), the results file that lets a gate
// stopped by a limit resume where it stopped, the call budget, and the
// report. tools/lib/gate-driver.ts drives the run screen with Playwright and
// tools/gate/run-pairs.ts is the command line.
//
// Limits. Every model call counts against the Quota_Guard's limits for the
// UTC day: 150 across all visitors and 10 per Visitor_Key (R28.2, R28.3).
// The gate runs from one machine, so one Visitor_Key, and a Run can make up
// to three calls (R22.1, R22.5). The results file keeps a ledger of the
// calls the gate's own Runs may have made, counted per UTC day as the
// /api/generate requests the browser sent (each request can claim at most
// one call, so this never undercounts). A Run starts only when a whole Run's
// worth of calls is left today, so no gate Run is ever cut short by the
// quota; otherwise the gate stops and says when the quota opens again
// (00:00 UTC, OD-8). The Server is still the authority: a Run it buries as
// `out-of-quota` (other use of the same Visitor_Key or the global limit)
// stops the gate, and so does `provider-credit-limit`, the OpenRouter key's
// USD 1/day cap (R28.8, the cost cap). Neither Run is recorded as a result:
// the Pair stays pending, to run again once the limit opens.
//
// A Run the Locked_Frame could not run (the browser's fault, design
// departure 5) or one the screen never finished also stops the gate
// without a result, because every later Run would meet the same problem.

import {
  ALIVE_CHECK_NAMES,
  MAX_MODEL_CALLS_PER_RUN,
  QUOTA_LIMITS,
  isAliveCheckNumber,
  isErrorType,
  isStage,
  type AliveCheckNumber,
  type CatalogEntryId,
  type ErrorType,
  type Stage,
} from "@its-alive/shared";
import { PAIRS_FILE_FROM_ROOT, PairsFileError, parsePairsFile, type PairsFile, type Phase0Pair } from "../phase0/pairs.ts";

export const GATE_RESULTS_VERSION = 1;
export const GATE_RESULTS_FILE_FROM_ROOT = "docs/phase2/gate-results.json";

/** The most model calls the gate plans for in one UTC day: the tighter of the two quota limits. */
export const GATE_DAILY_CALL_BUDGET = Math.min(QUOTA_LIMITS.visitor, QUOTA_LIMITS.global);

/** How much of a Tombstone's error text the results file keeps. */
export const MAX_RECORDED_ERROR_TEXT = 500;

export class GateUsageError extends Error {
  override readonly name = "GateUsageError";
}

export class GateFileError extends Error {
  override readonly name = "GateFileError";
}

// ---------------------------------------------------------------------------
// What the run screen showed

export type RepairKind = "format" | "parse" | "check";

export interface ObservedRepair {
  readonly attempt: 1 | 2;
  readonly kind: RepairKind;
  /** The failed ALIVE check, for a check repair. */
  readonly check: AliveCheckNumber | null;
}

export type PublishOutcome = "published" | "refused" | "failed" | "none";

/**
 * The run screen's test hooks as the driver read them, as raw strings
 * (null for an element that was not on the screen). readObservation checks
 * and types them.
 */
export interface RawScreenState {
  /** run-status data-status. */
  readonly status: string | null;
  /** run-status data-stage. */
  readonly stage: string | null;
  /** run-status data-attempt. */
  readonly attempt: string | null;
  /** frame-unavailable text. */
  readonly frameMessage: string | null;
  /** tombstone data-error-type. */
  readonly errorType: string | null;
  /** tombstone data-check. */
  readonly check: string | null;
  /** tombstone-error text. */
  readonly errorText: string | null;
  /** Each repair item's data-attempt, data-kind and data-check. */
  readonly repairs: readonly { readonly attempt: string | null; readonly kind: string | null; readonly check: string | null }[];
  /** publish-status data-publish. */
  readonly publish: string | null;
  /** publish-status text. */
  readonly publishText: string | null;
  /** POST /api/generate requests the page sent during the Run. */
  readonly generateRequests: number;
  /** The driver stopped waiting before the screen showed an end. */
  readonly timedOut: boolean;
}

interface ObservationBase {
  readonly repairs: readonly ObservedRepair[];
  readonly generateRequests: number;
}

export type ScreenObservation =
  | (ObservationBase & { readonly kind: "alive"; readonly attempt: 0 | 1 | 2; readonly publish: PublishOutcome; readonly publishText: string | null })
  | (ObservationBase & {
      readonly kind: "buried";
      readonly attempt: 0 | 1 | 2;
      readonly stage: Stage;
      readonly check: AliveCheckNumber | null;
      readonly errorType: ErrorType;
      readonly errorText: string;
      readonly publish: PublishOutcome;
      readonly publishText: string | null;
    })
  | (ObservationBase & { readonly kind: "frame-unavailable"; readonly message: string })
  | (ObservationBase & { readonly kind: "no-end"; readonly detail: string });

function attemptOf(text: string | null, what: string): 0 | 1 | 2 {
  if (text === "0") return 0;
  if (text === "1") return 1;
  if (text === "2") return 2;
  throw new GateFileError(`the run screen showed ${what} ${JSON.stringify(text)}, not 0, 1 or 2`);
}

function checkOf(text: string | null, what: string): AliveCheckNumber | null {
  if (text === null || text === "") return null;
  const number = Number(text);
  if (!isAliveCheckNumber(number) || String(number) !== text) throw new GateFileError(`the run screen showed ${what} ${JSON.stringify(text)}, not an ALIVE check number`);
  return number;
}

function repairOf(raw: RawScreenState["repairs"][number]): ObservedRepair {
  const attempt = attemptOf(raw.attempt, "a repair Attempt");
  if (attempt === 0) throw new GateFileError("the run screen showed a repair for Attempt 0");
  const kind = raw.kind;
  if (kind !== "format" && kind !== "parse" && kind !== "check") throw new GateFileError(`the run screen showed repair kind ${JSON.stringify(kind)}`);
  const check = checkOf(raw.check, "repair check");
  if ((kind === "check") !== (check !== null)) throw new GateFileError(`the run screen showed a ${kind} repair ${check === null ? "without" : "with"} a check number`);
  return { attempt, kind, check };
}

function publishOf(text: string | null): PublishOutcome {
  if (text === null) return "none";
  if (text === "published" || text === "refused" || text === "failed" || text === "none") return text;
  throw new GateFileError(`the run screen showed publish ${JSON.stringify(text)} after the Run ended`);
}

/**
 * Types what the screen showed. Throws GateFileError when the screen shows
 * something the run screen cannot show (a build that does not match this
 * gate), so a wrong report is never written.
 */
export function readObservation(raw: RawScreenState): ScreenObservation {
  const repairs = raw.repairs.map(repairOf);
  const base = { repairs, generateRequests: raw.generateRequests };
  if (raw.frameMessage !== null) return { ...base, kind: "frame-unavailable", message: raw.frameMessage };
  if (raw.timedOut || (raw.status !== "alive" && raw.status !== "buried")) {
    const where = `status ${JSON.stringify(raw.status)}, stage ${JSON.stringify(raw.stage)}, attempt ${JSON.stringify(raw.attempt)}, publish ${JSON.stringify(raw.publish)}`;
    return { ...base, kind: "no-end", detail: `the run screen did not finish the Run (${where})` };
  }
  const attempt = attemptOf(raw.attempt, "Attempt");
  const publish = publishOf(raw.publish);
  if (raw.status === "alive") return { ...base, kind: "alive", attempt, publish, publishText: raw.publishText };
  const stage = raw.stage;
  if (stage === null || !isStage(stage)) throw new GateFileError(`the run screen showed burial Stage ${JSON.stringify(stage)}`);
  const errorType = raw.errorType;
  if (errorType === null || !isErrorType(errorType)) throw new GateFileError(`the run screen showed error type ${JSON.stringify(errorType)}`);
  return { ...base, kind: "buried", attempt, stage, check: checkOf(raw.check, "Tombstone check"), errorType, errorText: raw.errorText ?? "", publish, publishText: raw.publishText };
}

// ---------------------------------------------------------------------------
// The results file

export interface GateRecord {
  readonly index: number;
  readonly a: CatalogEntryId;
  readonly b: CatalogEntryId;
  readonly ranAt: string;
  readonly outcome: "alive" | "buried";
  /** The final Attempt: 0 for the first generation, 1 or 2 after repairs. */
  readonly attempt: 0 | 1 | 2;
  readonly stage: Stage | null;
  readonly check: AliveCheckNumber | null;
  readonly errorType: ErrorType | null;
  /** The Tombstone's error text, cut to MAX_RECORDED_ERROR_TEXT characters. */
  readonly errorText: string | null;
  readonly repairs: readonly ObservedRepair[];
  readonly publish: PublishOutcome;
  readonly publishText: string | null;
  readonly modelCalls: number;
}

export interface GateFile {
  readonly version: typeof GATE_RESULTS_VERSION;
  /** The deployment the gate ran against. */
  readonly baseUrl: string;
  /** The pairs file's seed and draw time, so results are never mixed across draws. */
  readonly pairsSeed: number;
  readonly pairsDrawnAt: string;
  /** Model calls the gate's Runs may have made, per UTC day (YYYY-MM-DD). */
  readonly calls: Readonly<Record<string, number>>;
  /** One record per Pair that has a result, in the order they ran. */
  readonly results: readonly GateRecord[];
}

export function emptyGateFile(baseUrl: string, pairs: PairsFile): GateFile {
  return { version: GATE_RESULTS_VERSION, baseUrl, pairsSeed: pairs.seed, pairsDrawnAt: pairs.drawnAt, calls: {}, results: [] };
}

export function serialiseGateFile(file: GateFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function readRecord(value: unknown, at: string, pairs: PairsFile): GateRecord {
  const bad = (field: string): never => {
    throw new GateFileError(`${at}: ${field} is not valid`);
  };
  if (!isRecord(value)) return bad("the record");
  const pair = pairs.pairs.find((candidate) => candidate.index === value.index);
  if (pair === undefined) return bad("index");
  if (value.a !== pair.a || value.b !== pair.b) return bad("a/b (they differ from the pairs file)");
  if (typeof value.ranAt !== "string" || Number.isNaN(Date.parse(value.ranAt))) return bad("ranAt");
  if (value.outcome !== "alive" && value.outcome !== "buried") return bad("outcome");
  if (value.attempt !== 0 && value.attempt !== 1 && value.attempt !== 2) return bad("attempt");
  if (!(value.stage === null || (typeof value.stage === "string" && isStage(value.stage)))) return bad("stage");
  if (!(value.check === null || isAliveCheckNumber(value.check))) return bad("check");
  if (!(value.errorType === null || (typeof value.errorType === "string" && isErrorType(value.errorType)))) return bad("errorType");
  if (!nullableString(value.errorText)) return bad("errorText");
  if (value.outcome === "buried" ? value.stage === null || value.errorType === null : value.stage !== null || value.errorType !== null || value.check !== null) return bad("outcome fields");
  if (!Array.isArray(value.repairs)) return bad("repairs");
  const repairs = value.repairs.map((repair: unknown): ObservedRepair => {
    if (!isRecord(repair)) return bad("repairs");
    const { attempt, kind, check } = repair;
    if (attempt !== 1 && attempt !== 2) return bad("repairs");
    if (kind === "check" && isAliveCheckNumber(check)) return { attempt, kind, check };
    if ((kind === "format" || kind === "parse") && check === null) return { attempt, kind, check };
    return bad("repairs");
  });
  if (repairs.length !== value.attempt || repairs.some((repair, i) => repair.attempt !== i + 1)) return bad("repairs (one per repair Attempt)");
  if (value.publish !== "published" && value.publish !== "refused" && value.publish !== "failed" && value.publish !== "none") return bad("publish");
  if (!nullableString(value.publishText)) return bad("publishText");
  if (typeof value.modelCalls !== "number" || !Number.isInteger(value.modelCalls) || value.modelCalls < 0) return bad("modelCalls");
  return {
    index: pair.index,
    a: pair.a,
    b: pair.b,
    ranAt: value.ranAt,
    outcome: value.outcome,
    attempt: value.attempt,
    stage: value.stage,
    check: value.check,
    errorType: value.errorType,
    errorText: value.errorText,
    repairs,
    publish: value.publish,
    publishText: value.publishText,
    modelCalls: value.modelCalls,
  };
}

/** Reads a results file written for `pairs`; throws GateFileError naming the first problem. */
export function parseGateFile(text: string, source: string, pairs: PairsFile): GateFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error: unknown) {
    throw new GateFileError(`${source} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(value)) throw new GateFileError(`${source} is not a JSON object`);
  if (value.version !== GATE_RESULTS_VERSION) throw new GateFileError(`${source} has version ${JSON.stringify(value.version)}; this gate reads version ${String(GATE_RESULTS_VERSION)}`);
  if (typeof value.baseUrl !== "string") throw new GateFileError(`${source}: baseUrl is not a string`);
  if (value.pairsSeed !== pairs.seed || value.pairsDrawnAt !== pairs.drawnAt) {
    throw new GateFileError(`${source} holds results for another Pair draw (seed ${JSON.stringify(value.pairsSeed)}), not seed ${String(pairs.seed)}`);
  }
  if (!isRecord(value.calls)) throw new GateFileError(`${source}: calls is not an object`);
  const calls: Record<string, number> = {};
  for (const [day, count] of Object.entries(value.calls)) {
    if (!DAY_PATTERN.test(day) || typeof count !== "number" || !Number.isInteger(count) || count < 0) throw new GateFileError(`${source}: calls[${JSON.stringify(day)}] is not valid`);
    calls[day] = count;
  }
  if (!Array.isArray(value.results)) throw new GateFileError(`${source}: results is not an array`);
  const results = value.results.map((record: unknown, i) => readRecord(record, `${source} results[${String(i)}]`, pairs));
  if (new Set(results.map((record) => record.index)).size !== results.length) throw new GateFileError(`${source}: a Pair has two results`);
  return { version: GATE_RESULTS_VERSION, baseUrl: value.baseUrl, pairsSeed: pairs.seed, pairsDrawnAt: pairs.drawnAt, calls, results };
}

/**
 * The results file to continue: a new one when there is none or `restart`
 * is set; otherwise the existing one, which must be for the same deployment.
 */
export function resumeGateFile(existing: GateFile | null, baseUrl: string, pairs: PairsFile, restart: boolean): GateFile {
  if (existing === null) return emptyGateFile(baseUrl, pairs);
  if (restart) return { ...emptyGateFile(baseUrl, pairs), calls: existing.calls };
  if (existing.baseUrl !== baseUrl) {
    throw new GateUsageError(`the results file holds a gate against ${existing.baseUrl}, not ${baseUrl}; pass --restart to start over, or --out for another file`);
  }
  return existing;
}

/** The Pairs with no result yet, in draw order. */
export function pendingPairs(file: GateFile, pairs: PairsFile): readonly Phase0Pair[] {
  const done = new Set(file.results.map((record) => record.index));
  return pairs.pairs.filter((pair) => !done.has(pair.index));
}

// ---------------------------------------------------------------------------
// The call budget

/** The UTC day of an instant, YYYY-MM-DD: the Quota_Guard's day (R28.2). */
export function utcDayOf(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** The next 00:00 UTC after `now`, when the quota opens again (OD-8). */
export function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

export type RunPlan = { readonly ok: true; readonly usedToday: number } | { readonly ok: false; readonly usedToday: number; readonly opensAt: Date };

/** Whether a whole Run's worth of model calls is left today. */
export function planNextRun(file: GateFile, now: Date): RunPlan {
  const usedToday = file.calls[utcDayOf(now)] ?? 0;
  if (usedToday + MAX_MODEL_CALLS_PER_RUN <= GATE_DAILY_CALL_BUDGET) return { ok: true, usedToday };
  return { ok: false, usedToday, opensAt: nextUtcMidnight(now) };
}

// ---------------------------------------------------------------------------
// Recording one Run

export type GateStop =
  | { readonly reason: "quota"; readonly detail: string }
  | { readonly reason: "cost-cap"; readonly detail: string }
  | { readonly reason: "frame-unavailable"; readonly detail: string }
  | { readonly reason: "no-end"; readonly detail: string }
  | { readonly reason: "budget"; readonly detail: string };

export interface Recorded {
  readonly file: GateFile;
  /** Set when the gate must stop; the Run then has no result. */
  readonly stop: GateStop | null;
}

function cut(text: string): string {
  const chars = Array.from(text);
  return chars.length <= MAX_RECORDED_ERROR_TEXT ? text : `${chars.slice(0, MAX_RECORDED_ERROR_TEXT).join("")}…`;
}

/** Adds one Run's calls to the ledger and, when it is a result, its record. */
export function recordRun(file: GateFile, pair: Phase0Pair, observation: ScreenObservation, ranAt: Date): Recorded {
  const day = utcDayOf(ranAt);
  const calls = { ...file.calls, [day]: (file.calls[day] ?? 0) + observation.generateRequests };
  const ledgered: GateFile = { ...file, calls };
  switch (observation.kind) {
    case "frame-unavailable":
      return { file: ledgered, stop: { reason: "frame-unavailable", detail: `Pair ${String(pair.index)}: ${observation.message}` } };
    case "no-end":
      return { file: ledgered, stop: { reason: "no-end", detail: `Pair ${String(pair.index)}: ${observation.detail}` } };
    case "buried":
      if (observation.errorType === "out-of-quota") {
        return { file: ledgered, stop: { reason: "quota", detail: `Pair ${String(pair.index)}: the Server refused a model call (out-of-quota): ${observation.errorText}` } };
      }
      if (observation.errorType === "provider-credit-limit") {
        return { file: ledgered, stop: { reason: "cost-cap", detail: `Pair ${String(pair.index)}: OpenRouter refused for the key's credit limit: ${observation.errorText}` } };
      }
      break;
    case "alive":
      break;
  }
  const buried = observation.kind === "buried" ? observation : null;
  const record: GateRecord = {
    index: pair.index,
    a: pair.a,
    b: pair.b,
    ranAt: ranAt.toISOString(),
    outcome: observation.kind,
    attempt: observation.attempt,
    stage: buried?.stage ?? null,
    check: buried?.check ?? null,
    errorType: buried?.errorType ?? null,
    errorText: buried === null ? null : cut(buried.errorText),
    repairs: observation.repairs,
    publish: observation.publish,
    publishText: observation.publishText,
    modelCalls: observation.generateRequests,
  };
  return { file: { ...ledgered, results: [...file.results.filter((existing) => existing.index !== pair.index), record] }, stop: null };
}

// ---------------------------------------------------------------------------
// The report

export interface GateSummary {
  readonly total: number;
  readonly done: number;
  readonly alive: number;
  readonly buried: number;
  /** ALIVE Runs by the Attempt they lived on. */
  readonly aliveOnAttempt: readonly [number, number, number];
  readonly repairs: number;
  readonly repairsByKind: Readonly<Record<RepairKind, number>>;
  /** Failed checks over every failed Attempt: each check repair and each burial at a check. */
  readonly failedChecks: Readonly<Partial<Record<AliveCheckNumber, number>>>;
  /** Burials by Stage. */
  readonly burialsByStage: Readonly<Partial<Record<Stage, number>>>;
  readonly modelCalls: number;
  readonly pending: readonly Phase0Pair[];
}

export function summarise(file: GateFile, pairs: PairsFile): GateSummary {
  const ordered = pairs.pairs.map((pair) => file.results.find((record) => record.index === pair.index)).filter((record) => record !== undefined);
  const aliveOnAttempt: [number, number, number] = [0, 0, 0];
  const repairsByKind: Record<RepairKind, number> = { format: 0, parse: 0, check: 0 };
  const failedChecks: Partial<Record<AliveCheckNumber, number>> = {};
  const burialsByStage: Partial<Record<Stage, number>> = {};
  let repairs = 0;
  let modelCalls = 0;
  for (const record of ordered) {
    modelCalls += record.modelCalls;
    if (record.outcome === "alive") aliveOnAttempt[record.attempt] += 1;
    else if (record.stage !== null) burialsByStage[record.stage] = (burialsByStage[record.stage] ?? 0) + 1;
    for (const repair of record.repairs) {
      repairs += 1;
      repairsByKind[repair.kind] += 1;
      if (repair.check !== null) failedChecks[repair.check] = (failedChecks[repair.check] ?? 0) + 1;
    }
    if (record.check !== null) failedChecks[record.check] = (failedChecks[record.check] ?? 0) + 1;
  }
  const alive = aliveOnAttempt[0] + aliveOnAttempt[1] + aliveOnAttempt[2];
  return {
    total: pairs.pairs.length,
    done: ordered.length,
    alive,
    buried: ordered.length - alive,
    aliveOnAttempt,
    repairs,
    repairsByKind,
    failedChecks,
    burialsByStage,
    modelCalls,
    pending: pendingPairs(file, pairs),
  };
}

function describeRecord(record: GateRecord): string {
  const head = `${String(record.index).padStart(2)}. ${record.a} × ${record.b}: `;
  const repairs = record.repairs.length === 0 ? "no repairs" : `repairs: ${record.repairs.map(describeRepair).join("; ")}`;
  const publish = `publish ${record.publish}${record.publishText === null ? "" : ` (${record.publishText})`}`;
  if (record.outcome === "alive") return `${head}ALIVE on attempt ${String(record.attempt + 1)}; ${repairs}; ${publish}`;
  const check = record.check === null ? "" : `, check ${String(record.check)} "${ALIVE_CHECK_NAMES[record.check]}"`;
  return `${head}BURIED at ${record.stage ?? "?"}${check} (${record.errorType ?? "?"}) on attempt ${String(record.attempt + 1)}; ${repairs}; ${publish}`;
}

function describeRepair(repair: ObservedRepair): string {
  return `${String(repair.attempt)} ${repair.kind}${repair.check === null ? "" : ` check ${String(repair.check)} "${ALIVE_CHECK_NAMES[repair.check]}"`}`;
}

function counts<K extends string | number>(entries: Partial<Record<K, number>>, label: (key: string) => string): string {
  const parts = Object.entries(entries)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0)
    .map(([key, count]) => `${label(key)}: ${String(count)}`);
  return parts.length === 0 ? "none" : parts.join(", ");
}

/** The report lines: one per Pair with a result, then the totals, then why the gate stopped, if it did. */
export function formatReport(file: GateFile, pairs: PairsFile, stop: GateStop | null): readonly string[] {
  const summary = summarise(file, pairs);
  const lines: string[] = [`gate: ${file.baseUrl}, Pairs drawn with seed ${String(file.pairsSeed)}`];
  for (const pair of pairs.pairs) {
    const record = file.results.find((candidate) => candidate.index === pair.index);
    lines.push(record === undefined ? `${String(pair.index).padStart(2)}. ${pair.a} × ${pair.b}: not run yet` : describeRecord(record));
  }
  lines.push(
    `ALIVE: ${String(summary.alive)} of ${String(summary.done)} run (${String(summary.total)} Pairs); on attempt 1: ${String(summary.aliveOnAttempt[0])}, 2: ${String(summary.aliveOnAttempt[1])}, 3: ${String(summary.aliveOnAttempt[2])}`,
    `buried: ${String(summary.buried)} (${counts(summary.burialsByStage, (stage) => stage)})`,
    `repairs: ${String(summary.repairs)} (format ${String(summary.repairsByKind.format)}, parse ${String(summary.repairsByKind.parse)}, check ${String(summary.repairsByKind.check)})`,
    `failed checks: ${counts(summary.failedChecks, (check) => `${check} "${ALIVE_CHECK_NAMES[Number(check) as AliveCheckNumber]}"`)}`,
    `model calls: ${String(summary.modelCalls)} recorded; ledger ${counts(file.calls, (day) => day)}`,
  );
  if (stop !== null) lines.push(`stopped (${stop.reason}): ${stop.detail}`);
  if (summary.pending.length > 0) lines.push(`pending: ${summary.pending.map((pair) => String(pair.index)).join(", ")}; run the same command again to continue`);
  else lines.push("all Pairs have a result; the user decides whether the gate passes");
  return lines;
}

// ---------------------------------------------------------------------------
// The command line

export interface GateArgs {
  readonly baseUrl: string;
  /** Results file path, from the repository root unless absolute. */
  readonly out: string;
  /** Pairs file path, from the repository root unless absolute. */
  readonly pairs: string;
  readonly restart: boolean;
}

export const GATE_USAGE = "usage: npm run gate -- <base URL> [--out <results file>] [--pairs <pairs file>] [--restart]";

/** Parses the gate's arguments; the base URL is normalised by the caller. */
export function parseGateArgs(argv: readonly string[]): GateArgs {
  let baseUrl: string | null = null;
  let out = GATE_RESULTS_FILE_FROM_ROOT;
  let pairs: string | null = null;
  let restart = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--restart") {
      restart = true;
    } else if (arg === "--out" || arg === "--pairs") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new GateUsageError(`${arg} needs a path`);
      if (arg === "--out") out = value;
      else pairs = value;
      i += 1;
    } else if (arg.startsWith("--")) {
      throw new GateUsageError(`unknown option ${arg}`);
    } else if (baseUrl === null) {
      baseUrl = arg;
    } else {
      throw new GateUsageError(`unexpected argument ${JSON.stringify(arg)}`);
    }
  }
  if (baseUrl === null) throw new GateUsageError("the base URL is missing");
  return { baseUrl, out, pairs: pairs ?? PAIRS_FILE_FROM_ROOT, restart };
}

/**
 * Reads the recorded Phase 0 Pairs from the file's text, or null when the
 * file does not exist. The Pairs are drawn by the Phase 0 gate (task 7),
 * never by this gate, so a missing file is a usage error.
 */
export function loadGatePairs(text: string | null, source: string): PairsFile {
  if (text === null) {
    throw new GateUsageError(`${source} does not exist. The Phase 2 gate runs the Pairs the Phase 0 gate recorded: run \`npm run phase0 -- <model-id>\` first (docs/handoff.md), or pass --pairs <file>`);
  }
  try {
    return parsePairsFile(text, source);
  } catch (error: unknown) {
    if (error instanceof PairsFileError) throw new GateUsageError(error.message);
    throw error;
  }
}
