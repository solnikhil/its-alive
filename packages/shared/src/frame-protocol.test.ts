import { describe, expect, it } from "vitest";

import { ERROR_TYPES } from "./creature-contract.ts";
import {
  FRAME_ERROR_REASONS,
  FRAME_MESSAGE_ORIGIN,
  FRAME_PORT_MESSAGE,
  FRAME_PROTOCOL_LIMITS,
  FRAME_READY_MESSAGE,
  clipMessage,
  isFrameTerminalMessage,
  isImageDataUrl,
  parseFrameMessage,
  parsePageMessage,
} from "./frame-protocol.ts";
import { HARNESS_FAULT_KINDS } from "./harness-protocol.ts";
import { FAULT_KINDS } from "./verdict.ts";

const DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

describe("the handshake words", () => {
  it("are the fixed window messages of R17.1 and R17.2", () => {
    expect([FRAME_READY_MESSAGE, FRAME_PORT_MESSAGE, FRAME_MESSAGE_ORIGIN]).toEqual(["ready", "port", "null"]);
  });
});

describe("parsePageMessage", () => {
  it("accepts each well-formed Page message and returns a copy of its fields only", () => {
    const messages = [
      { type: "init", creatureCode: "const meta = {};" },
      { type: "exec", execId: 0, mode: "setup" },
      { type: "exec", execId: 3, mode: "on", action: "next", state: { verse: 1 } },
      { type: "exec", execId: 4, mode: "view", state: [1, "a", null] },
      { type: "fetchResult", execId: 1, requestId: 0, slot: "B", sample: { lines: ["x"] } },
      { type: "render", blocks: [{ kind: "title", text: "x" }], images: { "https://images.dog.ceo/a.jpg": DATA_URL }, mood: "ominous" },
      { type: "render", blocks: [], images: {}, mood: "cute" },
      { type: "render", blocks: [], images: {}, mood: "absurd" },
    ];
    for (const message of messages) expect(parsePageMessage({ ...message, extra: "dropped" })).toEqual(message);
  });

  it("drops the action and state a setup exec does not use", () => {
    expect(parsePageMessage({ type: "exec", execId: 0, mode: "setup", action: "x", state: 1 })).toEqual({ type: "exec", execId: 0, mode: "setup" });
  });

  it("rejects malformed Page messages", () => {
    const bad: unknown[] = [
      null,
      "init",
      [],
      { type: "eval", code: "1" },
      { type: "init", creatureCode: 1 },
      { type: "init", creatureCode: "x".repeat(FRAME_PROTOCOL_LIMITS.maxCreatureCodeChars + 1) },
      { type: "exec", execId: -1, mode: "setup" },
      { type: "exec", execId: 1.5, mode: "setup" },
      { type: "exec", execId: 0, mode: "run" },
      { type: "exec", execId: 0, mode: "on", state: {} },
      { type: "exec", execId: 0, mode: "on", action: "x", state: { n: Number.NaN } },
      { type: "exec", execId: 0, mode: "view" },
      { type: "fetchResult", execId: 0, requestId: 0, slot: "C", sample: 1 },
      { type: "fetchResult", execId: 0, requestId: 0, slot: "A", sample: () => 1 },
      { type: "render", blocks: {}, images: {}, mood: "cute" },
      { type: "render", blocks: [], images: { a: "https://example.com/a.png" }, mood: "cute" },
      { type: "render", blocks: [], images: { a: "data:text/html,<b>x</b>" }, mood: "cute" },
      { type: "render", blocks: ["title"], images: {}, mood: "cute" },
      { type: "render", blocks: Array.from({ length: 9 }, () => ({ kind: "text", text: "x" })), images: {}, mood: "cute" },
      // The mood is required and must be one of MOODS (R33.7).
      { type: "render", blocks: [], images: {} },
      { type: "render", blocks: [], images: {}, mood: "spooky" },
      { type: "render", blocks: [], images: {}, mood: "Cute" },
      { type: "render", blocks: [], images: {}, mood: ["cute"] },
    ];
    for (const message of bad) expect(parsePageMessage(message)).toBeUndefined();
  });

  it("never runs a getter on a message", () => {
    let read = false;
    const message = Object.defineProperty({ type: "init" }, "creatureCode", {
      enumerable: true,
      get() {
        read = true;
        return "x";
      },
    });
    expect(parsePageMessage(message)).toBeUndefined();
    expect(read).toBe(false);
  });
});

describe("parseFrameMessage", () => {
  it("accepts each well-formed frame message", () => {
    const messages = [
      { type: "fetch", execId: 2, requestId: 0, slot: "A" },
      { type: "result", execId: 2, mode: "setup", blocks: [{ kind: "title", text: Number.NaN }], state: { a: 1 } },
      { type: "fault", execId: 2, kind: "forbidden-api", errorName: "ForbiddenApiError", message: "fetch is not allowed", fn: "setup" },
      { type: "fault", execId: null, kind: "policy-violation", errorName: "SecurityPolicyViolation", message: "img-src blocked", fn: null },
      { type: "fault", execId: 2, kind: "execution-timeout", errorName: "", message: "took too long", fn: null },
      { type: "frameError", execId: 2, reason: "worker-unavailable", message: "no Blob worker" },
      { type: "frameError", execId: null, reason: "protocol", message: "x" },
      { type: "action", action: "next" },
    ];
    for (const message of messages) expect(parseFrameMessage(message)).toEqual(message);
  });

  it("rejects malformed frame messages", () => {
    const bad: unknown[] = [
      undefined,
      "ready",
      { type: "verdict", alive: true },
      { type: "fetch", execId: 0, requestId: 0, slot: "Z" },
      { type: "result", execId: 0, mode: "setup", blocks: [], state: undefined },
      { type: "result", execId: "0", mode: "setup", blocks: [], state: 1 },
      { type: "fault", execId: 0, kind: "alive", errorName: "", message: "", fn: null },
      { type: "fault", execId: 0, kind: "thrown", errorName: "", message: "x".repeat(2_001), fn: null },
      { type: "fault", execId: 0, kind: "thrown", errorName: "x".repeat(101), message: "", fn: null },
      { type: "fault", execId: 0, kind: "thrown", errorName: "", message: "", fn: "main" },
      { type: "frameError", execId: 0, reason: "creature-is-fine", message: "" },
      { type: "action", action: 1 },
      { type: "action", action: "x".repeat(FRAME_PROTOCOL_LIMITS.maxActionChars + 1) },
    ];
    for (const message of bad) expect(parseFrameMessage(message)).toBeUndefined();
  });

  it("knows which messages end an Execution", () => {
    const terminal = ["result", "fault", "frameError"];
    const samples = [
      { type: "fetch", execId: 0, requestId: 0, slot: "A" },
      { type: "result", execId: 0, mode: "view", blocks: null, state: null },
      { type: "fault", execId: 0, kind: "thrown", errorName: "", message: "", fn: null },
      { type: "frameError", execId: 0, reason: "busy", message: "" },
      { type: "action", action: "x" },
    ];
    for (const sample of samples) {
      const message = parseFrameMessage(sample);
      expect(message).toBeDefined();
      if (message !== undefined) expect(isFrameTerminalMessage(message)).toBe(terminal.includes(message.type));
    }
  });
});

describe("fault kinds and reasons", () => {
  it("carries every Harness fault kind plus the frame's own timeout and policy faults, all from ERROR_TYPES", () => {
    for (const kind of HARNESS_FAULT_KINDS) expect(FAULT_KINDS).toContain(kind);
    expect(FAULT_KINDS).toContain("execution-timeout");
    expect(FAULT_KINDS).toContain("policy-violation");
    for (const kind of FAULT_KINDS) expect(ERROR_TYPES).toContain(kind);
  });

  it("lists each frame error reason once", () => {
    expect(new Set(FRAME_ERROR_REASONS).size).toBe(FRAME_ERROR_REASONS.length);
  });
});

describe("isImageDataUrl and clipMessage", () => {
  it("accepts only image data: URLs within the limit", () => {
    expect(isImageDataUrl(DATA_URL)).toBe(true);
    expect(isImageDataUrl("data:text/plain,x")).toBe(false);
    expect(isImageDataUrl("blob:null/1")).toBe(false);
    expect(isImageDataUrl(`data:image/png;base64,${"A".repeat(FRAME_PROTOCOL_LIMITS.maxImageDataUrlChars)}`)).toBe(false);
  });

  it("cuts messages to 2,000 units without splitting a surrogate pair", () => {
    expect(clipMessage("x".repeat(2_500))).toHaveLength(2_000);
    expect(clipMessage(`${"x".repeat(1_999)}😀`)).toHaveLength(1_999);
    expect(clipMessage("short")).toBe("short");
  });
});
