import { describe, expect, it } from "vitest";
import {
  MissingOpenRouterKeyError,
  OPENROUTER_KEY_ENV,
  requireOpenRouterKey,
} from "./openrouter-key.ts";

// Built at runtime so no key-shaped literal sits in the source tree.
const fakeKey = ["sk", "or", "v1", "0".repeat(64)].join("-");

describe("requireOpenRouterKey", () => {
  it("returns the key from the environment, trimmed", () => {
    expect(requireOpenRouterKey({ [OPENROUTER_KEY_ENV]: ` ${fakeKey}\n` })).toBe(fakeKey);
  });

  it.each([{}, { [OPENROUTER_KEY_ENV]: "" }, { [OPENROUTER_KEY_ENV]: "   " }])(
    "throws a named error when the key is missing or blank (%o)",
    (env) => {
      expect(() => requireOpenRouterKey(env)).toThrow(MissingOpenRouterKeyError);
    },
  );

  it("never echoes environment values in its error", () => {
    try {
      requireOpenRouterKey({ OTHER: fakeKey });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(fakeKey);
      expect(String(error)).toContain(OPENROUTER_KEY_ENV);
    }
  });
});
