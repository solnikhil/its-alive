// Tool logic of the api-morgue MCP server (Morgue_MCP, R8), kept apart from
// the MCP transport (morgue-server.ts registers these on an McpServer,
// server.ts connects it to stdio) so it is testable without a protocol.
//
// The four tools (R8.1):
//
// - list_apis:   every Catalog_Entry's id, name, one-line description, tags
//                and alive flag (R8.2).
// - inspect_api: one entry's full record, Fossil, Second_Sample, Credit_Line
//                and last test time, read from the same `catalog/fossils/`
//                files the Lab_App is built from (R8.3).
// - resurrect:   the Resurrect_Script's re-test (tools/lib/retest.ts) of one
//                entry, returning the same report the CLI prints (R8.4).
// - score_pair:  the shared Pair_Scorer's score and reason and the stored
//                Worked_Example for two entries (R8.5).
//
// An id that is not in the Catalog gives an error naming it and listing
// every valid id (R8.6), worded like the CLI's (R7.5).
//
// Decisions recorded here (task 9.1):
//
// - resurrect takes the CLI's `--update-alive` as an optional `updateAlive`
//   that defaults to false, so the server never flips an alive flag unless
//   asked (R7.4).
// - resurrect calls run one at a time and share one HostSpacer for the life
//   of the server, so two calls never write the same files at once and
//   requests to one host stay at least 1 s apart across calls (R4.2).
// - score_pair refuses the same id twice, as /api/run does (R9.3). A Pair
//   with a Dead_Card is scored (the Pair_Scorer reads only tags) and has no
//   Worked_Example (R6.1 stores one per live Pair), so `workedExample` is null.
// - inspect_api reports every sample file that exists, whatever the alive
//   flag says, and `lastTest` is the newer of `<id>.tested.json` and
//   `<id>.dead.json`. A missing file is null; a file that is not valid JSON
//   or not a test record is an error naming the file.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CATALOG,
  CATALOG_IDS,
  DEAD_CARD_FILE_KIND,
  fossilFileName,
  getCatalogEntry,
  getWorkedExample,
  scorePair,
  type CatalogEntry,
  type CatalogEntryId,
  type CreditLine,
  type DeadCardTestRecord,
  type FossilTestRecord,
  type IsoTimestamp,
  type JoinTag,
  type Mood,
  type DataTypeTag,
  type TrimmedSample,
} from "@its-alive/shared";
import { unknownIdMessage } from "../lib/resurrect-cli.ts";
import { HostSpacer, retestEntry, systemClock, type Clock, type RetestReport } from "../lib/retest.ts";

/** The tools the Morgue_MCP exposes, exactly these and in this order (R8.1). */
export const MORGUE_TOOL_NAMES = ["list_apis", "inspect_api", "resurrect", "score_pair"] as const;
export type MorgueToolName = (typeof MORGUE_TOOL_NAMES)[number];

/** A tool's value, or the error text the client is shown as a tool error. */
export type MorgueResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

/** One list_apis row (R8.2). */
export interface ApiSummary {
  readonly id: CatalogEntryId;
  readonly name: string;
  readonly description: string;
  readonly dataTypeTags: readonly DataTypeTag[];
  readonly moodTags: readonly Mood[];
  readonly joinTags: readonly JoinTag[];
  readonly alive: boolean;
}

/** The last re-test on file for an entry. */
export type LastTest =
  | { readonly kind: "tested"; readonly record: FossilTestRecord }
  | { readonly kind: "dead"; readonly record: DeadCardTestRecord };

/** inspect_api's answer (R8.3). */
export interface ApiInspection {
  readonly entry: CatalogEntry;
  /** `<id>.fossil.json`, or null when the file does not exist (every Dead_Card, R3.3). */
  readonly fossil: TrimmedSample | null;
  /** `<id>.second.json`, or null when the file does not exist. */
  readonly secondSample: TrimmedSample | null;
  readonly creditLine: CreditLine;
  /** `lastTest.record.testedAt`, or null when the entry has never been re-tested. */
  readonly lastTestedAt: IsoTimestamp | null;
  readonly lastTest: LastTest | null;
}

/** score_pair's answer (R8.5). */
export interface PairScoreAnswer {
  readonly a: CatalogEntryId;
  readonly b: CatalogEntryId;
  /** Integer from 0 to 100, from the shared Pair_Scorer (R5.3). */
  readonly score: number;
  readonly reason: string;
  /** The stored Worked_Example, or null for a Pair with a Dead_Card (R6.1). */
  readonly workedExample: string | null;
}

export interface MorgueOptions {
  /** Directory holding the Catalog's sample files (`FOSSIL_DIR_FROM_ROOT` in the repository). */
  readonly fossilDir: string;
  /** The entries.ts file resurrect edits when `updateAlive` changes a flag. */
  readonly entriesPath: string;
  readonly fetch?: typeof fetch;
  readonly clock?: Clock;
  readonly timeoutMs?: number;
}

/** The error for one or more ids that are not in the Catalog (R8.6). */
export function unknownIdsMessage(ids: readonly string[]): string {
  const [first, ...rest] = ids;
  if (first === undefined) throw new Error("unknownIdsMessage needs at least one id");
  if (rest.length === 0) return unknownIdMessage(first);
  return `Unknown Catalog_Entry ids ${ids.map((id) => `"${id}"`).join(", ")}. Valid ids: ${CATALOG_IDS.join(", ")}`;
}

function summarise(entry: CatalogEntry): ApiSummary {
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    dataTypeTags: entry.dataTypeTags,
    moodTags: entry.moodTags,
    joinTags: entry.joinTags,
    alive: entry.alive,
  };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && (error as { readonly code?: unknown }).code === "ENOENT";
}

/** The parsed JSON of a file, or undefined when it does not exist. */
async function readJsonFile(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error: unknown) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    throw new Error(`${path}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

/**
 * A test record's file contents, checked for the fields inspect_api reads
 * (the rest of the record is as the Resurrect_Script wrote it).
 */
function checkTestRecord(value: unknown, path: string, id: CatalogEntryId): object {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path}: not a test record (expected a JSON object)`);
  const record = value as Record<string, unknown>;
  if (record.entryId !== id) throw new Error(`${path}: not a test record for "${id}" (entryId is ${JSON.stringify(record.entryId)})`);
  if (typeof record.testedAt !== "string") throw new Error(`${path}: not a test record (testedAt is not a string)`);
  return value;
}

/** The newer of two test records by `testedAt` (ISO timestamps sort as text). */
function newerTest(tested: FossilTestRecord | undefined, dead: DeadCardTestRecord | undefined): LastTest | null {
  if (tested !== undefined && (dead === undefined || tested.testedAt >= dead.testedAt)) return { kind: "tested", record: tested };
  if (dead !== undefined) return { kind: "dead", record: dead };
  return null;
}

/** The api-morgue tools over one fossils directory and entries file. */
export class Morgue {
  readonly #options: MorgueOptions;
  readonly #clock: Clock;
  readonly #spacer: HostSpacer;
  /** Tail of the resurrect queue: each re-test starts after the previous one settles. */
  #resurrectQueue: Promise<unknown> = Promise.resolve();

  constructor(options: MorgueOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
    this.#spacer = new HostSpacer(this.#clock);
  }

  /** list_apis (R8.2): every Catalog_Entry, in Catalog order. */
  listApis(): readonly ApiSummary[] {
    return CATALOG.map(summarise);
  }

  /** inspect_api (R8.3). */
  async inspectApi(id: string): Promise<MorgueResult<ApiInspection>> {
    const entry = getCatalogEntry(id);
    if (entry === undefined) return { ok: false, error: unknownIdsMessage([id]) };
    const path = (kind: "fossil" | "second" | "tested" | typeof DEAD_CARD_FILE_KIND): string => join(this.#options.fossilDir, fossilFileName(entry.id, kind));
    const [fossil, secondSample, testedJson, deadJson] = await Promise.all([
      readJsonFile(path("fossil")),
      readJsonFile(path("second")),
      readJsonFile(path("tested")),
      readJsonFile(path(DEAD_CARD_FILE_KIND)),
    ]);
    const tested = testedJson === undefined ? undefined : (checkTestRecord(testedJson, path("tested"), entry.id) as FossilTestRecord);
    const dead = deadJson === undefined ? undefined : (checkTestRecord(deadJson, path(DEAD_CARD_FILE_KIND), entry.id) as DeadCardTestRecord);
    const lastTest = newerTest(tested, dead);
    return {
      ok: true,
      value: {
        entry,
        fossil: (fossil ?? null) as TrimmedSample | null,
        secondSample: (secondSample ?? null) as TrimmedSample | null,
        creditLine: entry.creditLine,
        lastTestedAt: lastTest === null ? null : lastTest.record.testedAt,
        lastTest,
      },
    };
  }

  /**
   * resurrect (R8.4): the Resurrect_Script's re-test of one entry, as the
   * same RetestReport the CLI prints with `formatReport`. Calls run one at a
   * time. Rejects only when writing files or the alive flag fails, as the CLI does.
   */
  async resurrect(id: string, updateAlive = false): Promise<MorgueResult<RetestReport>> {
    const entry = getCatalogEntry(id);
    if (entry === undefined) return { ok: false, error: unknownIdsMessage([id]) };
    const run = this.#resurrectQueue.then(() =>
      retestEntry(entry, {
        fossilDir: this.#options.fossilDir,
        entriesPath: this.#options.entriesPath,
        updateAlive,
        clock: this.#clock,
        spacer: this.#spacer,
        ...(this.#options.fetch === undefined ? {} : { fetch: this.#options.fetch }),
        ...(this.#options.timeoutMs === undefined ? {} : { timeoutMs: this.#options.timeoutMs }),
      }),
    );
    this.#resurrectQueue = run.catch(() => undefined);
    return { ok: true, value: await run };
  }

  /** score_pair (R8.5): the shared Pair_Scorer and the stored Worked_Example. */
  scorePair(a: string, b: string): MorgueResult<PairScoreAnswer> {
    const entryA = getCatalogEntry(a);
    const entryB = getCatalogEntry(b);
    const unknown = [...new Set([a, b])].filter((id) => getCatalogEntry(id) === undefined);
    if (entryA === undefined || entryB === undefined) return { ok: false, error: unknownIdsMessage(unknown) };
    if (entryA.id === entryB.id) return { ok: false, error: `score_pair needs two different Catalog_Entry ids; got "${a}" twice` };
    const { score, reason } = scorePair(entryA, entryB);
    return { ok: true, value: { a: entryA.id, b: entryB.id, score, reason, workedExample: getWorkedExample(entryA.id, entryB.id) ?? null } };
  }
}
