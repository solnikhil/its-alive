// Task 6.8: the Phase 0 cost guard.

import { describe, expect, it } from "vitest";

import { GENERATION_MAX_TOKENS } from "@its-alive/shared";

import { CostLedger, MESSAGE_OVERHEAD_TOKENS, PRICE_MARGIN, PHASE0_MODEL_IDS, inputTokenBound, isRefusal, priceFor, worstCaseCallUsd } from "./cost.ts";

describe("prices", () => {
  it("knows exactly the four Phase 0 candidates and refuses anything else", () => {
    expect([...PHASE0_MODEL_IDS].sort()).toEqual(["anthropic/claude-haiku-5.5", "deepseek/deepseek-v4.1-flash-1017", "openai/gpt-6-luna", "openai/gpt-oss-120b"]);
    expect(priceFor("deepseek/deepseek-v4.1-flash-1017")).toEqual({ inputPerMillion: 0.15, outputPerMillion: 0.6 });
    expect(priceFor("openai/gpt-4o")).toBeUndefined();
    expect(priceFor("toString")).toBeUndefined();
    expect(priceFor("__proto__")).toBeUndefined();
  });

  it("prices OpenRouter :free ids at zero and nothing that only looks like one", () => {
    expect(priceFor("google/gemma-4-31b-it:free")).toEqual({ inputPerMillion: 0, outputPerMillion: 0 });
    expect(priceFor("nvidia/nemotron-3-ultra-550b-a55b:free")).toEqual({ inputPerMillion: 0, outputPerMillion: 0 });
    for (const id of [":free", "gemma:free", "google/gemma:free ", "google/gemma:FREE", "google/gemma:free:free", "a/b/c:free", "google/gemma-free"]) {
      expect(priceFor(id), id).toBeUndefined();
    }
  });
});

describe("worst case of one call", () => {
  it("bounds input at one token per UTF-8 byte plus a per-message overhead, and output at max_tokens", () => {
    const messages = [
      { role: "system" as const, content: "abc" },
      { role: "user" as const, content: "é🦖" }, // 2 + 4 bytes
    ];
    expect(inputTokenBound(messages)).toBe(3 + 6 + 2 * MESSAGE_OVERHEAD_TOKENS);
    const price = { inputPerMillion: 0.1, outputPerMillion: 0.5 };
    const expected = (((3 + 6 + 2 * MESSAGE_OVERHEAD_TOKENS) * 0.1 + GENERATION_MAX_TOKENS * 0.5) / 1e6) * PRICE_MARGIN;
    expect(worstCaseCallUsd(price, messages)).toBeCloseTo(expected, 15);
  });
});

describe("CostLedger", () => {
  it("grants calls while charged + reserved + worst case fits the cap, then refuses every later call", () => {
    const ledger = new CostLedger(0.01);
    const a = ledger.reserve(0.004);
    const b = ledger.reserve(0.004);
    if (isRefusal(a) || isRefusal(b)) throw new Error("expected two reservations");
    expect(ledger.reservedUsd).toBeCloseTo(0.008, 12);
    // A third concurrent call could pass the cap with the two in flight.
    const c = ledger.reserve(0.004);
    expect(isRefusal(c)).toBe(true);
    expect(c).toEqual({ spentUsd: 0, reservedUsd: 0.008, worstCaseUsd: 0.004, capUsd: 0.01 });
    // Once refused, the run stays stopped, even for a call that would fit.
    expect(isRefusal(ledger.reserve(0))).toBe(true);
    expect(a.settle(0.001)).toEqual({ chargedUsd: 0.001, reported: true });
    expect(b.settle(null)).toEqual({ chargedUsd: 0.004, reported: false });
    expect(ledger.spentUsd).toBeCloseTo(0.005, 12);
    expect(ledger.reservedUsd).toBe(0);
    expect(ledger.refusal).toEqual(c);
  });

  it("charges the worst case when the reported cost is missing or not a cost", () => {
    const ledger = new CostLedger(1);
    for (const reported of [null, Number.NaN, -1]) {
      const r = ledger.reserve(0.002);
      if (isRefusal(r)) throw new Error("refused");
      expect(r.settle(reported)).toEqual({ chargedUsd: 0.002, reported: false });
    }
    expect(ledger.spentUsd).toBeCloseTo(0.006, 12);
  });

  it("refuses a settlement twice and a non-positive cap", () => {
    const ledger = new CostLedger(1);
    const r = ledger.reserve(0.1);
    if (isRefusal(r)) throw new Error("refused");
    r.settle(0.1);
    expect(() => r.settle(0.1)).toThrow(/twice/);
    expect(() => new CostLedger(0)).toThrow(RangeError);
    expect(() => new CostLedger(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
