// db.ts against the real local D1 inside workerd (worker-runtime project,
// task 10.5): the migrated schema, the per-request query budget, batch
// counting, the writes_day counter and the 95,000 write guard (R27.2,
// R27.3, R27.5).

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { APP_TABLES, clearTables, setWritesToday, tableNames, writesOn } from "../test/d1.ts";
import { Budget, BudgetExceeded, Db, RowTooLarge, StatementKindError, TooManyParams, WriteGuardTripped, sql, utcDay, type ImageRow } from "./db.ts";

beforeEach(async () => {
  await clearTables(env.DB);
});

function insertRun(id: string): ReturnType<typeof sql> {
  return sql(
    "INSERT INTO runs (run_id, a_id, b_id, created_at, state, visitor_key) VALUES (?1, ?2, ?3, ?4, 'open', ?5)",
    id,
    "usgs-earthquakes",
    "poetrydb",
    Date.now(),
    "f".repeat(64),
  );
}

async function runCount(): Promise<number> {
  const row = await env.DB.prepare("SELECT count(*) AS n FROM runs").first<{ n: number }>();
  return row?.n ?? 0;
}

describe("migrations/0001_init.sql", () => {
  it("creates every table of the design's D1 schema plus host_last_request", async () => {
    expect(await tableNames(env.DB)).toEqual([...APP_TABLES].sort());
  });

  it("creates the three created_at indexes", async () => {
    const { results } = await env.DB.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name").all<{
      name: string;
      tbl_name: string;
    }>();
    expect(results).toEqual([
      { name: "idx_bundles_created", tbl_name: "bundles" },
      { name: "idx_runs_created", tbl_name: "runs" },
      { name: "idx_tombstones_created", tbl_name: "tombstones" },
    ]);
  });
});

describe("Db query budget (R27.3)", () => {
  it("charges one query per first() and all()", async () => {
    const db = new Db(env.DB, new Budget());
    expect(await db.first<{ one: number }>(sql("SELECT 1 AS one"))).toEqual({ one: 1 });
    expect(await db.all<{ n: number }>(sql("WITH t(n) AS (VALUES (1), (2)) SELECT n FROM t"))).toEqual([{ n: 1 }, { n: 2 }]);
    expect(db.budget.queries).toBe(2);
  });

  it("runs 50 queries and refuses the 51st with BudgetExceeded", async () => {
    const db = new Db(env.DB, new Budget());
    for (let i = 0; i < 50; i += 1) await db.first(sql("SELECT ?1 AS i", i));
    await expect(db.first(sql("SELECT 51 AS i"))).rejects.toBeInstanceOf(BudgetExceeded);
    expect(db.budget.queries).toBe(50);
  });

  it("refuses a write that would need the 51st query before sending anything to D1", async () => {
    const db = new Db(env.DB, new Budget());
    for (let i = 0; i < 49; i += 1) await db.first(sql("SELECT 1 AS one"));
    await expect(db.write(insertRun("late"))).rejects.toMatchObject({ name: "BudgetExceeded", resource: "d1-query", limit: 50 });
    expect(await runCount()).toBe(0);
    expect(await writesOn(env.DB, utcDay(Date.now()))).toBeNull();
  });

  it("counts a batch of 100 statements as one query, plus one for the write counter", async () => {
    const db = new Db(env.DB, new Budget());
    const statements = Array.from({ length: 100 }, (_, i) => insertRun(`run-${i}`));
    const results = await db.write(...statements);
    expect(results).toHaveLength(100);
    expect(db.budget.queries).toBe(2);
    expect(await runCount()).toBe(100);
  });
});

describe("statement guards against the real D1 (R27.2)", () => {
  it("stores and reads back a 1.5 MB image row", async () => {
    const db = new Db(env.DB, new Budget());
    const bytes = new Uint8Array(1_500_000).map((_, i) => i % 251);
    await db.write(sql("INSERT INTO images (run_id, url, bytes) VALUES (?1, ?2, ?3)", "r1", "https://x.test/a.jpg", bytes));
    const row = await db.first<ImageRow>(sql("SELECT run_id, url, bytes FROM images WHERE run_id = ?1", "r1"));
    expect(row).not.toBeNull();
    expect(new Uint8Array(row?.bytes ?? new ArrayBuffer(0))).toEqual(bytes);
  });

  it("refuses a row over 2,000,000 bytes and 101 bound values before D1 sees them", async () => {
    expect(() => sql("INSERT INTO generation_text (run_id, attempt, raw_sse) VALUES (?1, ?2, ?3)", "r1", 0, "x".repeat(2_000_000))).toThrow(RowTooLarge);
    expect(() => sql("SELECT 1", ...Array.from({ length: 101 }, () => 1))).toThrow(TooManyParams);
    const count = await env.DB.prepare("SELECT count(*) AS n FROM generation_text").first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("sends reads only through first()/all() and writes only through write()", async () => {
    const db = new Db(env.DB, new Budget());
    await expect(db.first(insertRun("sneaky"))).rejects.toBeInstanceOf(StatementKindError);
    await expect(db.all(sql("DELETE FROM runs"))).rejects.toBeInstanceOf(StatementKindError);
    await expect(db.write(sql("SELECT 1"))).rejects.toBeInstanceOf(StatementKindError);
    expect(db.budget.queries).toBe(0);
    expect(await runCount()).toBe(0);
  });
});

describe("writes_day counter and the 95,000 write guard (R27.5)", () => {
  it("adds the rows D1 reports as written, plus the counter's own row, to today's count", async () => {
    const db = new Db(env.DB, new Budget());
    const results = await db.write(insertRun("a"), insertRun("b"), insertRun("c"));
    const written = results.reduce((sum, result) => sum + result.meta.rows_written, 0);
    expect(written).toBeGreaterThanOrEqual(3);
    expect(await writesOn(env.DB, utcDay(Date.now()))).toBe(written + 1);

    await db.write(sql("DELETE FROM runs WHERE run_id = ?1", "a"));
    expect(await writesOn(env.DB, utcDay(Date.now()))).toBeGreaterThan(written + 1);
    expect(db.rowsWritten).toBeGreaterThan(written);
  });

  it("keys the count by UTC day", async () => {
    const midnight = Date.UTC(2026, 11, 3, 0, 0, 0, 0);
    await new Db(env.DB, new Budget(), () => midnight - 1).write(insertRun("before"));
    await new Db(env.DB, new Budget(), () => midnight).write(insertRun("after"));
    expect(await writesOn(env.DB, "2026-12-02")).toBeGreaterThan(0);
    expect(await writesOn(env.DB, "2026-12-03")).toBeGreaterThan(0);
  });

  it("allows new Runs at 94,999 rows written today and stops them at 95,000", async () => {
    await setWritesToday(env.DB, 94_999);
    const db = new Db(env.DB, new Budget());
    await expect(db.assertRunCreationAllowed()).resolves.toBeUndefined();
    await setWritesToday(env.DB, 95_000);
    await expect(db.assertRunCreationAllowed()).rejects.toBeInstanceOf(WriteGuardTripped);
    await expect(db.assertRunCreationAllowed()).rejects.toMatchObject({ count: 95_000 });
  });

  it("counts only today: yesterday's writes do not trip the guard", async () => {
    const yesterday = utcDay(Date.now() - 86_400_000);
    await env.DB.prepare("INSERT INTO writes_day (utc_day, count) VALUES (?1, 99999)").bind(yesterday).run();
    const db = new Db(env.DB, new Budget());
    expect(await db.writesToday()).toBe(0);
    await expect(db.assertRunCreationAllowed()).resolves.toBeUndefined();
  });

  it("trips once real writes take the count from 94,999 to 95,000", async () => {
    await setWritesToday(env.DB, 94_998);
    const db = new Db(env.DB, new Budget());
    await expect(db.assertRunCreationAllowed()).resolves.toBeUndefined();
    await db.write(insertRun("last"));
    expect(await db.writesToday()).toBeGreaterThanOrEqual(95_000);
    await expect(db.assertRunCreationAllowed()).rejects.toBeInstanceOf(WriteGuardTripped);
  });
});
