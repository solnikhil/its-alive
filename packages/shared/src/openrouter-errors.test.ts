import { describe, expect, it } from "vitest";
import { isErrorType } from "./creature-contract.ts";
import {
  classifyProviderError,
  cleanProviderText,
  errorTypeForFailure,
  MAX_FAILURE_MESSAGE_CHARS,
  OPENROUTER_FAILURE_KINDS,
  REDACTED,
} from "./openrouter-errors.ts";

// Built at runtime so this file never holds a key-shaped literal.
const keyShaped = `${["sk", "or", "v1", ""].join("-")}${"0123456789abcdef".repeat(4)}`;

const facts = (status: number | null, providerErrorType: string | null = null, limitSource: string | null = null) => ({
  status,
  providerErrorType,
  limitSource,
});

describe("classifyProviderError", () => {
  it("maps the documented HTTP statuses", () => {
    expect(classifyProviderError(facts(400))).toBe("bad-request");
    expect(classifyProviderError(facts(401))).toBe("auth");
    expect(classifyProviderError(facts(402))).toBe("credit-limit");
    expect(classifyProviderError(facts(403))).toBe("content-blocked");
    expect(classifyProviderError(facts(408))).toBe("provider-timeout");
    expect(classifyProviderError(facts(429))).toBe("rate-limited");
    expect(classifyProviderError(facts(502))).toBe("provider-unavailable");
    expect(classifyProviderError(facts(503))).toBe("provider-unavailable");
    expect(classifyProviderError(facts(500))).toBe("provider-error");
    expect(classifyProviderError(facts(null))).toBe("provider-error");
  });

  it("treats a spent key or workspace budget (a 403) as the credit limit", () => {
    expect(classifyProviderError(facts(403, null, "openrouter_key_limit"))).toBe("credit-limit");
    expect(classifyProviderError(facts(403, "permission_denied", "openrouter_workspace_budget"))).toBe("credit-limit");
  });

  it("prefers the typed error_type over the status", () => {
    expect(classifyProviderError(facts(200, "provider_overloaded"))).toBe("provider-unavailable");
    expect(classifyProviderError(facts(400, "token_limit_exceeded"))).toBe("credit-limit");
    expect(classifyProviderError(facts(400, "toString"))).toBe("bad-request");
  });
});

describe("errorTypeForFailure", () => {
  it("maps every kind into the fixed ERROR_TYPES list", () => {
    for (const kind of OPENROUTER_FAILURE_KINDS) expect(isErrorType(errorTypeForFailure(kind)), kind).toBe(true);
    expect(errorTypeForFailure("idle-timeout")).toBe("generation-timeout");
    expect(errorTypeForFailure("total-timeout")).toBe("generation-timeout");
    expect(errorTypeForFailure("credit-limit")).toBe("provider-credit-limit");
    expect(errorTypeForFailure("aborted")).toBe("lost-connection");
    expect(errorTypeForFailure("provider-format")).toBe("provider-error");
  });
});

describe("cleanProviderText", () => {
  it("removes the given secret, key-shaped text and Bearer credentials", () => {
    const secret = "my-test-secret-value";
    const cleaned = cleanProviderText(`bad key ${secret} or ${keyShaped}; header Bearer abc.def`, [secret]);
    expect(cleaned).not.toContain(secret);
    expect(cleaned).not.toContain(keyShaped);
    expect(cleaned).not.toContain("abc.def");
    expect(cleaned).toContain(REDACTED);
  });

  it("collapses control and bidi characters and caps the length", () => {
    expect(cleanProviderText("a\u0000\n\u202eb")).toBe("a b");
    expect(cleanProviderText("x".repeat(1000))).toHaveLength(MAX_FAILURE_MESSAGE_CHARS);
  });
});
