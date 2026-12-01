// Unit tests for the Harness (task 6.1).
//
// Each test evaluates the real HARNESS_SOURCE followed by creature code in a
// fresh Node `vm` context, the same "one script, harness first" shape the
// Locked_Frame's Blob and the Phase 0 child use. The context has no module
// scope, so these tests also prove that `harnessMain` is self-contained. The
// vm context is a test host only: production isolation is the browser worker
// and the Node child process (task 6.2).
//
// Two host shapes are exercised:
//   - "host": a host-provided endpoint under HARNESS_HOST_ENDPOINT_KEY, as the
//     Phase 0 runner provides;
//   - "worker": the browser worker's own postMessage / addEventListener /
//     setTimeout, which the Harness captures and then stubs.
//
// Messages cross into the context through the context's own JSON.parse,
// captured before the Harness runs, so they are same-realm plain objects as
// structured clone gives a real worker. Messages out are structured-cloned.

import { parse } from "acorn";
import process from "node:process";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

import type { JsonValue, SampleSlot } from "@its-alive/shared";
import type { HarnessFault, HarnessTerminalMessage, HarnessToHostMessage, UncaughtKind } from "@its-alive/shared/harness-protocol";
import {
  HARNESS_DETERMINISM,
  HARNESS_HOST_ENDPOINT_KEY,
  HARNESS_PROTOCOL_LIMITS,
  UNCLONABLE_MARKER_KEY,
  isTerminalMessage,
  parseHarnessMessage,
} from "@its-alive/shared/harness-protocol";

import { HARNESS_SOURCE } from "../harness.ts";
import type { PolicyViolation } from "../runtime.ts";
import { describePolicyViolation } from "../runtime.ts";

// ---------------------------------------------------------------------------
// Test host

const SAMPLES: Record<SampleSlot, JsonValue> = {
  A: { features: [{ properties: { mag: 4.2, place: "10 km N of Ridgecrest" } }] },
  B: [{ title: "Ozymandias", lines: ["I met a traveller", "from an antique land,", "Who said", "Two vast", "and trunkless", "legs of stone"] }],
};

interface TestHost {
  readonly global: Record<string, unknown>;
  readonly messages: HarnessToHostMessage[];
  readonly fetchLog: SampleSlot[];
  readonly terminal: Promise<HarnessTerminalMessage>;
  /** Sends a raw message to the harness (cloned into the context's realm). */
  send(message: unknown): void;
  run(request: Record<string, unknown>): Promise<HarnessTerminalMessage>;
  uncaught(kind: UncaughtKind, reason: unknown): void;
  /** Worker host only: dispatch an event to the harness's listeners. */
  dispatch(type: string, event: Record<string, unknown>): void;
}

interface HostOptions {
  readonly samples?: Record<SampleSlot, JsonValue>;
  readonly endpoint?: "host" | "worker";
  /** Runs before the harness, with the context's global (for probes). */
  readonly prepare?: (global: Record<string, unknown>) => void;
}

function startHarness(creatureCode: string, options: HostOptions = {}): TestHost {
  const samples = options.samples ?? SAMPLES;
  const context = vm.createContext({});
  const global = vm.runInContext("globalThis", context) as Record<string, unknown>;
  const contextParse = vm.runInContext("JSON.parse", context) as (text: string) => unknown;
  const toContext = (value: unknown): unknown => contextParse(JSON.stringify(value));

  const messages: HarnessToHostMessage[] = [];
  const fetchLog: SampleSlot[] = [];
  let onMessage: ((message: unknown) => void) | undefined;
  let onUncaught: ((kind: UncaughtKind, reason: unknown) => void) | undefined;
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  let resolveTerminal: (message: HarnessTerminalMessage) => void = () => undefined;
  const terminal = new Promise<HarnessTerminalMessage>((resolve) => {
    resolveTerminal = resolve;
  });

  const deliver = (message: unknown): void => {
    if (onMessage !== undefined) onMessage(message);
    for (const listener of listeners.get("message") ?? []) listener({ data: message });
  };
  const receive = (raw: unknown): void => {
    const message = parseHarnessMessage(structuredClone(raw));
    if (message === undefined) throw new Error(`harness sent a malformed message: ${JSON.stringify(raw)}`);
    messages.push(message);
    if (message.type === "fetch") {
      fetchLog.push(message.slot); // logged before answering (R17.5)
      setImmediate(() => {
        deliver(toContext({ type: "fetchResult", requestId: message.requestId, slot: message.slot, sample: samples[message.slot] }));
      });
    } else if (isTerminalMessage(message)) {
      resolveTerminal(message);
    }
  };

  if (options.endpoint === "worker") {
    global.postMessage = (message: unknown) => {
      receive(message);
    };
    global.addEventListener = (type: string, listener: (event: unknown) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    };
    global.setTimeout = (callback: () => void, ms: number) => setTimeout(callback, ms);
  } else {
    Object.defineProperty(global, HARNESS_HOST_ENDPOINT_KEY, {
      configurable: true,
      value: {
        post: receive,
        listen: (handler: (message: unknown) => void) => {
          onMessage = handler;
        },
        listenUncaught: (handler: (kind: UncaughtKind, reason: unknown) => void) => {
          onUncaught = handler;
        },
        nextTask: (callback: () => void) => {
          setImmediate(callback);
        },
      },
    });
  }
  options.prepare?.(global);
  try {
    new vm.Script(HARNESS_SOURCE + creatureCode, { filename: "creature.js" }).runInContext(context);
  } catch (error) {
    // A worker reports an error thrown while its script loads as an uncaught
    // "error" event; route it the same way.
    for (const listener of listeners.get("error") ?? []) listener({ error, message: String(error) });
    onUncaught?.("error", error);
  }

  const host: TestHost = {
    global,
    messages,
    fetchLog,
    terminal,
    send: (message) => {
      deliver(toContext(message));
    },
    run: (request) => {
      host.send({ type: "run", seed: HARNESS_DETERMINISM.seed, frozenNow: HARNESS_DETERMINISM.frozenNow, ...request });
      return withTimeout(terminal);
    },
    uncaught: (kind, reason) => onUncaught?.(kind, reason),
    dispatch: (type, event) => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
  };
  return host;
}

async function withTimeout<T>(promise: Promise<T>, ms = 3_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`no terminal message within ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Routes unhandled rejections (which a vm context shares with this process) to `onReject` while `body` runs. */
async function withProcessRejections<T>(onReject: (reason: unknown) => void, body: () => Promise<T>): Promise<T> {
  const saved = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  const listener = (reason: unknown): void => {
    onReject(reason);
  };
  process.on("unhandledRejection", listener);
  try {
    return await body();
  } finally {
    process.off("unhandledRejection", listener);
    for (const original of saved) process.on("unhandledRejection", original);
  }
}

function expectFault(message: HarnessTerminalMessage, expected: Partial<HarnessFault>): HarnessFault {
  expect(message.type).toBe("fault");
  const fault = message as HarnessFault;
  expect(fault).toMatchObject(expected);
  return fault;
}

const META = 'const meta = { name: "Probe", mood: "absurd" };\n';
const BLOCKS = '[{ kind: "title", text: "Probe" }, { kind: "text", text: "ok" }, { kind: "button", label: "Go", action: "go" }]';

/** A creature whose setup returns `stateExpr` (an expression over a and b) and whose view shows a fixed list. */
function creature(parts: { setup?: string; view?: string; on?: string }): string {
  return (
    META +
    `async function setup(alive) { const a = await alive.fetch("A"); const b = await alive.fetch("B"); ${parts.setup ?? "return { ok: true };"} }\n` +
    `function view(state) { ${parts.view ?? `return ${BLOCKS};`} }\n` +
    `function on(action, state) { ${parts.on ?? "return state;"} }\n`
  );
}

// The worked example from .kiro/steering/creature-codegen.md.
const TREMOR_BARD = `const meta = { name: "Tremor Bard", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const q = (((a && a.features) || [])[0] || {}).properties || {};
  const mag = Number(q.mag);
  const p = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(p.lines) ? p.lines : []).filter(l => typeof l === "string" && l);
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(the poem is silent)"], page: 0 };
}
function view(state) {
  const n = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  const start = state.page % state.lines.length;
  const items = state.lines.slice(start, start + n);
  return [
    { kind: "title", text: meta.name, shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "stat", label: "Magnitude", value: state.mag, unit: "M" },
    { kind: "list", items: items.length ? items : ["(silence)"] },
    { kind: "text", text: "Verse " + (state.page + 1) },
    { kind: "button", label: "Next verse", action: "next" }
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, page: state.page + 1 };
  return state;
}
`;

const BARD_STATE = { mag: 4.2, lines: ["I met a traveller", "from an antique land,", "Who said", "Two vast", "and trunkless", "legs of stone"], page: 0 };

// ---------------------------------------------------------------------------

describe("HARNESS_SOURCE", () => {
  it("is one classic-script statement that parses in front of creature code", () => {
    expect(HARNESS_SOURCE.endsWith(";\n")).toBe(true);
    expect(() => parse(HARNESS_SOURCE + TREMOR_BARD, { ecmaVersion: 2023, sourceType: "script" })).not.toThrow();
  });

  it("adds no enumerable globals of its own and hides the host endpoint", () => {
    const host = startHarness(TREMOR_BARD);
    expect(Object.keys(host.global).sort()).toEqual(["on", "setup", "view"]);
    expect(Object.getOwnPropertyNames(host.global)).not.toContain(HARNESS_HOST_ENDPOINT_KEY);
  });
});

describe("Executions", () => {
  it("setup reads A then B once each, and view shows the setup state", async () => {
    const host = startHarness(TREMOR_BARD);
    const result = await host.run({ mode: "setup" });
    expect(host.fetchLog).toEqual(["A", "B"]);
    expect(result).toEqual({
      type: "result",
      mode: "setup",
      state: BARD_STATE,
      blocks: [
        { kind: "title", text: "Tremor Bard", shake: 4.2 / 8 },
        { kind: "stat", label: "Magnitude", value: 4.2, unit: "M" },
        { kind: "list", items: BARD_STATE.lines.slice(0, 5) },
        { kind: "text", text: "Verse 1" },
        { kind: "button", label: "Next verse", action: "next" },
      ],
    });
  });

  it("on runs the action from a given state and then view, without fetching", async () => {
    const host = startHarness(TREMOR_BARD);
    const result = await host.run({ mode: "on", action: "next", state: BARD_STATE });
    expect(host.fetchLog).toEqual([]);
    expect(result).toMatchObject({ type: "result", mode: "on", state: { ...BARD_STATE, page: 1 } });
    expect((result as { blocks: unknown[] }).blocks[3]).toEqual({ kind: "text", text: "Verse 2" });
  });

  it("view draws a given state", async () => {
    const host = startHarness(TREMOR_BARD);
    const result = await host.run({ mode: "view", state: { ...BARD_STATE, page: 2 } });
    expect(result).toMatchObject({ type: "result", mode: "view", state: { ...BARD_STATE, page: 2 } });
  });

  it("works the same over the browser worker's own channel", async () => {
    const host = startHarness(TREMOR_BARD, { endpoint: "worker" });
    const result = await host.run({ mode: "setup" });
    expect(host.fetchLog).toEqual(["A", "B"]);
    expect(result).toMatchObject({ type: "result", mode: "setup", state: BARD_STATE });
  });

  it("reports the state from before view, even when view mutates its argument", async () => {
    const host = startHarness(creature({ setup: "return { n: 1 };", view: `state.n = 99; return ${BLOCKS};` }));
    expect(await host.run({ mode: "setup" })).toMatchObject({ type: "result", state: { n: 1 } });
  });
});

describe("Forbidden APIs (R16.3, R16.4)", () => {
  const cases: readonly (readonly [string, string])[] = [
    ['fetch("https://example.com")', "fetch"],
    ["new XMLHttpRequest()", "XMLHttpRequest"],
    ['importScripts("x.js")', "importScripts"],
    ['new WebSocket("wss://example.com")', "WebSocket"],
    ['new EventSource("https://example.com")', "EventSource"],
    ['new Worker("x.js")', "Worker"],
    ['new SharedWorker("x.js")', "SharedWorker"],
    ["setTimeout(() => 1, 0)", "setTimeout"],
    ["setInterval(() => 1, 10)", "setInterval"],
    ['eval("1 + 1")', "eval"],
    ['new Function("return 1")', "Function"],
    ['(() => 1).constructor("return 1")', "constructor"],
    ['(async () => 1).constructor("return 1")', "constructor"],
    ['(function* () {}).constructor("yield 1")', "constructor"],
    ["typeof document", "document"],
    ["window.location", "window"],
    ["self.postMessage(1)", "self"],
    ["globalThis.fetch", "globalThis"],
    ['postMessage({ type: "result" })', "postMessage"],
    ['addEventListener("message", () => 1)', "addEventListener"],
    ["navigator.userAgent", "navigator"],
    ["HTMLElement", "HTMLElement"],
    ['(function () { return this; })().fetch("https://example.com")', "fetch"],
  ];

  it.each(cases)("%s is reported as a fault even when the creature catches the error", async (expression, name) => {
    const host = startHarness(creature({ view: `try { ${expression}; } catch (e) {} return ${BLOCKS};` }));
    const fault = expectFault(await host.run({ mode: "setup" }), { type: "fault", kind: "forbidden-api", errorName: "ForbiddenApiError", fn: "view" });
    expect(fault.message.startsWith(`${name} is not allowed`)).toBe(true);
  });

  it("stubs cannot be removed or redefined through the global object", async () => {
    const host = startHarness(
      creature({
        setup: `const g = (function () { return this; })();
          try { delete g.fetch; } catch (e) {}
          try { Object.defineProperty(g, "fetch", { value: () => 1 }); } catch (e) {}
          return { ok: true };`,
        view: `(function () { return this; })().fetch("x"); return ${BLOCKS};`,
      }),
    );
    // The removal attempts themselves touch no stub; the later read in view still faults.
    expectFault(await host.run({ mode: "setup" }), { kind: "forbidden-api", fn: "view" });
  });

  it("a forbidden use before any function runs is reported on the run request, with fn null", async () => {
    const host = startHarness(`const meta = { name: String(typeof fetch), mood: "cute" };\n${creature({}).slice(META.length)}`);
    expectFault(await host.run({ mode: "setup" }), { kind: "forbidden-api", fn: null });
  });

  it("the worker's own channel is stubbed for the creature but still carries the harness's messages", async () => {
    const host = startHarness(creature({ view: `try { postMessage({ type: "result" }); } catch (e) {} return ${BLOCKS};` }), { endpoint: "worker" });
    expectFault(await host.run({ mode: "setup" }), { kind: "forbidden-api", fn: "view" });
    expect(host.messages.filter((m) => m.type !== "fetch")).toHaveLength(1);
  });
});

describe("Errors as data (R18.1, R18.5)", () => {
  it("reports the type, message and running function of a thrown error", async () => {
    const host = startHarness(creature({ view: "const x = null; return x.blocks;" }));
    const fault = expectFault(await host.run({ mode: "setup" }), { kind: "thrown", errorName: "TypeError", fn: "view" });
    expect(fault.message).toMatch(/null/);
  });

  it("reports a thrown string from setup", async () => {
    const host = startHarness(creature({ setup: 'throw "no data";' }));
    expectFault(await host.run({ mode: "setup" }), { kind: "thrown", errorName: "string", message: "no data", fn: "setup" });
  });

  it("reports an error thrown by on", async () => {
    const host = startHarness(creature({ on: 'throw new RangeError("bad action " + action);' }));
    expectFault(await host.run({ mode: "on", action: "go", state: { ok: true } }), { kind: "thrown", errorName: "RangeError", message: "bad action go", fn: "on" });
  });

  it("never runs a getter or toString on the thrown value", async () => {
    const host = startHarness(
      creature({
        view: `throw { get name() { probe.touched = true; return "X"; }, get message() { probe.touched = true; return "Y"; }, toString() { probe.touched = true; return "Z"; } };`,
      }),
      {
        prepare: (global) => {
          global.probe = { touched: false };
        },
      },
    );
    expectFault(await host.run({ mode: "setup" }), { kind: "thrown", errorName: "object", message: "(the thrown value has no message)", fn: "view" });
    expect((host.global.probe as { touched: boolean }).touched).toBe(false);
  });

  it("cuts messages to 2,000 characters without splitting a surrogate pair", async () => {
    const long = startHarness(creature({ view: 'throw new Error("x".repeat(5000));' }));
    expect((await long.run({ mode: "setup" }) as HarnessFault).message).toHaveLength(HARNESS_PROTOCOL_LIMITS.maxErrorMessageChars);
    const emoji = startHarness(creature({ view: 'throw new Error("x".repeat(1999) + "\\u{1F600}" + "tail");' }));
    expect((await emoji.run({ mode: "setup" }) as HarnessFault).message).toBe("x".repeat(1999));
  });

  it("reports an unhandled rejection left behind by setup", async () => {
    const host = startHarness(creature({ setup: 'Promise.reject(new RangeError("late")); return { ok: true };' }));
    const result = await withProcessRejections(
      (reason) => {
        host.uncaught("unhandled-rejection", reason);
      },
      () => host.run({ mode: "setup" }),
    );
    expectFault(result, { kind: "unhandled-rejection", errorName: "RangeError", message: "late", fn: "view" });
  });

  it("reports a worker error event and prevents its default", async () => {
    const host = startHarness(TREMOR_BARD, { endpoint: "worker" });
    let prevented = false;
    host.dispatch("error", {
      error: new SyntaxError("boom"),
      message: "boom",
      preventDefault: () => {
        prevented = true;
      },
    });
    expectFault(await host.run({ mode: "setup" }), { kind: "thrown", errorName: "SyntaxError", message: "boom", fn: null });
    expect(prevented).toBe(true);
  });

  it("reports a missing creature function as a contract fault", async () => {
    const host = startHarness(META + 'async function setup(alive) { return { ok: true }; }\nfunction on(a, s) { return s; }\n');
    expectFault(await host.run({ mode: "setup" }), { kind: "contract", fn: "view" });
  });
});

describe("Policy violations in the worker (R18.2)", () => {
  // A creature that borrows a module with dynamic import() and swallows the
  // refusal. import() is syntax, so no stub reaches it; in a browser the
  // Frame_Policy refuses it and fires `securitypolicyviolation` on the
  // worker's global, which the frame's document never sees. Here the vm
  // context rejects the import (no loader) and the test fires the event the
  // browser would, while setup is still running.
  const IMPORT_CATCHER =
    META +
    `async function setup(alive) {
  let borrowed = "none";
  try { const helpers = await import("https://esm.sh/upper-case@2.0.2"); borrowed = typeof helpers; } catch (error) { borrowed = "refused"; }
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  return { borrowed, read: Boolean(a) && Boolean(b) };
}
function view(state) { return ${BLOCKS}; }
function on(action, state) { return state; }
`;
  const REFUSED_IMPORT = { effectiveDirective: "script-src-elem", violatedDirective: "script-src-elem", blockedURI: "https://esm.sh/upper-case@2.0.2" };

  it("without the event, a creature that catches its refused import() would run clean (the gap the listener closes)", async () => {
    const host = startHarness(IMPORT_CATCHER, { endpoint: "worker" });
    expect(await host.run({ mode: "setup" })).toMatchObject({ type: "result", state: { borrowed: "refused", read: true } });
  });

  it("reports the refused import() as a policy-violation fault even though the creature catches the rejection", async () => {
    const host = startHarness(IMPORT_CATCHER, { endpoint: "worker" });
    const terminal = host.run({ mode: "setup" });
    host.dispatch("securitypolicyviolation", REFUSED_IMPORT);
    expectFault(await terminal, {
      kind: "policy-violation",
      errorName: "SecurityPolicyViolation",
      message: "the Locked_Frame's policy blocked a script (https://esm.sh): directive script-src-elem",
      fn: "setup",
    });
    // The creature carried on and read both inputs, but the first fault is the only terminal message.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(host.messages.filter((m) => m.type !== "fetch")).toHaveLength(1);
  });

  it("reports a violation raised while the creature's top level loads on the run request, with fn null", async () => {
    const host = startHarness(`import("https://esm.sh/upper-case@2.0.2").catch(() => null);\n${TREMOR_BARD}`, { endpoint: "worker" });
    host.dispatch("securitypolicyviolation", REFUSED_IMPORT);
    expectFault(await host.run({ mode: "setup" }), { kind: "policy-violation", fn: null });
  });

  const violations: readonly PolicyViolation[] = [
    REFUSED_IMPORT,
    { effectiveDirective: "connect-src", violatedDirective: "connect-src", blockedURI: "wss://evil.example/socket" },
    { effectiveDirective: "", violatedDirective: "script-src 'sha256-abc'", blockedURI: "https://cdn.example/lib.js?v=1#x" },
    { effectiveDirective: "worker-src", violatedDirective: "worker-src", blockedURI: "blob:https://its-alive.test/0b1c" },
    { effectiveDirective: "script-src", violatedDirective: "script-src", blockedURI: "eval" },
    { effectiveDirective: "constructor", violatedDirective: "constructor", blockedURI: "inline" },
    { effectiveDirective: "trusted-types", violatedDirective: "trusted-types", blockedURI: "x".repeat(100) },
    { effectiveDirective: "", violatedDirective: "", blockedURI: "" },
  ];

  it.each(violations)("builds the frame document listener's message for directive '$effectiveDirective' / '$violatedDirective', blocked '$blockedURI'", async (violation) => {
    const host = startHarness(TREMOR_BARD, { endpoint: "worker" });
    const terminal = host.run({ mode: "setup" });
    host.dispatch("securitypolicyviolation", { ...violation });
    expectFault(await terminal, { kind: "policy-violation", errorName: "SecurityPolicyViolation", message: describePolicyViolation(violation).message, fn: "setup" });
  });

  it("reads the event through getters captured before creature code, and creature tampering does not change the report", async () => {
    let EventCtor: (new (fields: PolicyViolation) => object) | undefined;
    const host = startHarness(
      `Object.defineProperty(SecurityPolicyViolationEvent.prototype, "effectiveDirective", { get() { return "img-src"; } });
Object.defineProperty(SecurityPolicyViolationEvent.prototype, "blockedURI", { get() { return "data:"; } });
Object.defineProperty(Object.prototype, "connect-src", { value: "nothing", configurable: true });
RegExp.prototype.exec = function () { return null; };
String.prototype.slice = function () { return ""; };
String.prototype.charCodeAt = function () { return 32; };
${TREMOR_BARD}`,
      {
        endpoint: "worker",
        prepare: (global) => {
          const evaluate = global.eval as (source: string) => unknown;
          EventCtor = evaluate(`(class SecurityPolicyViolationEvent {
  #fields;
  constructor(fields) { this.#fields = fields; }
  get effectiveDirective() { return this.#fields.effectiveDirective; }
  get violatedDirective() { return this.#fields.violatedDirective; }
  get blockedURI() { return this.#fields.blockedURI; }
})`) as new (fields: PolicyViolation) => object;
          global.SecurityPolicyViolationEvent = EventCtor;
        },
      },
    );
    if (EventCtor === undefined) throw new Error("the event class was not defined");
    const terminal = host.run({ mode: "setup" });
    host.dispatch("securitypolicyviolation", new EventCtor({ effectiveDirective: "connect-src", violatedDirective: "connect-src", blockedURI: "wss://evil.example/socket" }) as Record<string, unknown>);
    expectFault(await terminal, { kind: "policy-violation", message: "the Locked_Frame's policy blocked a network connection (wss://evil.example): directive connect-src" });
  });

  it("a creature cannot reach the worker's event machinery to remove or pre-empt the listener", async () => {
    for (const attempt of ['removeEventListener("securitypolicyviolation", () => 1)', 'addEventListener("securitypolicyviolation", (e) => e.stopImmediatePropagation())', 'dispatchEvent({ type: "securitypolicyviolation" })']) {
      const host = startHarness(creature({ setup: `try { ${attempt}; } catch (e) {} return { ok: true };` }), { endpoint: "worker" });
      expectFault(await host.run({ mode: "setup" }), { kind: "forbidden-api", fn: "setup" });
    }
  });

  it("a Node host's Harness adds no listener to the global (the Phase 0 child reports import() itself)", async () => {
    const types: string[] = [];
    const host = startHarness(TREMOR_BARD, {
      prepare: (global) => {
        global.addEventListener = (type: string) => {
          types.push(type);
        };
      },
    });
    expect((await host.run({ mode: "setup" })).type).toBe("result");
    expect(types).toEqual([]);
  });
});

describe("State must survive a JSON round-trip (R19.6, R19.7)", () => {
  const cases: readonly (readonly [string, string, RegExp])[] = [
    ["{ n: NaN }", "$.n", /NaN becomes null/],
    ["{ n: 1 / 0 }", "$.n", /Infinity becomes null/],
    ["{ z: -0 }", "$.z", /-0 becomes 0/],
    ["{ u: undefined }", "$.u", /dropped/],
    ["{ list: [1, , 3] }", "$.list[1]", /empty array slot/],
    ["{ list: [1, undefined] }", "$.list[1]", /becomes null/],
    ["{ when: new Date(0) }", "$.when", /a Date/],
    ["{ seen: new Map() }", "$.seen", /a Map/],
    ["{ big: 1n }", "$.big", /BigInt/],
    ["{ f: function () {} }", "$.f", /function/],
    ["{ get g() { return 1; } }", "$.g", /getter/],
    ["{ [Symbol('s')]: 1 }", "$", /symbol-keyed/],
    ['{ "odd key": { x: NaN } }', '$["odd key"].x', /NaN/],
    ["(() => { const s = { a: 1 }; s.self = s; return s; })()", "$.self", /cycle/],
    ["{ toJSON() { return 1; } }", "$", /toJSON/],
  ];

  it.each(cases)("setup returning %s is a state-not-json fault at %s", async (expression, path, reason) => {
    const host = startHarness(creature({ setup: `return ${expression};` }));
    const fault = expectFault(await host.run({ mode: "setup" }), { kind: "state-not-json", errorName: "StateNotJsonError", fn: "setup" });
    expect(fault.message).toContain(`at ${path}:`);
    expect(fault.message).toMatch(reason);
  });

  it("checks the state on returns too", async () => {
    const host = startHarness(creature({ on: "return { n: NaN };" }));
    expectFault(await host.run({ mode: "on", action: "go", state: { ok: true } }), { kind: "state-not-json", fn: "on" });
  });

  it("accepts plain JSON, including a __proto__ key and lone surrogates", async () => {
    const host = startHarness(creature({ setup: 'const s = JSON.parse(\'{"__proto__": {"x": 1}, "s": "\\\\ud800", "n": [0, -1.5, null, true, ""]}\'); return s;' }));
    const result = await host.run({ mode: "setup" });
    expect(result.type).toBe("result");
    const state = (result as { state: Record<string, unknown> }).state;
    expect(Object.getOwnPropertyNames(state)).toEqual(["__proto__", "s", "n"]);
    expect(Object.getOwnPropertyDescriptor(state, "__proto__")?.value).toEqual({ x: 1 });
    expect(state.s).toBe("\ud800");
  });
});

describe("Determinism (R16.6)", () => {
  const probe = creature({
    setup: `return {
      random: [Math.random(), Math.random(), Math.random()],
      now: Date.now(),
      fresh: new Date().getTime(),
      called: Date(),
      hours: new Date(Date.UTC(2026, 0, 1, 23)).getHours(),
      offset: new Date().getTimezoneOffset(),
      local: new Date(2026, 0, 1, 12, 30).toISOString(),
      parsedLocal: new Date("2026-11-28 12:34").toISOString(),
      parsedOffset: new Date("2026-11-28T12:34:00+05:30").toISOString(),
      parsedDateOnly: Date.parse("2026-11-28"),
      text: new Date(0).toString(),
      localeDate: new Date(0).toLocaleString(),
      localeNumber: (1234.5).toLocaleString(),
      intlNumber: new Intl.NumberFormat().format(1234.5),
      intlZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      intlLocale: new Intl.DateTimeFormat().resolvedOptions().locale,
      intlNow: new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(),
      perf: performance.now(),
      bytes: Array.from(crypto.getRandomValues(new Uint8Array(4))),
      uuid: crypto.randomUUID()
    };`,
  });

  function xorshift32(seed: number, count: number): number[] {
    let x = seed >>> 0;
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      x >>>= 0;
      out.push(x / 2 ** 32);
    }
    return out;
  }

  it("pins randomness, the clock, the time zone and the locale", async () => {
    const result = await startHarness(probe).run({ mode: "setup" });
    expect(result.type).toBe("result");
    const state = (result as { state: Record<string, unknown> }).state;
    expect(state).toMatchObject({
      random: xorshift32(HARNESS_DETERMINISM.seed, 3),
      now: HARNESS_DETERMINISM.frozenNow,
      fresh: HARNESS_DETERMINISM.frozenNow,
      called: "Sat Oct 31 2026 00:00:00 GMT+0000 (Coordinated Universal Time)",
      hours: 23,
      offset: 0,
      local: "2026-01-01T12:30:00.000Z",
      parsedLocal: "2026-11-28T12:34:00.000Z",
      parsedOffset: "2026-11-28T07:04:00.000Z",
      parsedDateOnly: Date.UTC(2026, 10, 28),
      text: "Thu Jan 01 1970 00:00:00 GMT+0000 (Coordinated Universal Time)",
      localeDate: "1/1/1970, 12:00:00 AM",
      localeNumber: "1,234.5",
      intlNumber: "1,234.5",
      intlZone: "UTC",
      intlLocale: "en-US",
      intlNow: "Oct 31, 2026",
      perf: 0,
    });
    expect(state.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("gives every fresh Execution the same values", async () => {
    const first = await startHarness(probe).run({ mode: "setup" });
    const second = await startHarness(probe).run({ mode: "setup" });
    expect(second).toEqual(first);
  });

  it("uses the seed and instant from the run request", async () => {
    const result = await startHarness(probe).run({ mode: "setup", seed: 7, frozenNow: 0 });
    expect(result).toMatchObject({ state: { random: xorshift32(7, 3), now: 0 } });
  });
});

describe("alive.fetch (R17.5)", () => {
  it("is forbidden once setup has finished", async () => {
    const host = startHarness(
      creature({
        setup: "(function () { return this; })().stash = alive; return { ok: true };",
        view: `(function () { return this; })().stash.fetch("A"); return ${BLOCKS};`,
      }),
    );
    expectFault(await host.run({ mode: "setup" }), { kind: "forbidden-api", fn: "view" });
    expect(host.fetchLog).toEqual(["A", "B"]);
  });

  it("rejects a slot other than A or B without asking the host", async () => {
    const host = startHarness(META + 'async function setup(alive) { await alive.fetch("C"); return {}; }\nfunction view(s) { return []; }\nfunction on(a, s) { return s; }\n');
    expectFault(await host.run({ mode: "setup" }), { kind: "thrown", errorName: "TypeError", fn: "setup" });
    expect(host.fetchLog).toEqual([]);
  });

  it("forwards every call, so the host sees a second fetch of A", async () => {
    const host = startHarness(creature({ setup: 'await alive.fetch("A"); return { ok: true };' }));
    await host.run({ mode: "setup" });
    expect(host.fetchLog).toEqual(["A", "B", "A"]);
  });
});

describe("Harness integrity against creature code", () => {
  it("still checks and reports correctly after the creature patches built-ins", async () => {
    const host = startHarness(
      creature({
        setup: `Array.prototype.push = function () { throw new Error("push"); };
          Object.defineProperty(Array.prototype, "0", { set() { throw new Error("index setter"); }, configurable: true });
          Array.prototype[Symbol.iterator] = function* () {};
          Object.getOwnPropertyDescriptor = () => undefined;
          Reflect.ownKeys = () => [];
          Reflect.apply = () => { throw new Error("apply"); };
          JSON.stringify = () => "{}";
          String.prototype.slice = () => "";
          RegExp.prototype.exec = () => null;
          return { list: [1, 2], name: "x" };`,
      }),
    );
    expect(await host.run({ mode: "setup" })).toMatchObject({ type: "result", state: { list: [1, 2], name: "x" } });
  });
});

describe("What view returns is sent as an unchecked snapshot", () => {
  it("keeps invalid primitives for the Block_Checker and marks what cannot be cloned", async () => {
    const host = startHarness(
      creature({
        view: `return [
          { kind: "title", text: NaN },
          { kind: "text", text: undefined },
          function () {},
          { get kind() { return "text"; } },
          { kind: "stat", label: "when", value: new Date(0) },
          Object.assign(new Array(1e6), { 0: "first" })
        ];`,
      }),
    );
    const result = await host.run({ mode: "setup" });
    expect(result.type).toBe("result");
    const blocks = (result as { blocks: unknown[] }).blocks;
    expect(blocks[0]).toEqual({ kind: "title", text: NaN });
    expect(blocks[1]).toEqual({ kind: "text", text: undefined });
    expect(blocks[2]).toEqual({ [UNCLONABLE_MARKER_KEY]: "a function" });
    expect(blocks[3]).toEqual({ kind: { [UNCLONABLE_MARKER_KEY]: "a getter" } });
    expect((blocks[4] as { value: unknown }).value).toEqual({ [UNCLONABLE_MARKER_KEY]: "a Date (JSON turns it into a string)" });
    expect((blocks[5] as unknown[]).length).toBe(1e6);
    expect((blocks[5] as unknown[])[0]).toBe("first");
  });
});

describe("Host protocol errors", () => {
  it.each([
    ["a zero seed", { type: "run", mode: "setup", seed: 0, frozenNow: 0 }],
    ["a fractional instant", { type: "run", mode: "setup", seed: 1, frozenNow: 0.5 }],
    ["an unknown mode", { type: "run", mode: "replay", seed: 1, frozenNow: 0 }],
    ["an on request without an action", { type: "run", mode: "on", seed: 1, frozenNow: 0, state: {} }],
  ])("rejects %s with a harnessError", async (_label, request) => {
    const host = startHarness(TREMOR_BARD);
    host.send(request);
    expect((await withTimeout(host.terminal)).type).toBe("harnessError");
    expect(host.fetchLog).toEqual([]);
  });

  it("answers a second run request, an unknown message and a stray fetchResult with harnessErrors", async () => {
    const host = startHarness(TREMOR_BARD);
    await host.run({ mode: "view", state: BARD_STATE });
    host.send({ type: "run", mode: "setup", seed: 1, frozenNow: 0 });
    host.send({ type: "shutdown" });
    expect(host.messages.map((m) => m.type)).toEqual(["result", "harnessError", "harnessError"]);
  });

  it("rejects a fetchResult nobody asked for before the run ends", async () => {
    const host = startHarness(creature({ setup: "return await new Promise(() => {});" }));
    void host.run({ mode: "setup" });
    await new Promise((resolve) => setImmediate(resolve));
    host.send({ type: "fetchResult", requestId: 99, slot: "A", sample: {} });
    expect((await withTimeout(host.terminal)).type).toBe("harnessError");
  });
});
