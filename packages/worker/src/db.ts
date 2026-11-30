// D1 access and the per-request platform budget (task 10.3; R27.2, R27.3,
// R27.5). Every Worker module reaches D1 and upstream `fetch` through this
// file, so the free-plan limits are enforced in one place:
//
// - At most 50 D1 queries and 50 outgoing subrequests per invocation (R27.3).
//   A `Budget` is created per request (and per scheduled run) and charged
//   *before* each query or subrequest, so the 51st of either throws
//   `BudgetExceeded` and never reaches the platform. `db.batch()` is one
//   query, as D1 counts it.
// - At most 100 bound parameters per statement (`TooManyParams`).
// - At most 2,000,000 bytes per row (`RowTooLarge`): the bound values of one
//   statement are summed before it is sent, so an oversized Bundle,
//   Generation_Text or image never reaches D1 (R27.2).
// - The daily row-write guard (R27.5): every write goes through
//   `Db.write()`, which adds the rows D1 reports as written (`rows_written`,
//   index updates included) to `writes_day` for the current UTC day. At
//   95,000 the Server stops creating Runs (`WriteGuardTripped`).
//
// Reads go through `first()` / `all()`, which accept only SELECT (or WITH)
// statements, so no write can bypass the counter.

/** D1 queries allowed per invocation on the free plan (R27.3). */
export const MAX_D1_QUERIES = 50;
/** Outgoing subrequests allowed per invocation on the free plan (R27.3). */
export const MAX_SUBREQUESTS = 50;
/** Bound parameters allowed in one D1 statement. */
export const MAX_BOUND_PARAMS = 100;
/** D1's maximum string, BLOB or row size: 2,000,000 bytes (R27.2). */
export const MAX_ROW_BYTES = 2_000_000;
/** At this many rows written in one UTC day the Server stops creating Runs (R27.5). */
export const WRITES_DAY_STOP = 95_000;
/** The platform's daily row-write limit, which `WRITES_DAY_STOP` keeps clear of (R27.5). */
export const WRITES_DAY_LIMIT = 100_000;

export type BudgetResource = "d1-query" | "subrequest";

/** Thrown before the call that would exceed a per-invocation limit (R27.3). */
export class BudgetExceeded extends Error {
  override readonly name = "BudgetExceeded";
  readonly resource: BudgetResource;
  readonly limit: number;
  constructor(resource: BudgetResource, limit: number) {
    super(`per-request budget of ${limit} ${resource === "d1-query" ? "D1 queries" : "subrequests"} exhausted`);
    this.resource = resource;
    this.limit = limit;
  }
}

/** Thrown when a statement would bind more than `MAX_BOUND_PARAMS` values. */
export class TooManyParams extends Error {
  override readonly name = "TooManyParams";
  readonly count: number;
  constructor(count: number) {
    super(`a D1 statement may bind at most ${MAX_BOUND_PARAMS} values, got ${count}`);
    this.count = count;
  }
}

/** Thrown when a statement's bound values add up to more than `MAX_ROW_BYTES` (R27.2). */
export class RowTooLarge extends Error {
  override readonly name = "RowTooLarge";
  /** A lower bound on the size: the guard stops counting once the limit is passed. */
  readonly bytes: number;
  constructor(bytes: number) {
    super(`a D1 row may hold at most ${MAX_ROW_BYTES} bytes, the bound values hold at least ${bytes}`);
    this.bytes = bytes;
  }
}

/** Thrown when a statement is sent through the wrong method (a write through `first`, a read through `write`). */
export class StatementKindError extends Error {
  override readonly name = "StatementKindError";
}

/** Thrown when today's row writes have reached `WRITES_DAY_STOP`, so no new Run may be created (R27.5). */
export class WriteGuardTripped extends Error {
  override readonly name = "WriteGuardTripped";
  readonly count: number;
  constructor(count: number) {
    super(`${count} rows written today; new Runs stop at ${WRITES_DAY_STOP}`);
    this.count = count;
  }
}

/**
 * Counts the D1 queries and outgoing subrequests of one invocation and
 * refuses the one that would exceed the limit (R27.3). Create one per
 * request; never share one between requests.
 */
export class Budget {
  readonly maxQueries: number;
  readonly maxSubrequests: number;
  #queries = 0;
  #subrequests = 0;

  constructor(limits: { readonly maxQueries?: number; readonly maxSubrequests?: number } = {}) {
    this.maxQueries = limits.maxQueries ?? MAX_D1_QUERIES;
    this.maxSubrequests = limits.maxSubrequests ?? MAX_SUBREQUESTS;
  }

  get queries(): number {
    return this.#queries;
  }

  get subrequests(): number {
    return this.#subrequests;
  }

  /** Records one D1 query (a whole `batch()` is one), or throws `BudgetExceeded` if none is left. */
  chargeQuery(): void {
    if (this.#queries >= this.maxQueries) throw new BudgetExceeded("d1-query", this.maxQueries);
    this.#queries += 1;
  }

  /** Records one outgoing subrequest, or throws `BudgetExceeded` if none is left. */
  chargeSubrequest(): void {
    if (this.#subrequests >= this.maxSubrequests) throw new BudgetExceeded("subrequest", this.maxSubrequests);
    this.#subrequests += 1;
  }
}

export type FetchFn = (input: Request | string, init?: RequestInit) => Promise<Response>;

/**
 * Wraps a fetch function so every call is charged to `budget` first. The
 * Fetcher, Media_Proxy and OpenRouter client take the result as their
 * injected fetch, so no outgoing request escapes the count.
 */
export function budgetedFetch(budget: Budget, fetchFn: FetchFn): FetchFn {
  return (input, init) => {
    budget.chargeSubrequest();
    return fetchFn(input, init);
  };
}

// ---------------------------------------------------------------------------
// Statements

/** A value D1 can bind. Booleans are stored as 0/1 by the caller, so the type is unambiguous. */
export type D1Value = string | number | null | ArrayBuffer | Uint8Array;

/** A statement checked against the parameter and row-size limits, ready for `Db`. */
export interface Statement {
  readonly sql: string;
  readonly params: readonly D1Value[];
}

/**
 * The UTF-8 size of `text`, or a value above `limit` as soon as the size is
 * known to exceed it. Cheap for short strings and for strings that are
 * clearly within or clearly beyond the limit, so the guard stays inside the
 * 10 ms CPU budget (R27.4) for a 2 MB Generation_Text: a long string is
 * measured by the runtime's native encoder (task 18.4 measured the
 * JavaScript loop at about 1.2 ms for a 600 KB stream copy, the encoder at
 * under 0.1 ms).
 */
function utf8BytesUpTo(text: string, limit: number): number {
  // Every UTF-16 code unit is 1 to 3 UTF-8 bytes (a surrogate pair is 4 bytes
  // for 2 units), so a string longer than the limit is over it already.
  if (text.length > limit) return text.length;
  return text.length > NATIVE_COUNT_FROM ? new TextEncoder().encode(text).byteLength : exactUtf8Bytes(text);
}

/** Strings longer than this many units are measured with TextEncoder; shorter ones without allocating. */
const NATIVE_COUNT_FROM = 4096;

function exactUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** The bytes one bound value adds to a row, as D1 stores it. */
export function valueBytes(value: D1Value, limit = MAX_ROW_BYTES): number {
  if (value === null) return 0;
  if (typeof value === "number") return 8;
  if (typeof value === "string") return utf8BytesUpTo(value, limit);
  return value.byteLength;
}

/**
 * Builds a statement after checking it binds at most `MAX_BOUND_PARAMS`
 * values whose sizes add up to at most `MAX_ROW_BYTES`. Throws
 * `TooManyParams` or `RowTooLarge` before anything reaches D1.
 */
export function sql(text: string, ...params: D1Value[]): Statement {
  if (params.length > MAX_BOUND_PARAMS) throw new TooManyParams(params.length);
  let total = 0;
  for (const value of params) {
    total += valueBytes(value, MAX_ROW_BYTES - total);
    if (total > MAX_ROW_BYTES) throw new RowTooLarge(total);
  }
  return { sql: text, params };
}

const READ_STATEMENT = /^\s*(?:SELECT|WITH)\b/i;
const WRITE_STATEMENT = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i;

/** `YYYY-MM-DD` of the UTC day containing `epochMs` (the quota and write counters' key, OD-8). */
export function utcDay(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/** Whether a new Run may be created when `count` rows were written today (R27.5). */
export function writeGuardAllows(count: number): boolean {
  return count < WRITES_DAY_STOP;
}

// ---------------------------------------------------------------------------
// Db

/**
 * Typed D1 access for one invocation. Every call is charged to the request's
 * `Budget`; every write updates the `writes_day` counter.
 */
export class Db {
  readonly budget: Budget;
  readonly #d1: D1Database;
  readonly #now: () => number;
  #rowsWritten = 0;

  constructor(d1: D1Database, budget: Budget, now: () => number = Date.now) {
    this.#d1 = d1;
    this.budget = budget;
    this.#now = now;
  }

  /** Rows D1 reported as written by this Db's writes, the counter updates included. */
  get rowsWritten(): number {
    return this.#rowsWritten;
  }

  #prepare(statement: Statement): D1PreparedStatement {
    return this.#d1.prepare(statement.sql).bind(...statement.params);
  }

  /** The first row of a SELECT, or null. One query. */
  async first<Row extends object>(statement: Statement): Promise<Row | null> {
    assertKind(statement, READ_STATEMENT, "first() takes a SELECT statement");
    this.budget.chargeQuery();
    return this.#prepare(statement).first<Row>();
  }

  /** Every row of a SELECT. One query. */
  async all<Row extends object>(statement: Statement): Promise<Row[]> {
    assertKind(statement, READ_STATEMENT, "all() takes a SELECT statement");
    this.budget.chargeQuery();
    const result = await this.#prepare(statement).all<Row>();
    return result.results;
  }

  /**
   * Runs INSERT/UPDATE/DELETE statements as one atomic `batch()` (one
   * query), then adds the rows written to today's `writes_day` count (a
   * second query). Returns D1's result per statement.
   */
  async write(...statements: Statement[]): Promise<D1Result[]> {
    if (statements.length === 0) return [];
    for (const statement of statements) assertKind(statement, WRITE_STATEMENT, "write() takes INSERT, UPDATE, DELETE or REPLACE statements");
    // Both queries are charged up front, so a write never lands uncounted.
    this.budget.chargeQuery();
    this.budget.chargeQuery();
    const results = await this.#d1.batch(statements.map((s) => this.#prepare(s)));
    const written = results.reduce((sum, result) => sum + result.meta.rows_written, 0);
    await this.#countWrites(written);
    return results;
  }

  async #countWrites(written: number): Promise<void> {
    // The counter row's own write is counted as one more row. D1 may report
    // the upsert as more than one row (its index), which `rowsWritten`
    // records; the daily count stays a close lower bound, and the 5,000-row
    // margin between WRITES_DAY_STOP and WRITES_DAY_LIMIT absorbs it.
    const delta = written + 1;
    const counter = sql(
      "INSERT INTO writes_day (utc_day, count) VALUES (?1, ?2) ON CONFLICT (utc_day) DO UPDATE SET count = count + ?2",
      utcDay(this.#now()),
      delta,
    );
    const result = await this.#prepare(counter).run();
    this.#rowsWritten += written + result.meta.rows_written;
  }

  /** Rows written so far in the current UTC day, by the `writes_day` counter. One query. */
  async writesToday(): Promise<number> {
    const row = await this.first<{ count: number }>(sql("SELECT count FROM writes_day WHERE utc_day = ?1", utcDay(this.#now())));
    return row?.count ?? 0;
  }

  /** Throws `WriteGuardTripped` when today's writes have reached `WRITES_DAY_STOP` (R27.5). One query. */
  async assertRunCreationAllowed(): Promise<void> {
    const count = await this.writesToday();
    if (!writeGuardAllows(count)) throw new WriteGuardTripped(count);
  }
}

function assertKind(statement: Statement, kind: RegExp, message: string): void {
  if (!kind.test(statement.sql)) throw new StatementKindError(message);
}

// ---------------------------------------------------------------------------
// Row types, one per table in migrations/0001_init.sql (design.md "D1 schema")

export type RunState = "open" | "alive" | "buried" | "abandoned";

export interface RunRow {
  readonly run_id: string;
  readonly a_id: string;
  readonly b_id: string;
  readonly created_at: number;
  readonly state: RunState;
  readonly visitor_key: string;
  readonly published: 0 | 1;
}

export interface InputRecordRow {
  readonly run_id: string;
  readonly slot: "A" | "B";
  readonly entry_id: string;
  readonly source: "live" | "fossil" | "failed";
  readonly fetched_at: number;
  readonly error_text: string | null;
  readonly sample_json: string;
}

export interface GenerationTextRow {
  readonly run_id: string;
  readonly attempt: number;
  readonly raw_sse: string;
}

export interface ImageRow {
  readonly run_id: string;
  readonly url: string;
  /** D1 returns a BLOB as an array of byte numbers (`blobBytes` in media.ts converts it). */
  readonly bytes: readonly number[];
}

export interface BundleRow {
  readonly run_id: string;
  readonly created_at: number;
  readonly a_id: string;
  readonly b_id: string;
  readonly name: string;
  readonly mood: string;
  readonly bundle_json: string;
  readonly hidden: 0 | 1;
  readonly is_seed: 0 | 1;
}

export interface TombstoneRow {
  readonly run_id: string;
  readonly created_at: number;
  readonly a_id: string;
  readonly b_id: string;
  readonly creature_name: string | null;
  readonly stage: string;
  readonly check_name: string | null;
  readonly error_type: string | null;
  readonly fetch_error_text: string | null;
}

export interface FossilRow {
  readonly entry_id: string;
  readonly sample_json: string;
  readonly fetched_at: number;
}

export interface QuotaDayRow {
  readonly utc_day: string;
  readonly scope: string;
  readonly count: number;
}

export interface WritesDayRow {
  readonly utc_day: string;
  readonly count: number;
}

export interface ReportRow {
  readonly creature_id: string;
  readonly visitor_key: string;
  readonly reason: string;
  readonly created_at: number;
}

export interface HostLastRequestRow {
  readonly host: string;
  readonly last_request_at: number;
  readonly minute_window_start: number;
  readonly minute_count: number;
}
