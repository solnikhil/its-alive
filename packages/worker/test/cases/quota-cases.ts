// The Quota_Guard's claim against a real migrated D1 (task 17.2; R28.1-R28.4,
// OD-8). Run in Node over node:sqlite by src/quota.test.ts and inside
// workerd by src/quota.runtime.test.ts. The refusals the Generator turns
// into a 429 before any model call are in generate-cases.ts.

import { beforeEach, describe, expect, it } from "vitest";
import { Budget, Db } from "../../src/db.ts";
import type { WorkerEnv } from "../../src/env.ts";
import { claimModelCall, GLOBAL_QUOTA_SCOPE, newClaimMarker, QUOTA_LIMITS, quotaUsage, type ModelCallClaim } from "../../src/quota.ts";
import type { WorkerHarness } from "./lab.ts";

const NOON = Date.parse("2026-12-01T12:00:00.000Z");
const VISITOR = "a".repeat(64);
const OTHER_VISITOR = "b".repeat(64);

export function defineQuotaCases(harness: WorkerHarness): void {
  let env: WorkerEnv;
  let runCounter = 0;

  beforeEach(async () => {
    env = await harness.env();
  });

  const db = (now = NOON): Db => new Db(env.DB, new Budget(), () => now);
  const claim = (overrides: Partial<ModelCallClaim> = {}): ModelCallClaim => {
    runCounter += 1;
    return { runId: `run-${String(runCounter)}`, attempt: 0, visitorKey: VISITOR, now: NOON, marker: newClaimMarker(), ...overrides };
  };
  const seed = async (day: string, scope: string, count: number): Promise<void> => {
    await env.DB.prepare("INSERT INTO quota_day (utc_day, scope, count) VALUES (?1, ?2, ?3)").bind(day, scope, count).run();
  };
  const counters = async (): Promise<Record<string, number>> => {
    const { results } = await env.DB.prepare("SELECT utc_day, scope, count FROM quota_day ORDER BY utc_day, scope").all<{ utc_day: string; scope: string; count: number }>();
    return Object.fromEntries(results.map((row) => [`${row.utc_day} ${row.scope === GLOBAL_QUOTA_SCOPE ? "global" : row.scope.slice(0, 1)}`, row.count]));
  };
  const attemptRows = async (): Promise<number> => (await env.DB.prepare("SELECT count(*) AS n FROM generation_text").first<{ n: number }>())?.n ?? 0;

  describe("counting", () => {
    it("counts a first generation once in the global and the visitor counter, and stores the claim marker as the Attempt's row", async () => {
      const call = claim();
      await expect(claimModelCall(db(), call)).resolves.toEqual({ ok: true });
      expect(await counters()).toEqual({ "2026-12-01 global": 1, "2026-12-01 a": 1 });
      const row = await env.DB.prepare("SELECT raw_sse FROM generation_text WHERE run_id = ?1 AND attempt = 0").bind(call.runId).first<{ raw_sse: string }>();
      expect(row?.raw_sse).toBe(call.marker);
    });

    it("counts repairs exactly like first generations (R28.1)", async () => {
      const first = claim();
      for (const attempt of [0, 1, 2]) {
        await expect(claimModelCall(db(), { ...first, attempt, marker: newClaimMarker() })).resolves.toEqual({ ok: true });
      }
      expect(await counters()).toEqual({ "2026-12-01 global": 3, "2026-12-01 a": 3 });
      await expect(quotaUsage(db(), VISITOR, NOON)).resolves.toEqual({ global: 3, visitor: 3 });
    });

    it("refuses a second claim of the same Attempt and counts nothing for it (one call per Attempt, R13.2)", async () => {
      const call = claim();
      await claimModelCall(db(), call);
      await expect(claimModelCall(db(), { ...call, marker: newClaimMarker() })).resolves.toEqual({ ok: false, refusal: "attempt-already-made" });
      await expect(claimModelCall(db(), { ...call, visitorKey: OTHER_VISITOR, marker: newClaimMarker() })).resolves.toEqual({ ok: false, refusal: "attempt-already-made" });
      expect(await counters()).toEqual({ "2026-12-01 global": 1, "2026-12-01 a": 1 });
    });
  });

  describe("limits", () => {
    it(`allows the ${String(QUOTA_LIMITS.global)}th call of the day and refuses the next one, writing nothing (R28.2, R28.4)`, async () => {
      await seed("2026-12-01", GLOBAL_QUOTA_SCOPE, QUOTA_LIMITS.global - 1);
      await expect(claimModelCall(db(), claim())).resolves.toEqual({ ok: true });
      expect(await attemptRows()).toBe(1);
      await expect(claimModelCall(db(), claim({ visitorKey: OTHER_VISITOR }))).resolves.toEqual({ ok: false, refusal: "daily-limit" });
      expect(await attemptRows()).toBe(1);
      expect(await counters()).toEqual({ "2026-12-01 global": 150, "2026-12-01 a": 1 });
    });

    it(`allows a visitor's ${String(QUOTA_LIMITS.visitor)}th call and refuses the 11th, while other visitors go on (R28.3, R28.4)`, async () => {
      for (let i = 0; i < QUOTA_LIMITS.visitor; i += 1) await expect(claimModelCall(db(), claim())).resolves.toEqual({ ok: true });
      await expect(claimModelCall(db(), claim())).resolves.toEqual({ ok: false, refusal: "visitor-limit" });
      await expect(claimModelCall(db(), claim({ visitorKey: OTHER_VISITOR }))).resolves.toEqual({ ok: true });
      expect(await counters()).toEqual({ "2026-12-01 global": 11, "2026-12-01 a": 10, "2026-12-01 b": 1 });
      expect(await attemptRows()).toBe(11);
    });

    it("names the daily limit first when both limits are used up", async () => {
      await seed("2026-12-01", GLOBAL_QUOTA_SCOPE, QUOTA_LIMITS.global);
      await seed("2026-12-01", VISITOR, QUOTA_LIMITS.visitor);
      await expect(claimModelCall(db(), claim())).resolves.toEqual({ ok: false, refusal: "daily-limit" });
    });

    it("takes the last global slot and the last visitor slot together or not at all", async () => {
      await seed("2026-12-01", GLOBAL_QUOTA_SCOPE, QUOTA_LIMITS.global - 1);
      await seed("2026-12-01", VISITOR, QUOTA_LIMITS.visitor - 1);
      await expect(claimModelCall(db(), claim())).resolves.toEqual({ ok: true });
      expect(await counters()).toEqual({ "2026-12-01 global": 150, "2026-12-01 a": 10 });
    });

    it("lets exactly one of several simultaneous claims take the last slot", async () => {
      await seed("2026-12-01", GLOBAL_QUOTA_SCOPE, QUOTA_LIMITS.global - 1);
      const visitors = ["c", "d", "e", "f", "0"].map((digit) => digit.repeat(64));
      const outcomes = await Promise.all(visitors.map((visitorKey) => claimModelCall(db(), claim({ visitorKey }))));
      expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
      expect(outcomes.flatMap((outcome) => (outcome.ok ? [] : [outcome.refusal]))).toEqual(["daily-limit", "daily-limit", "daily-limit", "daily-limit"]);
      expect((await counters())["2026-12-01 global"]).toBe(QUOTA_LIMITS.global);
      expect(await attemptRows()).toBe(1);
    });
  });

  describe("the UTC day (OD-8)", () => {
    it("keys counters by the UTC date, so a used-up quota opens again at 00:00 UTC", async () => {
      const lastMs = Date.parse("2026-12-01T23:59:59.999Z");
      const midnight = Date.parse("2026-12-02T00:00:00.000Z");
      await seed("2026-12-01", GLOBAL_QUOTA_SCOPE, QUOTA_LIMITS.global);
      await seed("2026-12-01", VISITOR, QUOTA_LIMITS.visitor);
      await expect(claimModelCall(db(lastMs), claim({ now: lastMs }))).resolves.toEqual({ ok: false, refusal: "daily-limit" });
      await expect(claimModelCall(db(midnight), claim({ now: midnight }))).resolves.toEqual({ ok: true });
      expect(await counters()).toEqual({ "2026-12-01 global": 150, "2026-12-01 a": 10, "2026-12-02 global": 1, "2026-12-02 a": 1 });
    });

    it("uses the UTC date, not a local one: 23:30 UTC on 1 December is still 1 December", async () => {
      const late = Date.parse("2026-12-01T23:30:00.000Z");
      await claimModelCall(db(late), claim({ now: late }));
      expect(await counters()).toEqual({ "2026-12-01 global": 1, "2026-12-01 a": 1 });
    });
  });

  describe("cost", () => {
    it("spends two D1 queries on a claim (the batch and the write counter) and three on a refusal", async () => {
      const allowed = db();
      await claimModelCall(allowed, claim());
      expect(allowed.budget.queries).toBe(2);
      const refused = db();
      for (let i = 1; i < QUOTA_LIMITS.visitor; i += 1) await claimModelCall(db(), claim());
      await claimModelCall(refused, claim());
      expect(refused.budget.queries).toBe(3);
    });
  });
}
