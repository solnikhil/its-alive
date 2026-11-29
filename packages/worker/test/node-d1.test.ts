// The node:sqlite D1 adapter keeps the D1 semantics the Worker relies on
// (test/node-d1.ts): binding and type conversion, first/all/run/raw result
// shapes, BLOBs as byte arrays, batch atomicity, meta.changes, error
// prefixes, and the schema of migrations/.

import { afterEach, describe, expect, it } from "vitest";
import { APP_TABLES, tableNames } from "./d1.ts";
import { migratedNodeD1, type NodeD1 } from "./node-d1.ts";

let open: NodeD1[] = [];

async function fresh(): Promise<NodeD1 & D1Database> {
  const d1 = await migratedNodeD1();
  open.push(d1);
  return d1;
}

afterEach(() => {
  for (const d1 of open) d1.close();
  open = [];
});

describe("migrations", () => {
  it("creates every application table of migrations/", async () => {
    const d1 = await fresh();
    expect((await tableNames(d1)).sort()).toEqual([...APP_TABLES].sort());
  });
});

describe("prepare and bind", () => {
  it("binds ?N parameters by number and bare ? parameters by position", async () => {
    const d1 = await fresh();
    await d1.prepare("INSERT INTO fossils (entry_id, sample_json, fetched_at) VALUES (?1, ?2, ?3)").bind("a", "{}", 5).run();
    await d1.prepare("INSERT INTO fossils (entry_id, sample_json, fetched_at) VALUES (?, ?, ?)").bind("b", "[]", 6).run();
    const repeated = await d1.prepare("SELECT ?1 AS x, ?1 AS y, ?2 AS z").bind(7, "w").first();
    expect(repeated).toEqual({ x: 7, y: 7, z: "w" });
    const rows = await d1.prepare("SELECT entry_id, fetched_at FROM fossils ORDER BY entry_id").all<{ entry_id: string; fetched_at: number }>();
    expect(rows.results).toEqual([
      { entry_id: "a", fetched_at: 5 },
      { entry_id: "b", fetched_at: 6 },
    ]);
  });

  it("returns a new statement from bind, leaving the prepared one unbound", async () => {
    const d1 = await fresh();
    const prepared = d1.prepare("SELECT ?1 AS v");
    const bound = prepared.bind(1);
    expect(bound).not.toBe(prepared);
    expect(await bound.first("v")).toBe(1);
    expect(await prepared.bind(2).first("v")).toBe(2);
  });

  it("stores booleans as 0 and 1", async () => {
    const d1 = await fresh();
    expect(await d1.prepare("SELECT ?1 AS t, ?2 AS f").bind(true, false).first()).toEqual({ t: 1, f: 0 });
  });

  it("refuses undefined, objects and functions with D1_TYPE_ERROR", async () => {
    const d1 = await fresh();
    const statement = d1.prepare("SELECT ?1");
    expect(() => statement.bind(undefined)).toThrow(/^D1_TYPE_ERROR: Type 'undefined' not supported/);
    expect(() => statement.bind({ a: 1 })).toThrow(/^D1_TYPE_ERROR: Type 'object'/);
    expect(() => statement.bind(() => 1)).toThrow(/^D1_TYPE_ERROR: Type 'function'/);
    expect(() => statement.bind([1, 300])).toThrow(/^D1_TYPE_ERROR/);
  });

  it("stores ArrayBuffer, typed arrays and byte arrays as BLOBs and returns them as byte arrays", async () => {
    const d1 = await fresh();
    const insert = d1.prepare("INSERT INTO images (run_id, url, bytes) VALUES (?1, ?2, ?3)");
    await insert.bind("r", "u1", new Uint8Array([1, 2, 3]).buffer).run();
    await insert.bind("r", "u2", new Uint8Array([9, 8, 7, 6]).subarray(1, 3)).run();
    await insert.bind("r", "u3", [0, 255]).run();
    const rows = await d1.prepare("SELECT url, bytes, typeof(bytes) AS kind FROM images ORDER BY url").all();
    expect(rows.results).toEqual([
      { url: "u1", bytes: [1, 2, 3], kind: "blob" },
      { url: "u2", bytes: [8, 7], kind: "blob" },
      { url: "u3", bytes: [0, 255], kind: "blob" },
    ]);
  });
});

describe("result shapes", () => {
  it("first() gives the first row or null, first(column) the value or D1_COLUMN_NOTFOUND", async () => {
    const d1 = await fresh();
    expect(await d1.prepare("SELECT * FROM fossils").first()).toBeNull();
    expect(await d1.prepare("SELECT * FROM fossils").first("entry_id")).toBeNull();
    expect(await d1.prepare("SELECT 1 AS one, NULL AS empty_value").first("empty_value")).toBeNull();
    await expect(d1.prepare("SELECT 1 AS one").first("two")).rejects.toThrow("D1_COLUMN_NOTFOUND: Column not found (two)");
  });

  it("all() and run() give success, meta and results", async () => {
    const d1 = await fresh();
    const inserted = await d1.prepare("INSERT INTO writes_day (utc_day, count) VALUES ('2026-12-01', 1)").run();
    expect(inserted.success).toBe(true);
    expect(inserted.results).toEqual([]);
    expect(inserted.meta).toMatchObject({ changes: 1, rows_written: 1, changed_db: true });
    const all = await d1.prepare("SELECT utc_day, count FROM writes_day").all();
    expect(all).toMatchObject({ success: true, results: [{ utc_day: "2026-12-01", count: 1 }], meta: { changes: 0, rows_read: 1 } });
    const returning = await d1.prepare("UPDATE writes_day SET count = count + 1 RETURNING count").run();
    expect(returning.results).toEqual([{ count: 2 }]);
    expect(returning.meta.changes).toBe(1);
  });

  it("raw() gives arrays, with the column names first when asked", async () => {
    const d1 = await fresh();
    expect(await d1.prepare("SELECT 1 AS a, 'x' AS b").raw()).toEqual([[1, "x"]]);
    expect(await d1.prepare("SELECT 1 AS a, 'x' AS b").raw({ columnNames: true })).toEqual([["a", "b"], [1, "x"]]);
  });

  it("reports meta.changes 0 for an upsert whose DO UPDATE WHERE is false, and 1 when it applies", async () => {
    const d1 = await fresh();
    const claim = d1.prepare(
      "INSERT INTO host_last_request (host, last_request_at, minute_window_start, minute_count) VALUES (?1, ?2, ?2, 1) " +
        "ON CONFLICT (host) DO UPDATE SET last_request_at = ?2 WHERE ?2 - host_last_request.last_request_at >= 1000",
    );
    expect((await claim.bind("h", 10_000).run()).meta.changes).toBe(1);
    expect((await claim.bind("h", 10_500).run()).meta.changes).toBe(0);
    expect((await claim.bind("h", 11_000).run()).meta.changes).toBe(1);
  });

  it("prefixes SQL errors with D1_ERROR", async () => {
    const d1 = await fresh();
    await expect(d1.prepare("SELECT * FROM no_such_table").all()).rejects.toThrow(/^D1_ERROR: no such table: no_such_table/);
  });
});

describe("batch", () => {
  it("runs the statements in order and returns one result per statement", async () => {
    const d1 = await fresh();
    const results = await d1.batch([
      d1.prepare("INSERT INTO writes_day (utc_day, count) VALUES (?1, ?2)").bind("d1", 1),
      d1.prepare("UPDATE writes_day SET count = count + 10 WHERE utc_day = ?1").bind("d1"),
      d1.prepare("SELECT count FROM writes_day WHERE utc_day = ?1").bind("d1"),
    ]);
    expect(results.map((result) => result.meta.changes)).toEqual([1, 1, 0]);
    expect(results[2]?.results).toEqual([{ count: 11 }]);
  });

  it("is atomic: a failing statement rolls back the statements before it", async () => {
    const d1 = await fresh();
    await expect(
      d1.batch([
        d1.prepare("INSERT INTO writes_day (utc_day, count) VALUES ('d1', 1)"),
        d1.prepare("INSERT INTO writes_day (utc_day, count) VALUES ('d1', 2)"),
      ]),
    ).rejects.toThrow(/^D1_ERROR: UNIQUE constraint failed: writes_day.utc_day/);
    expect(await d1.prepare("SELECT count(*) AS n FROM writes_day").first("n")).toBe(0);
    // The database is usable after the rollback.
    await d1.batch([d1.prepare("INSERT INTO writes_day (utc_day, count) VALUES ('d1', 3)")]);
    expect(await d1.prepare("SELECT count FROM writes_day").first("count")).toBe(3);
  });

  it("enforces NOT NULL like D1", async () => {
    const d1 = await fresh();
    await expect(d1.prepare("INSERT INTO fossils (entry_id, sample_json, fetched_at) VALUES ('a', NULL, 1)").run()).rejects.toThrow(
      /^D1_ERROR: NOT NULL constraint failed: fossils.sample_json/,
    );
  });
});

describe("exec", () => {
  it("runs one statement per line and counts them", async () => {
    const d1 = await fresh();
    const result = await d1.exec("INSERT INTO writes_day (utc_day, count) VALUES ('a', 1)\nINSERT INTO writes_day (utc_day, count) VALUES ('b', 2)");
    expect(result.count).toBe(2);
    expect(await d1.prepare("SELECT sum(count) AS s FROM writes_day").first("s")).toBe(3);
    await expect(d1.exec("SELECT * FROM nope")).rejects.toThrow(/^D1_EXEC_ERROR: Error in line 1: SELECT \* FROM nope: no such table: nope/);
  });
});
