// The Phase 0 Node sandbox runner (task 6.2; R16.3, R16.5, R17.5, R21.7).
//
// `runExecution` runs one Execution of model-written Creature_Code, the
// Node counterpart of one Creature_Worker in the Locked_Frame, and returns
// what the host observed as a verdict `ExecutionRecord`.
//
// Isolation layers, outermost first (see docs/node-permission-model.md):
//
// 1. A fresh child process per Execution. Nothing is shared between
//    Executions, and the parent's memory, key and file handles are in
//    another process.
// 2. An empty environment (`env: {}`): OPENROUTER_API_KEY and every other
//    variable of the parent are absent. macOS still injects
//    `__CF_USER_TEXT_ENCODING` into every process it starts, and on Windows
//    libuv adds its 11 required names (SYSTEMROOT, PATH, USERNAME, ...);
//    only those names, and only on their own platform, are tolerated
//    (osInjectedEnv, OS_INJECTED_ENV). Linux tolerates none.
// 3. Node's permission model: `--permission` with no `--allow-*` grant, on
//    Node 26.13.1 or later, where it also denies the network (TCP, Unix
//    domain sockets, UDP, DNS, fetch, WebSocket) as well as the file system,
//    child processes, workers, WASI, the inspector and addons. The child's
//    entry is passed with `-e`, so it needs no file-read grant at all; its
//    cwd is an empty temporary directory it cannot read anyway.
//    `--no-addons` and `--disallow-code-generation-from-strings` (eval and
//    `Function` refused isolate-wide, main realm included) and a 128 MB heap
//    cap (`--max-old-space-size=128`) complete the flags, with
//    `--experimental-vm-modules` so the child's `importModuleDynamically`
//    callback can report and refuse dynamic import() (it grants nothing).
// 4. A self-check before creature code is sent: the child reports its Node
//    version, `process.permission.has(scope)` for every scope and its
//    environment variable names, and the parent refuses to continue unless
//    every scope is denied and the environment is empty. A runtime that
//    cannot deny the network (Node older than SANDBOX_MIN_NODE) is refused
//    before any child starts.
// 5. A `vm` context inside the child with only JavaScript intrinsics, a
//    no-op console and the Harness host endpoint. No Node global exists in
//    it, so `process`, `require`, `module`, `Buffer`, `setImmediate`,
//    `fetch`, `WebSocket` and `http`/`net`/`dgram`/`dns` via require are
//    simply undefined. String code generation and WebAssembly are disabled
//    for the context too. A `vm` context is not a security boundary on its
//    own; it is the layer that makes creature misbehaviour legible, with
//    layers 1–4 as the real isolation.
// 6. The Harness (the same HARNESS_SOURCE string the Locked_Frame uses),
//    which stubs and freezes every forbidden global, pins randomness and
//    time, and reports faults as data.
//
// The parent owns everything the verdict trusts: it records each
// `alive.fetch` in the Fetch_Log before answering it (R17.5), measures the
// elapsed time, and kills the child with SIGKILL 10,000 ms after it was
// started, reporting an "execution-timeout" fault (R16.5). It validates every
// Harness message with `parseHarnessMessage`, caps every frame at 1 MiB on
// the length header before buffering the payload, caps total output at
// 4 MiB and keeps only the last 16 KiB of stderr.
//
// Outcomes:
//   - status "ran": a creature-attributable record: a result, a Harness
//     fault, a syntax error, a crash (for example, out of memory) or a
//     timeout. Feed `record` to the verdict.
//   - status "host-error": the sandbox, not the creature, failed (a runtime
//     too old, a child that is not locked down, a broken protocol, the
//     Harness's own harnessError). Never counts as ALIVE; the caller reports
//     it instead of burying the creature.

import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { deserialize, serialize } from "node:v8";

import { HARNESS_SOURCE } from "@its-alive/frame/harness";
import type { CreatureFunction, ExecutionFault, ExecutionRecord, JsonValue, SampleSlot } from "@its-alive/shared";
import { HARNESS_LIMITS } from "@its-alive/shared";
import type { ExecutionMode, FetchResponse, HarnessToHostMessage, RunRequest } from "@its-alive/shared/harness-protocol";
import { HARNESS_DETERMINISM, HARNESS_HOST_ENDPOINT_KEY, isJsonValue, isTerminalMessage, parseHarnessMessage } from "@its-alive/shared/harness-protocol";

import type { ChildFrame, ParentFrame, SandboxChildConfig } from "./sandbox-child.ts";
import { sandboxChildMain } from "./sandbox-child.ts";

// ---------------------------------------------------------------------------
// Fixed limits

/** The watchdog. Fixed by R16.5 and the sandbox rules: never lengthen it, and no caller may change it. */
export const SANDBOX_TIMEOUT_MS: number = HARNESS_LIMITS.executionTimeoutMs;

/**
 * The oldest Node the runner accepts: the first patched release of the
 * line pinned in `.nvmrc` whose `--permission` denies the network, with the
 * CVE-2026-21636 Unix-domain-socket fix (Node 25.3.0+) and the November 2026
 * security fixes.
 */
export const SANDBOX_MIN_NODE = "26.13.1";

/** Node flags of every sandbox child. No `--allow-*` grant, ever. */
export const SANDBOX_NODE_FLAGS: readonly string[] = [
  "--permission",
  "--disallow-code-generation-from-strings",
  "--no-addons",
  "--max-old-space-size=128",
  // Lets the child's own `importModuleDynamically` callback run, so dynamic
  // import() is reported as a fault and refused; see sandbox-child.ts. It
  // grants creature code nothing: the context has no `vm` and no loader.
  "--experimental-vm-modules",
];

/** Permission scopes the child must report as denied. */
export const SANDBOX_PERMISSION_SCOPES: readonly string[] = ["fs", "fs.read", "fs.write", "child", "worker", "net", "inspector", "wasi", "addon"];

/** The name macOS adds to every process it starts, even with an empty environment. */
export const MACOS_INJECTED_ENV: readonly string[] = ["__CF_USER_TEXT_ENCODING"];

/**
 * The names libuv adds on Windows to every child's environment block, even
 * with `env: {}`, copying each value from the parent (libuv's
 * `required_vars` in `src/win/process.c`). None is a secret, and creature
 * code cannot read the environment: the `vm` context has no `process`.
 * User-approved on 3 Dec 2026 (docs/kiro-log.md).
 */
export const WINDOWS_INJECTED_ENV: readonly string[] = [
  "HOMEDRIVE",
  "HOMEPATH",
  "LOGONSERVER",
  "PATH",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "USERDOMAIN",
  "USERNAME",
  "USERPROFILE",
  "WINDIR",
];

/** The environment names tolerated in a sandbox child on `platform`: macOS's one name, Windows's libuv names, none elsewhere. */
export function osInjectedEnv(platform: NodeJS.Platform = process.platform): readonly string[] {
  if (platform === "darwin") return MACOS_INJECTED_ENV;
  if (platform === "win32") return WINDOWS_INJECTED_ENV;
  return [];
}

/** Environment names the operating system adds to every process it starts on this platform, even with an empty environment. */
export const OS_INJECTED_ENV: readonly string[] = osInjectedEnv();

/** The child's environment names that are not tolerated on `platform` (an empty list when the environment passes). */
export function leakedEnvNames(envKeys: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const tolerated = osInjectedEnv(platform);
  return envKeys.filter((key) => !tolerated.includes(key));
}

export const SANDBOX_LIMITS = {
  /** Largest frame either side sends or accepts (length header checked before the payload is buffered). */
  maxFrameBytes: 1024 * 1024,
  /** Largest total output the parent reads from one child. */
  maxStdoutBytes: 4 * 1024 * 1024,
  /** Stderr kept for diagnostics (the tail). */
  maxStderrBytes: 16 * 1024,
  /** Fault messages are cut to this (R18.5). */
  maxFaultMessageChars: HARNESS_LIMITS.maxErrorMessageChars,
} as const;

const CHILD_CONFIG: SandboxChildConfig = {
  hostEndpointKey: HARNESS_HOST_ENDPOINT_KEY,
  maxFrameBytes: SANDBOX_LIMITS.maxFrameBytes,
  maxInboundFrameBytes: SANDBOX_LIMITS.maxFrameBytes,
  filename: "creature.js",
  permissionScopes: SANDBOX_PERMISSION_SCOPES,
};

/** The child's entire program, passed with `-e`. */
export const SANDBOX_CHILD_SOURCE = `(${sandboxChildMain.toString()})(${JSON.stringify(CHILD_CONFIG)}, require);\n`;

// ---------------------------------------------------------------------------
// API types

interface ExecutionRequestBase {
  /** The Creature_Code, exactly as split from the model's output. */
  readonly creatureCode: string;
  /** What `alive.fetch("A")` and `alive.fetch("B")` return. */
  readonly samples: Readonly<Record<SampleSlot, JsonValue>>;
  /** Defaults to HARNESS_DETERMINISM.seed; every real Execution uses that. */
  readonly seed?: number;
  /** Defaults to HARNESS_DETERMINISM.frozenNow; every real Execution uses that. */
  readonly frozenNow?: number;
}
export type ExecutionRequest =
  | (ExecutionRequestBase & { readonly mode: "setup" })
  | (ExecutionRequestBase & { readonly mode: "on"; readonly action: string; readonly state: JsonValue })
  | (ExecutionRequestBase & { readonly mode: "view"; readonly state: JsonValue });

/** How the Execution ended, for diagnostics and the Phase 0 report. */
export type SandboxEnding = "result" | "fault" | "compile-error" | "oversize" | "crash" | "timeout" | "host-error";

export interface SandboxDiagnostics {
  readonly ending: SandboxEnding;
  /** The child's Node version, from its self-report. */
  readonly childNode: string | null;
  /** The child's environment variable names, from its self-report. */
  readonly childEnvKeys: readonly string[] | null;
  readonly exit: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | null;
  /** The last SANDBOX_LIMITS.maxStderrBytes of the child's stderr. */
  readonly stderr: string;
}

export interface SandboxRan {
  readonly status: "ran";
  readonly record: ExecutionRecord;
  /** The state `view` was called with, for a result; null otherwise. Feed it to the next "on" Execution. */
  readonly state: JsonValue | null;
  readonly diagnostics: SandboxDiagnostics;
}

export interface SandboxHostError {
  readonly status: "host-error";
  readonly message: string;
  readonly fetchLog: readonly SampleSlot[];
  readonly elapsedMs: number;
  readonly diagnostics: SandboxDiagnostics;
}

export type SandboxExecution = SandboxRan | SandboxHostError;

// ---------------------------------------------------------------------------
// Runtime check

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Why this Node cannot host the sandbox, or undefined when it can. */
export function sandboxRuntimeProblem(version: string = process.versions.node): string | undefined {
  if (compareVersions(version, SANDBOX_MIN_NODE) < 0) {
    return `the sandbox needs Node ${SANDBOX_MIN_NODE} or later (the .nvmrc pin), whose --permission denies the network; this is Node ${version}. Run \`nvm use\``;
  }
  if (!process.allowedNodeEnvironmentFlags.has("--allow-net")) return `Node ${version} does not know --allow-net, so --permission would not deny the network`;
  return undefined;
}

// ---------------------------------------------------------------------------
// runExecution

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(max - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, max - 1) : cut;
}

function faultMessage(errorName: string, message: string): string {
  return clip(errorName === "" ? message : `${errorName}: ${message}`, SANDBOX_LIMITS.maxFaultMessageChars);
}

function toRunRequest(request: ExecutionRequest): RunRequest {
  const seed = request.seed ?? HARNESS_DETERMINISM.seed;
  const frozenNow = request.frozenNow ?? HARNESS_DETERMINISM.frozenNow;
  switch (request.mode) {
    case "setup":
      return { type: "run", mode: "setup", seed, frozenNow };
    case "on":
      return { type: "run", mode: "on", seed, frozenNow, action: request.action, state: request.state };
    case "view":
      return { type: "run", mode: "view", seed, frozenNow, state: request.state };
  }
}

function assertRequest(request: ExecutionRequest): void {
  if (typeof request.creatureCode !== "string") throw new TypeError("creatureCode must be a string");
  if (!isJsonValue(request.samples.A) || !isJsonValue(request.samples.B)) throw new TypeError("samples.A and samples.B must be plain JSON");
  if (request.mode === "on" && typeof request.action !== "string") throw new TypeError("an on Execution needs a string action");
  if ((request.mode === "on" || request.mode === "view") && !isJsonValue(request.state)) throw new TypeError(`a ${request.mode} Execution needs a plain-JSON state`);
}

function encodeFrame(frame: ParentFrame): Buffer {
  const payload = serialize(frame);
  if (payload.length > SANDBOX_LIMITS.maxFrameBytes) throw new RangeError(`a ${frame.t} frame is ${String(payload.length)} bytes; the limit is ${String(SANDBOX_LIMITS.maxFrameBytes)}`);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

function permissionProblem(frame: Extract<ChildFrame, { t: "booted" }>): string | undefined {
  const held = SANDBOX_PERMISSION_SCOPES.filter((scope) => frame.permissions[scope] !== false);
  if (held.length > 0) return `the sandbox child holds or could not check permission scopes: ${held.join(", ")}`;
  const leaked = leakedEnvNames(frame.envKeys);
  if (leaked.length > 0) return `the sandbox child's environment is not empty: ${leaked.join(", ")}`;
  if (sandboxRuntimeProblem(frame.node) !== undefined) return `the sandbox child runs Node ${frame.node}, older than ${SANDBOX_MIN_NODE}`;
  return undefined;
}

function isBootedFrame(value: unknown): value is Extract<ChildFrame, { t: "booted" }> {
  if (typeof value !== "object" || value === null) return false;
  const frame = value as Record<string, unknown>;
  return (
    frame.t === "booted" &&
    typeof frame.node === "string" &&
    typeof frame.permissions === "object" &&
    frame.permissions !== null &&
    Array.isArray(frame.envKeys) &&
    frame.envKeys.every((key) => typeof key === "string")
  );
}

/**
 * Runs one Execution in a fresh locked-down child process. Resolves once the
 * child has exited; never rejects for anything the creature does. Throws a
 * TypeError only for a malformed request (a caller bug).
 */
export async function runExecution(request: ExecutionRequest): Promise<SandboxExecution> {
  assertRequest(request);
  const runtimeProblem = sandboxRuntimeProblem();
  if (runtimeProblem !== undefined) {
    return {
      status: "host-error",
      message: runtimeProblem,
      fetchLog: [],
      elapsedMs: 0,
      diagnostics: { ending: "host-error", childNode: null, childEnvKeys: null, exit: null, stderr: "" },
    };
  }
  const cwd = await mkdtemp(join(tmpdir(), "its-alive-sandbox-"));
  try {
    return await runInChild(request, cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

type Settled =
  | { readonly kind: "result"; readonly view: unknown; readonly state: JsonValue }
  | { readonly kind: "fault"; readonly ending: SandboxEnding; readonly fault: ExecutionFault }
  | { readonly kind: "host-error"; readonly message: string };

function runInChild(request: ExecutionRequest, cwd: string): Promise<SandboxExecution> {
  const run = toRunRequest(request);
  const mode: ExecutionMode = request.mode;
  const fetchLog: SampleSlot[] = [];
  let childNode: string | null = null;
  let childEnvKeys: readonly string[] | null = null;
  let stderr = "";
  let stdoutBytes = 0;
  let pending: Buffer = Buffer.alloc(0);
  let booted = false;
  let initSent = false;
  let settled: { outcome: Settled; elapsedMs: number } | undefined;

  const started = performance.now();
  const child = spawn(process.execPath, [...SANDBOX_NODE_FLAGS, "-e", SANDBOX_CHILD_SOURCE], {
    env: {},
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  return new Promise<SandboxExecution>((resolve) => {
    const elapsed = (): number => performance.now() - started;
    /** A function, so TypeScript does not narrow `settled` across the callbacks that set it. */
    const isSettled = (): boolean => settled !== undefined;

    const settle = (outcome: Settled): void => {
      if (settled !== undefined) return;
      settled = { outcome, elapsedMs: elapsed() };
      clearTimeout(watchdog);
      child.kill("SIGKILL");
    };

    const creatureFault = (ending: SandboxEnding, kind: ExecutionFault["kind"], errorName: string, message: string, fn: CreatureFunction | null): void => {
      settle({ kind: "fault", ending, fault: { kind, message: faultMessage(errorName, message), fn } });
    };

    const watchdog = setTimeout(() => {
      creatureFault(
        "timeout",
        "execution-timeout",
        "",
        `the ${mode} Execution did not finish within ${SANDBOX_TIMEOUT_MS.toLocaleString("en-US")} ms, so the sandbox stopped it`,
        null,
      );
    }, SANDBOX_TIMEOUT_MS);

    const sendFrame = (frame: ParentFrame): void => {
      try {
        child.stdin.write(encodeFrame(frame));
      } catch (error) {
        settle({ kind: "host-error", message: `could not write to the sandbox child: ${(error as Error).message}` });
      }
    };

    const onHarness = (raw: unknown): void => {
      const message: HarnessToHostMessage | undefined = parseHarnessMessage(raw);
      if (message === undefined) {
        settle({ kind: "host-error", message: "the harness sent a malformed message" });
        return;
      }
      if (message.type === "fetch") {
        fetchLog.push(message.slot); // logged before answering (R17.5)
        const answer: FetchResponse = { type: "fetchResult", requestId: message.requestId, slot: message.slot, sample: request.samples[message.slot] };
        sendFrame({ t: "host", m: answer });
        return;
      }
      if (!isTerminalMessage(message)) return;
      if (message.type === "result") {
        if (message.mode !== mode) {
          settle({ kind: "host-error", message: `the harness answered a ${mode} request with a ${message.mode} result` });
          return;
        }
        settle({ kind: "result", view: message.blocks, state: message.state });
      } else if (message.type === "fault") {
        creatureFault("fault", message.kind, message.errorName, message.message, message.fn);
      } else {
        settle({ kind: "host-error", message: `the harness failed: ${message.message}` });
      }
    };

    const onFrame = (frame: unknown): void => {
      if (!booted) {
        if (!isBootedFrame(frame)) {
          settle({ kind: "host-error", message: "the sandbox child did not report its lock-down first" });
          return;
        }
        booted = true;
        childNode = frame.node;
        childEnvKeys = [...frame.envKeys];
        const problem = permissionProblem(frame);
        if (problem !== undefined) {
          settle({ kind: "host-error", message: problem });
          return;
        }
        initSent = true;
        sendFrame({ t: "init", source: HARNESS_SOURCE + request.creatureCode, run });
        return;
      }
      const t = typeof frame === "object" && frame !== null ? (frame as { t?: unknown }).t : undefined;
      switch (t) {
        case "harness":
          onHarness((frame as { m?: unknown }).m);
          return;
        case "compile-error": {
          const { name, message } = frame as { name?: unknown; message?: unknown };
          creatureFault("compile-error", "thrown", typeof name === "string" ? name : "SyntaxError", typeof message === "string" ? message : "the creature code does not compile", null);
          return;
        }
        case "oversize": {
          const { bytes, messageType } = frame as { bytes?: unknown; messageType?: unknown };
          creatureFault(
            "oversize",
            "contract",
            "OversizeError",
            `the creature's ${typeof messageType === "string" ? messageType : "message"} was ${String(bytes)} bytes; the sandbox carries at most ${String(SANDBOX_LIMITS.maxFrameBytes)} bytes per message`,
            null,
          );
          return;
        }
        case "forbidden-import": {
          const { specifier } = frame as { specifier?: unknown };
          const target = typeof specifier === "string" && specifier !== "" ? ` (${JSON.stringify(specifier)})` : "";
          creatureFault(
            "fault",
            "forbidden-api",
            "ForbiddenApiError",
            `import()${target} is not allowed (network); creatures use only alive.fetch and plain JavaScript`,
            null,
          );
          return;
        }
        case "child-error": {
          const { message } = frame as { message?: unknown };
          settle({ kind: "host-error", message: `the sandbox child failed: ${typeof message === "string" ? message : "(no message)"}` });
          return;
        }
        default:
          settle({ kind: "host-error", message: "the sandbox child sent an unknown frame" });
      }
    };

    child.stdout.on("data", (chunk: Buffer) => {
      if (settled !== undefined) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > SANDBOX_LIMITS.maxStdoutBytes) {
        settle({ kind: "host-error", message: `the sandbox child wrote more than ${String(SANDBOX_LIMITS.maxStdoutBytes)} bytes` });
        return;
      }
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      while (!isSettled() && pending.length >= 4) {
        const length = pending.readUInt32BE(0);
        if (length > SANDBOX_LIMITS.maxFrameBytes) {
          settle({ kind: "host-error", message: `the sandbox child announced a ${String(length)}-byte frame` });
          return;
        }
        if (pending.length < 4 + length) return;
        const payload = pending.subarray(4, 4 + length);
        pending = pending.subarray(4 + length);
        let frame: unknown;
        try {
          frame = deserialize(payload);
        } catch {
          settle({ kind: "host-error", message: "the sandbox child sent an unreadable frame" });
          return;
        }
        onFrame(frame);
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > SANDBOX_LIMITS.maxStderrBytes) stderr = stderr.slice(-SANDBOX_LIMITS.maxStderrBytes);
    });

    // EPIPE after the child died is reported through "close".
    child.stdin.on("error", () => undefined);

    child.on("error", (error) => {
      settle({ kind: "host-error", message: `the sandbox child could not start: ${error.message}` });
    });

    child.on("close", (code, signal) => {
      if (settled === undefined) {
        if (initSent) {
          const outOfMemory = /heap limit|out of memory/i.test(stderr);
          const how = signal !== null ? `signal ${signal}` : `exit code ${String(code)}`;
          creatureFault(
            "crash",
            "thrown",
            outOfMemory ? "OutOfMemoryError" : "ProcessExit",
            outOfMemory
              ? `the creature ran out of memory (the sandbox heap is 128 MB) and its process stopped (${how})`
              : `the creature's process stopped (${how}) before the ${mode} Execution finished`,
            null,
          );
        } else {
          settle({ kind: "host-error", message: `the sandbox child exited (${signal ?? String(code)}) before it was ready: ${stderr.trim().slice(-500)}` });
        }
      }
      clearTimeout(watchdog);
      const final = settled ?? { outcome: { kind: "host-error", message: "the sandbox ended without an outcome" } as Settled, elapsedMs: elapsed() };
      const { outcome, elapsedMs } = final;
      const exit = { code, signal };
      const ending: SandboxEnding = outcome.kind === "result" ? "result" : outcome.kind === "fault" ? outcome.ending : "host-error";
      const diagnostics: SandboxDiagnostics = { ending, childNode, childEnvKeys, exit, stderr };
      if (outcome.kind === "host-error") {
        resolve({ status: "host-error", message: outcome.message, fetchLog: [...fetchLog], elapsedMs, diagnostics });
        return;
      }
      const record: ExecutionRecord = {
        fetchLog: [...fetchLog],
        faults: outcome.kind === "fault" ? [outcome.fault] : [],
        elapsedMs,
        view: outcome.kind === "result" ? { value: outcome.view } : null,
      };
      resolve({ status: "ran", record, state: outcome.kind === "result" ? outcome.state : null, diagnostics });
    });
  });
}
