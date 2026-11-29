// A D1Database for the Node `worker` Vitest project, over Node's built-in
// SQLite (`node:sqlite`, the engine D1 runs on), with migrations/ applied.
//
// The agent sandbox cannot start workerd (listen() is denied), so Worker
// handlers are also tested in Node against this adapter, with the same
// assertions as their `*.runtime.test.ts` twins (test/cases/). It follows the
// D1 binding's documented and observed behaviour, read from workerd's own
// D1 shim and Miniflare's local D1:
//
// - `prepare(sql).bind(...values)`: numbers and strings pass through,
//   booleans become 0/1, `null` stays, ArrayBuffer, typed arrays and arrays
//   of bytes become BLOBs; anything else (including `undefined`) throws
//   `D1_TYPE_ERROR`. `?1`-numbered and bare `?` parameters both bind by
//   position. Binding returns a new statement.
// - `first()` gives the first row or null; `first(column)` its column, or
//   throws `D1_COLUMN_NOTFOUND` when the column is absent from a row.
//   `all()` and `run()` give `{ success, meta, results }`; `raw()` gives
//   arrays, with the column names first when asked.
// - BLOB columns come back as arrays of byte numbers, as D1 returns them.
// - `batch()` runs its statements in one transaction: when any statement
//   fails, none of them takes effect and the promise rejects.
// - Errors carry D1's prefixes (`D1_ERROR: `, `D1_EXEC_ERROR: `).
// - `meta.changes` counts the rows the statement changed, as SQLite's
//   `total_changes()` does (Miniflare counts it the same way), and
//   `last_row_id` is `last_insert_rowid()`.
//
// Known differences, none of which a test may depend on: `meta.rows_written`
// equals `changes` (D1 also counts index rows, so its number can be
// higher), `meta.rows_read` is the number of rows returned, `duration` is
// 0, and sessions are not replicated (`withSession` returns a session over
// the same database with a null bookmark).

import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import path from "node:path";

const MIGRATIONS_DIR = path.join(import.meta.dirname, "../../../migrations");

type Row = Record<string, unknown>;

/** Converts one bound value the way the D1 binding does, or throws D1_TYPE_ERROR. */
function bindValue(value: unknown): SQLInputValue {
  if (typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null) return null;
  if (Array.isArray(value) && value.every((byte) => typeof byte === "number" && byte >= 0 && byte < 256)) {
    return Uint8Array.from(value as number[]);
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  const shown = typeof value === "undefined" ? "undefined" : typeof value === "bigint" ? value.toString() : `[${typeof value}]`;
  throw new Error(`D1_TYPE_ERROR: Type '${typeof value}' not supported for value '${shown}'`);
}

/** A BLOB cell as D1 returns it: an array of byte numbers. */
function outputValue(value: unknown): unknown {
  return value instanceof Uint8Array ? Array.from(value) : value;
}

function d1Error(prefix: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`${prefix}: ${message}`, { cause: error });
}

interface Executed {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly unknown[])[];
  readonly meta: D1Meta & Record<string, unknown>;
}

class NodeD1Engine {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  #counters(): readonly [number, number] {
    const row = this.db.prepare("SELECT total_changes() AS total, last_insert_rowid() AS last").get() as { total: number; last: number };
    return [row.total, row.last];
  }

  /** Runs one statement and reports it as D1 would. Throws SQLite's error unprefixed. */
  execute(sqlText: string, params: readonly SQLInputValue[]): Executed {
    const [totalBefore] = this.#counters();
    const statement: StatementSync = this.db.prepare(sqlText);
    const columns = statement.columns().map((column) => column.name);
    let rows: unknown[][] = [];
    if (columns.length > 0) {
      statement.setReturnArrays(true);
      rows = (statement.all(...params) as unknown as unknown[][]).map((row) => row.map(outputValue));
    } else {
      statement.run(...params);
    }
    const [totalAfter, lastRowId] = this.#counters();
    const changes = totalAfter - totalBefore;
    return {
      columns,
      rows,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: rows.length,
        rows_written: changes,
        last_row_id: lastRowId,
        changed_db: changes > 0,
        changes,
        served_by: "node:sqlite",
      },
    };
  }

  /** Runs statements in one transaction; any failure rolls all of them back. */
  transaction(statements: readonly NodeD1PreparedStatement[]): Executed[] {
    this.db.exec("BEGIN");
    try {
      const results = statements.map((statement) => this.execute(statement.statement, statement.params));
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

function toObjects(executed: Executed): Row[] {
  return executed.rows.map((row) => Object.fromEntries(executed.columns.map((column, i) => [column, row[i]])));
}

function toResult<T>(executed: Executed): D1Result<T> {
  return { success: true, meta: executed.meta, results: toObjects(executed) as T[] };
}

export class NodeD1PreparedStatement {
  readonly #engine: NodeD1Engine;
  readonly statement: string;
  readonly params: readonly SQLInputValue[];

  constructor(engine: NodeD1Engine, statement: string, params: readonly SQLInputValue[] = []) {
    this.#engine = engine;
    this.statement = statement;
    this.params = params;
  }

  bind(...values: unknown[]): NodeD1PreparedStatement {
    return new NodeD1PreparedStatement(this.#engine, this.statement, values.map(bindValue));
  }

  #run(): Executed {
    try {
      return this.#engine.execute(this.statement, this.params);
    } catch (error) {
      throw d1Error("D1_ERROR", error);
    }
  }

  first<T = Row>(colName?: string): Promise<T | null> {
    return Promise.resolve().then(() => {
      const [row] = toObjects(this.#run());
      if (row === undefined) return null;
      if (colName === undefined) return row as T;
      if (row[colName] === undefined) throw new Error(`D1_COLUMN_NOTFOUND: Column not found (${colName})`);
      return row[colName] as T;
    });
  }

  run<T = Row>(): Promise<D1Result<T>> {
    return Promise.resolve().then(() => toResult<T>(this.#run()));
  }

  all<T = Row>(): Promise<D1Result<T>> {
    return Promise.resolve().then(() => toResult<T>(this.#run()));
  }

  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    return Promise.resolve().then(() => {
      const executed = this.#run();
      const rows = executed.rows.map((row) => [...row]);
      return (options?.columnNames === true ? [[...executed.columns], ...rows] : rows) as T[];
    });
  }
}

function batchOn(engine: NodeD1Engine, statements: readonly D1PreparedStatement[]): Promise<D1Result[]> {
  return Promise.resolve().then(() => {
    const own = statements.map((statement) => {
      if (!(statement instanceof NodeD1PreparedStatement)) throw new Error("D1_ERROR: batch() takes statements prepared on this database");
      return statement;
    });
    try {
      return engine.transaction(own).map((executed) => toResult(executed));
    } catch (error) {
      throw d1Error("D1_ERROR", error);
    }
  });
}

class NodeD1Session {
  readonly #engine: NodeD1Engine;
  constructor(engine: NodeD1Engine) {
    this.#engine = engine;
  }
  prepare(query: string): D1PreparedStatement {
    return new NodeD1PreparedStatement(this.#engine, query) as unknown as D1PreparedStatement;
  }
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    return batchOn(this.#engine, statements) as Promise<D1Result<T>[]>;
  }
  getBookmark(): string | null {
    return null;
  }
}

/** A D1Database over one in-memory (or file) SQLite database. */
export class NodeD1 {
  readonly #engine: NodeD1Engine;

  constructor(location = ":memory:") {
    this.#engine = new NodeD1Engine(new DatabaseSync(location));
  }

  /** The underlying SQLite handle, for test inspection that must not go through D1 semantics. */
  get sqlite(): DatabaseSync {
    return this.#engine.db;
  }

  prepare(query: string): D1PreparedStatement {
    return new NodeD1PreparedStatement(this.#engine, query) as unknown as D1PreparedStatement;
  }

  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    return batchOn(this.#engine, statements) as Promise<D1Result<T>[]>;
  }

  /** Runs each line of `query` as one statement, as the D1 binding's exec() does. */
  exec(query: string): Promise<D1ExecResult> {
    return Promise.resolve().then(() => {
      const lines = query.trim().split("\n");
      for (const [i, line] of lines.entries()) {
        try {
          this.#engine.db.exec(line);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`D1_EXEC_ERROR: Error in line ${i + 1}: ${line}: ${message}`, { cause: error });
        }
      }
      return { count: lines.length, duration: 0 };
    });
  }

  withSession(): D1DatabaseSession {
    // D1DatabaseSession is declared as an abstract class; the session is a structural stand-in.
    const session: unknown = new NodeD1Session(this.#engine);
    return session as D1DatabaseSession;
  }

  dump(): Promise<ArrayBuffer> {
    return Promise.reject(new Error("D1_DUMP_ERROR: dump() applies only to deprecated alpha databases"));
  }

  close(): void {
    this.#engine.db.close();
  }
}

/** Applies every migration in migrations/, split the way the worker-runtime project and Wrangler split them. */
export async function applyMigrations(d1: NodeD1): Promise<void> {
  for (const migration of await readD1Migrations(MIGRATIONS_DIR)) {
    for (const query of migration.queries) d1.sqlite.exec(query);
  }
}

/**
 * A fresh in-memory database with migrations/ applied, typed as the binding.
 * D1Database is declared as an abstract class, so the adapter is a
 * structural stand-in for it, never an instance.
 */
export async function migratedNodeD1(): Promise<NodeD1 & D1Database> {
  const d1 = new NodeD1();
  await applyMigrations(d1);
  const binding: unknown = d1;
  return binding as NodeD1 & D1Database;
}
