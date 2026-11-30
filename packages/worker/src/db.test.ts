// Pure parts of db.ts in Node: the Budget, the budgeted fetch, the statement
// guards and the write-guard decision. Their behaviour against a real D1
// lives in db.runtime.test.ts (worker-runtime project).

import { describe, expect, it } from "vitest";
import {
  Budget,
  BudgetExceeded,
  MAX_BOUND_PARAMS,
  MAX_D1_QUERIES,
  MAX_ROW_BYTES,
  MAX_SUBREQUESTS,
  RowTooLarge,
  TooManyParams,
  WRITES_DAY_LIMIT,
  WRITES_DAY_STOP,
  budgetedFetch,
  sql,
  utcDay,
  valueBytes,
  writeGuardAllows,
  type FetchFn,
} from "./db.ts";

describe("platform limits", () => {
  it("match the free plan (tech.md 'Platform limits', R27)", () => {
    expect(MAX_D1_QUERIES).toBe(50);
    expect(MAX_SUBREQUESTS).toBe(50);
    expect(MAX_BOUND_PARAMS).toBe(100);
    expect(MAX_ROW_BYTES).toBe(2_000_000);
    expect(WRITES_DAY_STOP).toBe(95_000);
    expect(WRITES_DAY_LIMIT).toBe(100_000);
  });
});

describe("Budget", () => {
  it("allows 50 D1 queries and throws BudgetExceeded on the 51st", () => {
    const budget = new Budget();
    for (let i = 0; i < 50; i += 1) budget.chargeQuery();
    expect(budget.queries).toBe(50);
    let thrown: unknown;
    try {
      budget.chargeQuery();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BudgetExceeded);
    expect(thrown).toMatchObject({ name: "BudgetExceeded", resource: "d1-query", limit: 50 });
    expect(budget.queries).toBe(50);
  });

  it("allows 50 subrequests and throws BudgetExceeded on the 51st", () => {
    const budget = new Budget();
    for (let i = 0; i < 50; i += 1) budget.chargeSubrequest();
    expect(() => {
      budget.chargeSubrequest();
    }).toThrow(expect.objectContaining({ resource: "subrequest", limit: 50 }) as Error);
    expect(budget.subrequests).toBe(50);
  });

  it("counts queries and subrequests separately", () => {
    const budget = new Budget({ maxQueries: 1, maxSubrequests: 1 });
    budget.chargeQuery();
    budget.chargeSubrequest();
    expect(() => {
      budget.chargeQuery();
    }).toThrow(BudgetExceeded);
    expect(() => {
      budget.chargeSubrequest();
    }).toThrow(BudgetExceeded);
    expect([budget.queries, budget.subrequests]).toEqual([1, 1]);
  });
});

describe("budgetedFetch", () => {
  it("charges a subrequest before each call and refuses the 51st without calling fetch", async () => {
    const budget = new Budget();
    const seen: string[] = [];
    const fetchFn: FetchFn = (input) => {
      seen.push(typeof input === "string" ? input : input.url);
      return Promise.resolve(new Response("ok"));
    };
    const counted = budgetedFetch(budget, fetchFn);
    for (let i = 0; i < 50; i += 1) await counted(`https://example.test/${i}`);
    expect(budget.subrequests).toBe(50);
    expect(() => counted("https://example.test/50")).toThrow(BudgetExceeded);
    expect(seen).toHaveLength(50);
    expect(seen).not.toContain("https://example.test/50");
  });
});

describe("sql() statement guards", () => {
  it("accepts 100 bound values and refuses 101 with TooManyParams", () => {
    const hundred = Array.from({ length: 100 }, (_, i) => i);
    expect(sql("INSERT INTO t VALUES (?)", ...hundred).params).toHaveLength(100);
    expect(() => sql("INSERT INTO t VALUES (?)", ...hundred, 100)).toThrow(TooManyParams);
  });

  it("accepts a row of exactly 2,000,000 bytes and refuses 2,000,001 with RowTooLarge", () => {
    expect(() => sql("INSERT INTO t VALUES (?)", "x".repeat(MAX_ROW_BYTES))).not.toThrow();
    expect(() => sql("INSERT INTO t VALUES (?)", "x".repeat(MAX_ROW_BYTES + 1))).toThrow(RowTooLarge);
  });

  it("sums every bound value of the statement", () => {
    const half = "x".repeat(MAX_ROW_BYTES / 2);
    expect(() => sql("INSERT INTO t VALUES (?, ?)", half, half)).not.toThrow();
    expect(() => sql("INSERT INTO t VALUES (?, ?, ?)", half, half, null)).not.toThrow();
    expect(() => sql("INSERT INTO t VALUES (?, ?, ?)", half, half, 1)).toThrow(RowTooLarge);
    expect(() => sql("INSERT INTO t VALUES (?, ?)", half, new Uint8Array(MAX_ROW_BYTES / 2 + 1))).toThrow(RowTooLarge);
  });

  it("counts UTF-8 bytes, not characters", () => {
    // "é" is 2 bytes, "€" 3 bytes, "🦇" 4 bytes (a surrogate pair).
    expect(valueBytes("é€🦇")).toBe(9);
    expect(valueBytes("\uD800")).toBe(3); // lone surrogate: replaced by a 3-byte U+FFFD
    const threeByte = "€".repeat(666_666); // 1,999,998 bytes
    expect(() => sql("INSERT INTO t VALUES (?)", threeByte)).not.toThrow();
    expect(() => sql("INSERT INTO t VALUES (?)", threeByte + "€")).toThrow(RowTooLarge);
  });

  it("counts long strings (measured natively) exactly like short ones (measured in a loop)", () => {
    const unit = "aé€🦇\uD800x\uDC00"; // 1 + 2 + 3 + 4 + 3 + 1 + 3 bytes in 8 UTF-16 units
    expect(valueBytes(unit)).toBe(17);
    for (const repeats of [1, 500, 512, 513, 5_000, 200_000]) {
      const text = unit.repeat(repeats);
      expect(valueBytes(text), String(repeats)).toBe(valueBytes(unit) * repeats);
    }
  });

  it("sizes BLOBs by byteLength and numbers as 8 bytes", () => {
    expect(valueBytes(new Uint8Array(1_500_000))).toBe(1_500_000);
    expect(valueBytes(new ArrayBuffer(12))).toBe(12);
    expect(valueBytes(42)).toBe(8);
    expect(valueBytes(null)).toBe(0);
  });
});

describe("utcDay", () => {
  it("is the UTC calendar day, so counters reset at 00:00 UTC (OD-8)", () => {
    expect(utcDay(Date.UTC(2026, 11, 2, 23, 59, 59, 999))).toBe("2026-12-02");
    expect(utcDay(Date.UTC(2026, 11, 3, 0, 0, 0, 0))).toBe("2026-12-03");
  });
});

describe("writeGuardAllows (R27.5)", () => {
  it("allows new Runs below 95,000 rows written today and stops at 95,000", () => {
    expect(writeGuardAllows(0)).toBe(true);
    expect(writeGuardAllows(94_999)).toBe(true);
    expect(writeGuardAllows(95_000)).toBe(false);
    expect(writeGuardAllows(100_000)).toBe(false);
  });
});
