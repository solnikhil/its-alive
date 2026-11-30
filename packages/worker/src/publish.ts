// POST /api/publish (task 22.3; R25.1-R25.8, R26.1-R26.4, R30.1, R23.5).
//
// The browser may claim only the Run_Id, the Attempt, the final state, the
// failed Stage and check number and the error type from the fixed lists,
// and the expected Result (R25.4); requests.ts drops every other field.
// Everything a Bundle or Tombstone holds besides those comes from the
// Server's own copies and the Catalog (R25.3):
//
// - Creature_Code, requirements and design text, name and mood: the
//   Server's stored stream for the Attempt, extracted with sse-extract,
//   split with the Stream_Splitter and parsed with the shared Parse_Check
//   (the same function the Page runs, R18.3, R19.3). The name and mood are
//   the source's own `meta` literal, never the browser's.
// - Input_Records: the rows /api/run stored (R10.8, R25.2).
// - Second_Samples and Credit_Lines: the Catalog (R1.3, R38).
// - Images: the bytes the Media_Proxy stored for this Run, referenced by
//   their (runId, url) key (R12.4).
// - A Tombstone's cause: the Stage, the check name and the error type from
//   the fixed lists, plus, for Stage fetch only, the Fetcher's own recorded
//   error text (R26.3, R26.4, OD-13).
//
// The expected Result is checked with the Block_Checker against the Run's
// stored Trimmed_Samples and stored only inside the Bundle, for replay
// comparison (R25.6, R25.7).
//
// Order and answers:
//
// 1. Read the Run with its Input_Records and its latest Attempt number
//    (1 query). Unknown, abandoned or past its 300 s limit: 404
//    `run-not-found` (R23.5). Already ALIVE, Buried or published: 409
//    `already-published` (R25.8).
// 2. Check the claim against the Server's records: 409 `claim-mismatch`
//    (reasons in CLAIM_MISMATCH_REASONS) when an input is missing and the
//    claim is not a fetch burial, when a fetch burial is claimed with both
//    inputs stored, when the Server holds a later Attempt than the one
//    claimed, or when the Stage implies an Attempt (`neededCopy`) the Server
//    holds no copy of, or whose stream failed.
// 3. Read the one stored copy the claim implies (1 query), extract it once,
//    split it and run the Parse_Check on its code.
// 4. ALIVE: 409 `no-generation-text` unless that Attempt's copy is complete
//    and holds a creature that splits and passes the Parse_Check (R25.5);
//    then 422 `invalid-result` unless the expected Result is a Result the
//    Block_Checker accepts (R25.6); read which images are stored (1 query);
//    build and serialise the Bundle (R30.1). A burial names the creature
//    when the implied copy holds one that parses (R36.1).
// 5. Write the Bundle or Tombstone and mark the Run published, ALIVE or
//    Buried, in one batch (2 queries). Both statements re-check that the
//    Run is still open, unpublished and inside its limit, so of two
//    concurrent publishes exactly one lands; the other is 409
//    `already-published` (R25.8).
//
// At most 6 D1 queries (5, plus 1 to name a lost race) and no subrequest;
// one stream extraction and one Parse_Check.

import {
  ALIVE_CHECK_NAMES,
  checkExpectedResult,
  completeGenerationText,
  getCatalogEntry,
  serialiseBundle,
  splitGenerationText,
  type Bundle,
  type BundleImage,
  type CreatureMeta,
  type CreditLine,
  type InputRecord,
  type NoGenerationTextReason,
  type PublishResponse,
  type SampleSlot,
  type Stage,
  type TrimmedSample,
} from "@its-alive/shared";
import { baselineSamples } from "@its-alive/shared/catalog-samples";
import { parseCheck } from "@its-alive/shared/parse-check";
import { sql, type Db, type RunState, type Statement } from "./db.ts";
import { ApiError, jsonResponse } from "./http.ts";
import { isClaimMarker } from "./quota.ts";
import type { PublishRequest } from "./requests.ts";
import type { Handler } from "./router.ts";
import { ABANDON_AFTER_MS, isExpired } from "./sweep.ts";

// ---------------------------------------------------------------------------
// The Run as the Server holds it

interface PublishRunRow {
  readonly a_id: string;
  readonly b_id: string;
  readonly created_at: number;
  readonly state: RunState;
  readonly published: number;
  readonly last_attempt: number | null;
  readonly slot: string | null;
  readonly entry_id: string | null;
  readonly source: string | null;
  readonly fetched_at: number | null;
  readonly error_text: string | null;
  readonly sample_json: string | null;
}

/** One side of the Run: its stored Input_Record, or the Fetcher's recorded failure. */
type StoredInput = { readonly kind: "record"; readonly record: InputRecord } | { readonly kind: "failed"; readonly entryId: string; readonly errorText: string };

export interface PublishRun {
  readonly runId: string;
  readonly aId: string;
  readonly bId: string;
  /** Null when the Server holds no copy of any Attempt. */
  readonly lastAttempt: number | null;
  /** Each side as stored; a side with no row at all is absent. */
  readonly inputs: Partial<Readonly<Record<SampleSlot, StoredInput>>>;
}

/**
 * The Run, its Input_Records and its latest Attempt number, in one query.
 * 404 `run-not-found` for an unknown or abandoned Run and for one past its
 * 300 s limit (R23.5); 409 `already-published` once ALIVE, Buried or
 * published (R25.8).
 */
export async function loadPublishRun(runId: string, db: Db, now: number): Promise<PublishRun> {
  const rows = await db.all<PublishRunRow>(
    sql(
      "SELECT r.a_id, r.b_id, r.created_at, r.state, r.published, (SELECT max(g.attempt) FROM generation_text g WHERE g.run_id = r.run_id) AS last_attempt, i.slot, i.entry_id, i.source, i.fetched_at, i.error_text, i.sample_json FROM runs r LEFT JOIN input_records i ON i.run_id = r.run_id WHERE r.run_id = ?1",
      runId,
    ),
  );
  const [first] = rows;
  if (first === undefined || first.state === "abandoned") throw new ApiError("run-not-found");
  if (first.state !== "open" || first.published !== 0) throw new ApiError("already-published");
  if (isExpired(first.created_at, now)) throw new ApiError("run-not-found");
  const inputs: Partial<Record<SampleSlot, StoredInput>> = {};
  for (const row of rows) {
    if (row.slot !== "A" && row.slot !== "B") continue;
    const stored = storedInput(row);
    if (stored !== undefined) inputs[row.slot] = stored;
  }
  return { runId, aId: first.a_id, bId: first.b_id, lastAttempt: first.last_attempt, inputs };
}

function storedInput(row: PublishRunRow): StoredInput | undefined {
  if (row.entry_id === null || row.fetched_at === null) return undefined;
  if (row.source === "failed") return { kind: "failed", entryId: row.entry_id, errorText: row.error_text ?? "" };
  if ((row.source !== "live" && row.source !== "fossil") || row.sample_json === null) return undefined;
  const sample = JSON.parse(row.sample_json) as TrimmedSample;
  const fetchedAt = new Date(row.fetched_at).toISOString();
  if (row.source === "live") return { kind: "record", record: { entryId: row.entry_id, source: "live", sample, fetchedAt } };
  const record: InputRecord =
    row.error_text === null ? { entryId: row.entry_id, source: "fossil", sample, fetchedAt } : { entryId: row.entry_id, source: "fossil", sample, fetchedAt, errorText: row.error_text };
  return { kind: "record", record };
}

/** Both stored Input_Records, or undefined when either side has none (R22.6). */
function bothRecords(run: PublishRun): readonly [InputRecord, InputRecord] | undefined {
  const { A, B } = run.inputs;
  return A?.kind === "record" && B?.kind === "record" ? [A.record, B.record] : undefined;
}

// ---------------------------------------------------------------------------
// The claim against the Server's records (R25.1, R25.3)

/**
 * Which stored copy a claim's Stage implies (R25.3): a fetch burial implies
 * none (and only Attempt 0 can die at fetch); a first generation may be
 * refused before any copy exists; a later generation or a repair follows a
 * finished previous Attempt; parse, run and check (and ALIVE) need the
 * claimed Attempt's own finished stream.
 */
type NeededCopy = { readonly kind: "none" } | { readonly kind: "copy"; readonly attempt: number } | { readonly kind: "impossible" };

function neededCopy(request: PublishRequest): NeededCopy {
  if (request.state === "alive") return { kind: "copy", attempt: request.attempt };
  switch (request.stage) {
    case "fetch":
      return request.attempt === 0 ? { kind: "none" } : { kind: "impossible" };
    case "generate":
      return request.attempt === 0 ? { kind: "none" } : { kind: "copy", attempt: request.attempt - 1 };
    case "repair":
      return request.attempt === 0 ? { kind: "impossible" } : { kind: "copy", attempt: request.attempt - 1 };
    case "parse":
    case "run":
    case "check":
      return { kind: "copy", attempt: request.attempt };
  }
}

function assertClaimFits(request: PublishRequest, run: PublishRun): void {
  const inputsMissing = bothRecords(run) === undefined;
  const fetchBurial = request.state === "buried" && request.stage === "fetch";
  if (inputsMissing && !fetchBurial) throw new ApiError("claim-mismatch", { reason: "inputs-missing" });
  if (!inputsMissing && fetchBurial) throw new ApiError("claim-mismatch", { reason: "inputs-present" });
  if (run.lastAttempt !== null && run.lastAttempt > request.attempt) throw new ApiError("claim-mismatch", { reason: "later-attempt" });
}

// ---------------------------------------------------------------------------
// The stored Attempts (R25.2, R25.5)

/** The creature in a stored copy: its sections and the Parse_Check's own reading of `meta`. */
interface StoredCreature {
  readonly meta: CreatureMeta;
  readonly creatureCode: string;
  readonly requirementsText: string;
  readonly designText: string;
}

type CreatureReading = { readonly ok: true; readonly creature: StoredCreature } | { readonly ok: false; readonly reason: NoGenerationTextReason };

/**
 * Reads the creature from one stored copy, or why there is none (R25.5).
 * The stream is extracted once; "format" and "parse" mean the stream itself
 * finished cleanly.
 */
export function readStoredCreature(rawSse: string | null): CreatureReading {
  if (rawSse === null) return { ok: false, reason: "missing" };
  if (isClaimMarker(rawSse)) return { ok: false, reason: "in-progress" };
  const text = completeGenerationText(rawSse);
  if (text === null) return { ok: false, reason: "failed" };
  const split = splitGenerationText(text);
  if (!split.ok) return { ok: false, reason: "format" };
  const parsed = parseCheck(split.sections.code);
  if (!parsed.ok) return { ok: false, reason: "parse" };
  return {
    ok: true,
    creature: {
      meta: parsed.meta,
      creatureCode: split.sections.code,
      requirementsText: split.sections.requirements,
      designText: split.sections.design,
    },
  };
}

/**
 * True when a reading shows the Attempt was made and its stream did not
 * fail: finished cleanly, or still being stored (the Page can see the end of
 * a stream a moment before the Server's copy is written).
 */
function attemptMade(reading: CreatureReading): boolean {
  return reading.ok || (reading.reason !== "missing" && reading.reason !== "failed");
}

/** One Attempt's stored raw stream, or null. One query. */
async function loadCopy(runId: string, attempt: number, db: Db): Promise<string | null> {
  const row = await db.first<{ raw_sse: string }>(sql("SELECT raw_sse FROM generation_text WHERE run_id = ?1 AND attempt = ?2", runId, attempt));
  return row?.raw_sse ?? null;
}

// ---------------------------------------------------------------------------
// Writing

/** Both writes re-check the Run inside the batch, so only one publish of a Run can land (R25.8). */
const STILL_OPEN = "SELECT 1 FROM runs WHERE run_id = ?1 AND state = 'open' AND published = 0 AND created_at > ?2";

function markRunStatement(runId: string, state: "alive" | "buried", cutoff: number): Statement {
  return sql(`UPDATE runs SET state = ?3, published = 1 WHERE run_id = ?1 AND state = 'open' AND published = 0 AND created_at > ?2`, runId, cutoff, state);
}

/** Runs the batch; 409 `already-published` when another publish landed first, 404 when the Run expired meanwhile. */
async function writeOnce(db: Db, runId: string, now: number, row: Statement, state: "alive" | "buried"): Promise<void> {
  const cutoff = now - ABANDON_AFTER_MS;
  const results = await db.write(row, markRunStatement(runId, state, cutoff));
  if (results[1]?.meta.changes === 1) return;
  const current = await db.first<{ state: RunState; published: number }>(sql("SELECT state, published FROM runs WHERE run_id = ?1", runId));
  if (current !== null && (current.published !== 0 || current.state === "alive" || current.state === "buried")) throw new ApiError("already-published");
  throw new ApiError("run-not-found");
}

// ---------------------------------------------------------------------------
// ALIVE: the Bundle (R26.1, R30.1)

function creditLines(run: PublishRun): readonly CreditLine[] {
  const lines: CreditLine[] = [];
  for (const id of [run.aId, run.bId]) {
    const line = getCatalogEntry(id)?.creditLine;
    if (line === undefined || lines.some((seen) => seen.text === line.text && seen.link === line.link)) continue;
    lines.push(line.link === undefined ? { text: line.text } : { text: line.text, link: line.link });
  }
  return lines;
}

async function storedImages(runId: string, shown: ReadonlySet<string>, db: Db): Promise<readonly BundleImage[]> {
  if (shown.size === 0) return [];
  const rows = await db.all<{ url: string }>(sql("SELECT url FROM images WHERE run_id = ?1 ORDER BY url", runId));
  // The bytes stay in the images table; a Bundle names them by their (runId, url) key (R12.4).
  return rows.filter((row) => shown.has(row.url)).map((row) => ({ src: row.url, bytesKey: row.url }));
}

async function publishAlive(request: Extract<PublishRequest, { state: "alive" }>, run: PublishRun, db: Db, now: number): Promise<void> {
  const records = bothRecords(run);
  if (records === undefined) throw new ApiError("claim-mismatch", { reason: "inputs-missing" });
  const reading = readStoredCreature(await loadCopy(run.runId, request.attempt, db));
  if (!reading.ok) throw new ApiError("no-generation-text", { reason: reading.reason });

  const checked = checkExpectedResult(request.expectedResult, [records[0].sample, records[1].sample]);
  if (!checked.ok) throw new ApiError("invalid-result", { field: `expectedResult${checked.path.slice(1)}`, reason: checked.rule });

  const shown = new Set(checked.result.flatMap((blocks) => blocks.flatMap((block) => (block.kind === "image" ? [block.src] : []))));
  const { creature } = reading;
  const bundle: Bundle = {
    schema: 1,
    runId: run.runId,
    pair: [run.aId, run.bId],
    creature: { name: creature.meta.name, mood: creature.meta.mood },
    creatureCode: creature.creatureCode,
    requirementsText: creature.requirementsText,
    designText: creature.designText,
    inputs: records,
    secondSamples: [baselineSamples(run.aId)?.second ?? null, baselineSamples(run.bId)?.second ?? null],
    images: await storedImages(run.runId, shown, db),
    creditLines: creditLines(run),
    expectedResult: checked.result,
  };
  const bundleJson = serialiseBundle(bundle);
  const insert = sql(
    `INSERT INTO bundles (run_id, created_at, a_id, b_id, name, mood, bundle_json) SELECT ?1, ?3, ?4, ?5, ?6, ?7, ?8 WHERE EXISTS (${STILL_OPEN}) ON CONFLICT (run_id) DO NOTHING`,
    run.runId,
    now - ABANDON_AFTER_MS,
    now,
    run.aId,
    run.bId,
    creature.meta.name,
    creature.meta.mood,
    bundleJson,
  );
  await writeOnce(db, run.runId, now, insert, "alive");
}

// ---------------------------------------------------------------------------
// Buried: the Tombstone (R26.2-R26.4, R36.1)

/** The Fetcher's own error text for each side that has no Input_Record, named by its Catalog entry (R26.3, R26.4). */
function fetchErrorText(run: PublishRun): string | null {
  const lines: string[] = [];
  for (const slot of ["A", "B"] as const) {
    const side = run.inputs[slot];
    if (side?.kind !== "failed") continue;
    lines.push(`${getCatalogEntry(side.entryId)?.name ?? side.entryId}: ${side.errorText}`);
  }
  return lines.length === 0 ? null : lines.join("\n");
}

async function publishBuried(request: Extract<PublishRequest, { state: "buried" }>, run: PublishRun, db: Db, now: number): Promise<void> {
  const needed = neededCopy(request);
  if (needed.kind === "impossible") throw new ApiError("claim-mismatch", { reason: "attempt-not-made" });
  // The implied Attempt must have been made and not failed; its creature, where it parses, names the Tombstone (R36.1).
  let name: string | null = null;
  if (needed.kind === "copy") {
    const reading = readStoredCreature(await loadCopy(run.runId, needed.attempt, db));
    if (!attemptMade(reading)) throw new ApiError("claim-mismatch", { reason: "attempt-not-made" });
    if (reading.ok) name = reading.creature.meta.name;
  }
  const stage: Stage = request.stage;
  const insert = sql(
    `INSERT INTO tombstones (run_id, created_at, a_id, b_id, creature_name, stage, check_name, error_type, fetch_error_text) SELECT ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 WHERE EXISTS (${STILL_OPEN}) ON CONFLICT (run_id) DO NOTHING`,
    run.runId,
    now - ABANDON_AFTER_MS,
    now,
    run.aId,
    run.bId,
    name,
    stage,
    request.check === undefined ? null : ALIVE_CHECK_NAMES[request.check],
    request.errorType,
    stage === "fetch" ? fetchErrorText(run) : null,
  );
  await writeOnce(db, run.runId, now, insert, "buried");
}

// ---------------------------------------------------------------------------
// The handler

export function createPublishHandler(): Handler<PublishRequest> {
  return async (input, context) => {
    const run = await loadPublishRun(input.runId, context.db, context.now);
    assertClaimFits(input, run);
    if (input.state === "alive") await publishAlive(input, run, context.db, context.now);
    else await publishBuried(input, run, context.db, context.now);
    const body: PublishResponse = { runId: input.runId, state: input.state };
    return jsonResponse(body);
  };
}
