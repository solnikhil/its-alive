import { describe, expect, it } from "vitest";

import { ERROR_TYPES } from "./creature-contract.ts";
import { HARNESS_FAULT_KINDS, HARNESS_STUBBED_GLOBALS, isJsonValue, isTerminalMessage, parseHarnessMessage } from "./harness-protocol.ts";
import { FORBIDDEN_GLOBALS } from "./parse-check.ts";

describe("HARNESS_STUBBED_GLOBALS", () => {
  it("covers every global the Parse_Check forbids, so the runtime and static rules agree", () => {
    const stubbed = new Set<string>(Object.values(HARNESS_STUBBED_GLOBALS).flat());
    const forbidden = Object.values(FORBIDDEN_GLOBALS).flat();
    expect(forbidden.filter((name) => !stubbed.has(name))).toEqual([]);
  });

  it("lists each name once and never pins a determinism global", () => {
    const names = Object.values(HARNESS_STUBBED_GLOBALS).flat();
    expect(new Set(names).size).toBe(names.length);
    for (const pinned of ["Date", "Math", "Intl", "performance", "crypto", "Promise", "JSON"]) expect(names).not.toContain(pinned);
  });

  it("uses only fault kinds from ERROR_TYPES", () => {
    for (const kind of HARNESS_FAULT_KINDS) expect(ERROR_TYPES).toContain(kind);
  });
});

describe("parseHarnessMessage", () => {
  it("accepts each well-formed message", () => {
    const messages = [
      { type: "fetch", requestId: 0, slot: "A" },
      { type: "result", mode: "setup", blocks: [{ kind: "title", text: Number.NaN }], state: { a: [1, "x", null, true] } },
      { type: "fault", kind: "thrown", errorName: "TypeError", message: "x is null", fn: "view" },
      { type: "fault", kind: "forbidden-api", errorName: "ForbiddenApiError", message: "fetch", fn: null },
      { type: "harnessError", message: "bad run request" },
    ];
    for (const message of messages) expect(parseHarnessMessage(message)).toEqual(message);
  });

  it.each([
    ["a non-object", "result"],
    ["an unknown type", { type: "done" }],
    ["a bad slot", { type: "fetch", requestId: 0, slot: "C" }],
    ["a negative request id", { type: "fetch", requestId: -1, slot: "A" }],
    ["a non-JSON state", { type: "result", mode: "setup", blocks: [], state: { n: Number.NaN } }],
    ["an unknown mode", { type: "result", mode: "replay", blocks: [], state: {} }],
    ["an unknown fault kind", { type: "fault", kind: "execution-timeout", errorName: "x", message: "x", fn: null }],
    ["an unknown function", { type: "fault", kind: "thrown", errorName: "x", message: "x", fn: "meta" }],
    ["an over-long message", { type: "fault", kind: "thrown", errorName: "x", message: "x".repeat(2001), fn: "view" }],
    ["an over-long error name", { type: "fault", kind: "thrown", errorName: "x".repeat(101), message: "x", fn: "view" }],
    ["a getter instead of data", { get type() { return "fetch"; }, requestId: 0, slot: "A" }],
  ])("rejects %s", (_label, value) => {
    expect(parseHarnessMessage(value)).toBeUndefined();
  });

  it("marks only fetch as non-terminal", () => {
    expect(isTerminalMessage({ type: "fetch", requestId: 0, slot: "B" })).toBe(false);
    expect(isTerminalMessage({ type: "harnessError", message: "x" })).toBe(true);
  });
});

describe("isJsonValue", () => {
  it("accepts plain JSON and rejects what JSON would change", () => {
    expect(isJsonValue({ a: [1, "b", null, false, { c: 2 }] })).toBe(true);
    expect(isJsonValue(Object.assign(Object.create(null) as object, { a: 1 }))).toBe(true);
    for (const bad of [Number.NaN, -0, Infinity, undefined, [1, undefined, 2], new Array(2), { d: new Date(0) }, { u: undefined }, () => 1]) {
      expect(isJsonValue(bad)).toBe(false);
    }
  });
});
