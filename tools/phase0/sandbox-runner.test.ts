// Unit tests for the Phase 0 Node sandbox runner (task 6.2).
//
// Every test starts real locked-down child processes through runExecution
// with tiny inline creatures; nothing is mocked. The tests need the Node
// pinned in .nvmrc (26.13.1 or later): on an older Node the runner refuses
// to start a child, and these tests fail with that message.

import process from "node:process";
import { afterEach, describe, expect, it } from "vitest";

import { FAULT_KINDS, checkBothInputsRead, checkNoFaults, type JsonValue } from "@its-alive/shared";
import { HARNESS_FAULT_KINDS } from "@its-alive/shared/harness-protocol";

import type { ExecutionRequest, SandboxExecution, SandboxRan } from "./sandbox-runner.ts";
import { OS_INJECTED_ENV, SANDBOX_TIMEOUT_MS, WINDOWS_INJECTED_ENV, leakedEnvNames, osInjectedEnv, runExecution, sandboxRuntimeProblem } from "./sandbox-runner.ts";

const SAMPLES = { A: { features: [{ mag: 4.2, place: "Ridgecrest" }] }, B: [{ title: "Ozymandias", lines: ["I met a traveller"] }] } as const satisfies Record<"A" | "B", JsonValue>;

/** A creature with the four declarations; `setupBody` and `viewBody` are spliced in. */
function creature(setupBody: string, viewBody = 'return [{ kind: "title", text: String(state.label) }];', onBody = "return { ...state, presses: (state.presses || 0) + 1 };"): string {
  return [
    'const meta = { name: "Probe", mood: "curious" };',
    `async function setup(alive) { ${setupBody} }`,
    `function view(state) { ${viewBody} }`,
    `function on(action, state) { ${onBody} }`,
  ].join("\n");
}

const GOOD = creature(
  'const a = await alive.fetch("A"); const b = await alive.fetch("B"); return { label: a.features[0].place + " / " + b[0].title };',
  'return [{ kind: "title", text: state.label }, { kind: "text", text: "pressed " + (state.presses || 0) }, { kind: "button", label: "Poke", action: "poke" }];',
);

function setupRequest(creatureCode: string): ExecutionRequest {
  return { creatureCode, mode: "setup", samples: SAMPLES };
}

function ran(execution: SandboxExecution): SandboxRan {
  if (execution.status !== "ran") throw new Error(`expected a creature outcome, got a host error: ${execution.message}`);
  return execution;
}

async function onlyFault(creatureCode: string) {
  const execution = ran(await runExecution(setupRequest(creatureCode)));
  expect(execution.record.view).toBeNull();
  expect(execution.record.faults).toHaveLength(1);
  const [fault] = execution.record.faults;
  if (fault === undefined) throw new Error("no fault");
  return { execution, fault };
}

describe("runExecution: creatures that behave", () => {
  it("runs setup then view, logs both fetches and returns a verdict-ready record", async () => {
    const execution = ran(await runExecution(setupRequest(GOOD)));
    expect(execution.diagnostics.ending).toBe("result");
    expect(execution.record.fetchLog).toEqual(["A", "B"]);
    expect(execution.record.faults).toEqual([]);
    expect(execution.record.elapsedMs).toBeGreaterThan(0);
    expect(execution.record.elapsedMs).toBeLessThan(SANDBOX_TIMEOUT_MS);
    expect(execution.record.view?.value).toEqual([
      { kind: "title", text: "Ridgecrest / Ozymandias" },
      { kind: "text", text: "pressed 0" },
      { kind: "button", label: "Poke", action: "poke" },
    ]);
    expect(execution.state).toEqual({ label: "Ridgecrest / Ozymandias" });
    expect(checkBothInputsRead(execution.record)).toBeUndefined();
    expect(execution.diagnostics.exit?.signal).toBe("SIGKILL");
  });

  it("runs on from a setup state, in a new child, without fetching", async () => {
    const setup = ran(await runExecution(setupRequest(GOOD)));
    if (setup.state === null) throw new Error("no state");
    const pressed = ran(await runExecution({ creatureCode: GOOD, mode: "on", action: "poke", state: setup.state, samples: SAMPLES }));
    expect(pressed.record.fetchLog).toEqual([]);
    expect(pressed.record.faults).toEqual([]);
    expect(pressed.state).toEqual({ label: "Ridgecrest / Ozymandias", presses: 1 });
    expect(pressed.record.view?.value).toContainEqual({ kind: "text", text: "pressed 1" });
  });

  it("gives creature code no Node globals and hides the host endpoint", async () => {
    const execution = ran(
      await runExecution(
        setupRequest(
          creature(
            'return { label: [typeof process, typeof require, typeof module, typeof exports, typeof Buffer, typeof __itsAliveHarnessHost, typeof console.log].join(",") };',
          ),
        ),
      ),
    );
    expect(execution.state).toEqual({ label: "undefined,undefined,undefined,undefined,undefined,undefined,function" });
  });
});

describe("runExecution: creatures that misbehave", () => {
  it("reports a throw with its type, message and function", async () => {
    const { fault } = await onlyFault(creature('await alive.fetch("A"); throw new RangeError("too far");'));
    expect(fault).toEqual({ kind: "thrown", message: "RangeError: too far", fn: "setup" });
  });

  it("reports fetch as a forbidden API", async () => {
    const { fault } = await onlyFault(creature('await fetch("https://example.com"); return { label: "x" };'));
    expect(fault.kind).toBe("forbidden-api");
    expect(fault.fn).toBe("setup");
    expect(fault.message).toContain("fetch is not allowed");
  });

  it("gives process.env nothing to read", async () => {
    const { fault } = await onlyFault(creature("return { label: process.env.OPENROUTER_API_KEY };"));
    expect(fault).toEqual({ kind: "thrown", message: "ReferenceError: process is not defined", fn: "setup" });
  });

  it("gives require nothing to load", async () => {
    const { fault } = await onlyFault(creature('const fs = require("node:fs"); return { label: String(fs) };'));
    expect(fault).toEqual({ kind: "thrown", message: "ReferenceError: require is not defined", fn: "setup" });
  });

  it("reports the function constructor reached through a function as a forbidden API", async () => {
    const { fault } = await onlyFault(creature('return { label: (() => {}).constructor("return 1")() };'));
    expect(fault.kind).toBe("forbidden-api");
    expect(fault.message).toContain("constructor is not allowed");
  });

  it("reports a late unhandled rejection from view", async () => {
    const { fault } = await onlyFault(creature('return { label: "x" };', 'Promise.reject(new TypeError("later")); return [{ kind: "title", text: state.label }];'));
    expect(fault).toEqual({ kind: "unhandled-rejection", message: "TypeError: later", fn: "view" });
  });

  it("reports code that does not compile", async () => {
    const execution = ran(await runExecution(setupRequest("const meta = {;")));
    expect(execution.diagnostics.ending).toBe("compile-error");
    expect(execution.record.faults).toEqual([{ kind: "thrown", message: "SyntaxError: Unexpected token ';'", fn: null }]);
  });

  it(
    "kills an infinite loop at 10 s and reports a timeout",
    async () => {
      const { execution, fault } = await onlyFault(creature("while (true) {}"));
      expect(execution.diagnostics.ending).toBe("timeout");
      expect(fault.kind).toBe("execution-timeout");
      expect(execution.record.elapsedMs).toBeGreaterThanOrEqual(SANDBOX_TIMEOUT_MS);
      expect(execution.record.elapsedMs).toBeLessThan(SANDBOX_TIMEOUT_MS + 2_000);
      expect(execution.diagnostics.exit?.signal).toBe("SIGKILL");
      expect(checkNoFaults({ samples: { first: SAMPLES, second: SAMPLES }, base: execution.record, aSwapped: null, bSwapped: null, buttons: [] })).toMatchObject({
        check: { number: 5 },
        errorType: "execution-timeout",
      });
    },
    SANDBOX_TIMEOUT_MS + 10_000,
  );
});

describe("runExecution: the child's environment", () => {
  const saved = process.env.OPENROUTER_API_KEY;
  afterEach(() => {
    if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = saved;
  });

  it("has no OPENROUTER_API_KEY even when the parent has one", async () => {
    process.env.OPENROUTER_API_KEY = "dummy-value-set-by-the-sandbox-test";
    process.env.ITS_ALIVE_SANDBOX_TEST_MARKER = "1";
    try {
      const execution = ran(await runExecution(setupRequest(GOOD)));
      const keys = execution.diagnostics.childEnvKeys ?? [];
      expect(execution.diagnostics.childEnvKeys).not.toBeNull();
      expect(keys).not.toContain("OPENROUTER_API_KEY");
      expect(keys).not.toContain("ITS_ALIVE_SANDBOX_TEST_MARKER");
      for (const key of keys) expect(OS_INJECTED_ENV).toContain(key);
    } finally {
      delete process.env.ITS_ALIVE_SANDBOX_TEST_MARKER;
    }
  });
});

describe("the tolerated OS-injected environment names", () => {
  it("tolerates libuv's Windows names on Windows only", () => {
    expect(leakedEnvNames(WINDOWS_INJECTED_ENV, "win32")).toEqual([]);
    expect(leakedEnvNames(WINDOWS_INJECTED_ENV, "linux")).toEqual([...WINDOWS_INJECTED_ENV]);
    expect(leakedEnvNames(WINDOWS_INJECTED_ENV, "darwin")).toEqual([...WINDOWS_INJECTED_ENV]);
  });

  it("tolerates macOS's one name on macOS only", () => {
    expect(leakedEnvNames(["__CF_USER_TEXT_ENCODING"], "darwin")).toEqual([]);
    expect(leakedEnvNames(["__CF_USER_TEXT_ENCODING"], "win32")).toEqual(["__CF_USER_TEXT_ENCODING"]);
    expect(leakedEnvNames(["__CF_USER_TEXT_ENCODING"], "linux")).toEqual(["__CF_USER_TEXT_ENCODING"]);
  });

  it("tolerates nothing on Linux", () => {
    expect(osInjectedEnv("linux")).toEqual([]);
    expect(leakedEnvNames(["PATH"], "linux")).toEqual(["PATH"]);
  });

  it("never tolerates a secret or any other name, on any platform", () => {
    for (const platform of ["win32", "darwin", "linux", "freebsd"] as const) {
      expect(leakedEnvNames(["OPENROUTER_API_KEY", "IP_SALT", "NODE_OPTIONS", "Path", "HOME", ...osInjectedEnv(platform)], platform)).toEqual([
        "OPENROUTER_API_KEY",
        "IP_SALT",
        "NODE_OPTIONS",
        "Path",
        "HOME",
      ]);
    }
  });

  it("matches what this platform's real empty-environment child reports", async () => {
    const execution = ran(await runExecution(setupRequest(GOOD)));
    const keys = execution.diagnostics.childEnvKeys ?? [];
    expect(leakedEnvNames(keys)).toEqual([]);
    if (process.platform === "linux") expect(keys).toEqual([]);
  });
});

describe("sandbox runtime and record compatibility", () => {
  it("accepts the running Node and refuses one whose --permission leaves the network open", () => {
    expect(sandboxRuntimeProblem()).toBeUndefined();
    expect(sandboxRuntimeProblem("24.12.0")).toContain("needs Node 26.13.1 or later");
  });

  it("maps every Harness fault kind onto a verdict fault kind", () => {
    for (const kind of HARNESS_FAULT_KINDS) expect(FAULT_KINDS).toContain(kind);
  });
});
