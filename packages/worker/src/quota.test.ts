// The Quota_Guard (task 17.2). The claim runs against node:sqlite here and
// inside workerd in quota.runtime.test.ts; the pure parts are tested here.

import { API_ERRORS } from "@its-alive/shared";
import { describe, expect, it } from "vitest";
import { defineQuotaCases } from "../test/cases/quota-cases.ts";
import { nodeHarness } from "../test/node-harness.ts";
import { apiErrorResponse } from "./http.ts";
import { CLAIM_MARKER_PREFIX, claimStatements, isClaimMarker, newClaimMarker, QUOTA_LIMITS, quotaExceeded, quotaResetAt } from "./quota.ts";

describe("Quota_Guard claims (Node, node:sqlite D1)", () => {
  defineQuotaCases(nodeHarness);
});

describe("quota limits and reset time", () => {
  it("allows 150 calls a day in total and 10 per Visitor_Key (R28.2, R28.3)", () => {
    expect(QUOTA_LIMITS).toEqual({ global: 150, visitor: 10 });
  });

  it("resets at the next 00:00 UTC", () => {
    expect(new Date(quotaResetAt(Date.parse("2026-12-01T12:34:56.789Z"))).toISOString()).toBe("2026-12-02T00:00:00.000Z");
    expect(new Date(quotaResetAt(Date.parse("2026-12-01T00:00:00.000Z"))).toISOString()).toBe("2026-12-02T00:00:00.000Z");
    expect(new Date(quotaResetAt(Date.parse("2026-12-31T23:59:59.999Z"))).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("answers a refusal with 429, the reason, the reset instant and Retry-After (R28.4, R28.5)", async () => {
    const now = Date.parse("2026-12-01T23:00:00.000Z");
    const response = apiErrorResponse(quotaExceeded("visitor-limit", now));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("3600");
    expect(await response.json()).toEqual({
      error: { code: "quota-exceeded", message: API_ERRORS["quota-exceeded"].message, reason: "visitor-limit", resetsAt: "2026-12-02T00:00:00.000Z" },
    });
  });

  it("never sends Retry-After 0, even in the last millisecond of the day", () => {
    const response = apiErrorResponse(quotaExceeded("daily-limit", Date.parse("2026-12-01T23:59:59.999Z")));
    expect(response.headers.get("Retry-After")).toBe("1");
  });
});

describe("claim markers", () => {
  it("are SSE comment lines with 128 random bits, unique per request", () => {
    const markers = new Set(Array.from({ length: 50 }, () => newClaimMarker()));
    expect(markers.size).toBe(50);
    for (const marker of markers) {
      expect(marker).toMatch(/^: its-alive-claim [0-9a-f]{32}\n$/);
      expect(isClaimMarker(marker)).toBe(true);
    }
  });

  it("are told apart from a stored stream", () => {
    expect(isClaimMarker(": OPENROUTER PROCESSING\n\ndata: [DONE]\n\n")).toBe(false);
    expect(isClaimMarker('data: {"choices":[]}\n\n')).toBe(false);
    expect(isClaimMarker("")).toBe(false);
    expect(CLAIM_MARKER_PREFIX.startsWith(":")).toBe(true);
  });

  it("refuse a Visitor_Key equal to the global scope", () => {
    expect(() => claimStatements({ runId: "r", attempt: 0, visitorKey: "global", now: 0, marker: newClaimMarker() })).toThrow(RangeError);
  });
});
