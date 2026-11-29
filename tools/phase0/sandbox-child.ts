// The Phase 0 sandbox child: the bootstrap that runs inside each restricted
// Node child process the sandbox runner starts (task 6.2).
//
// `sandboxChildMain` is serialised with Function.prototype.toString and
// passed to the child with `-e`, so the child reads no file at all and runs
// with `--permission` and no grants. It must therefore be self-contained:
// everything comes in through `config` (JSON) and `req` (the child's own
// `require`), as with `harnessMain` in packages/frame/src/harness.ts.
//
// What it does
// ------------
// 1. Reports a "booted" frame: the Node version, which permission scopes the
//    child holds (all must be false) and the names of its environment
//    variables (there must be none but the ones the OS injects). The parent
//    checks this before it sends any creature code, so creature code never
//    enters a child that is not locked down.
// 2. On the parent's "init" frame, creates a fresh `vm` context with code
//    generation from strings and WebAssembly compilation disabled. The
//    context holds only JavaScript intrinsics, a no-op `console` (browser
//    workers have one, so a stray console.log must not fault here and pass
//    there) and the Harness host endpoint, a configurable global
//    `__itsAliveHarnessHost` whose functions are created inside the context
//    and close over this bootstrap's bridges. The Harness takes the endpoint
//    and deletes the global before creature code runs. No Node global
//    (`process`, `require`, `module`, `Buffer`, `setImmediate`, `fetch`,
//    `WebSocket`) exists in the context, so there is nothing to shadow.
// 3. Compiles Harness + Creature_Code as one classic script, the same shape
//    as the Locked_Frame's Blob, runs it in the context, then hands the run
//    request to the Harness's message handler. Dynamic `import()`, which no
//    Harness stub can reach because it is syntax, is refused by the script's
//    `importModuleDynamically` callback, which first reports it to the
//    parent as a "forbidden-import" frame (a forbidden-api fault), so a
//    creature that catches the rejection is still caught (task 6.4).
// 4. Forwards every Harness message to the parent and every parent
//    "host" frame (fetch answers) to the Harness. Values cross into the
//    context through the context's own JSON.parse, captured before any
//    context code ran, so creature code only ever holds context-realm
//    objects and never an object whose `constructor` leads back to this
//    realm.
// 5. Routes uncaught errors and unhandled rejections (process events, shared
//    by the vm context's microtask queue) to the Harness, which reports them
//    as faults.
//
// Wire format (both directions): frames of a 4-byte big-endian length and a
// `v8.serialize` payload. v8 serialisation is structured clone, what a
// browser worker's postMessage uses, so `blocks` keeps `undefined`, BigInt,
// NaN and array holes exactly as the frame would see them. The child
// refuses to send a frame over `maxFrameBytes`; the parent enforces the same
// cap on the length header before it buffers a payload.

/** Everything `sandboxChildMain` needs, as JSON. */
export interface SandboxChildConfig {
  readonly hostEndpointKey: string;
  /** Largest frame the child sends; a larger Harness message becomes an "oversize" frame. */
  readonly maxFrameBytes: number;
  /** Largest frame the child accepts from the parent. */
  readonly maxInboundFrameBytes: number;
  /** File name shown in creature stack traces and syntax errors. */
  readonly filename: string;
  /** Permission scopes the child reports on, all of which must be denied. */
  readonly permissionScopes: readonly string[];
}

/** Frames the child sends to the parent. */
export type ChildFrame =
  | {
      readonly t: "booted";
      readonly node: string;
      /** Scope → whether the child holds it (`process.permission.has`), or null when the check itself failed. */
      readonly permissions: Readonly<Record<string, boolean | null>>;
      readonly envKeys: readonly string[];
    }
  | { readonly t: "harness"; readonly m: unknown }
  | { readonly t: "compile-error"; readonly name: string; readonly message: string }
  | { readonly t: "oversize"; readonly bytes: number; readonly messageType: string }
  /** Creature code evaluated `import()`; sent before the import is refused, so it is the Execution's first fault. */
  | { readonly t: "forbidden-import"; readonly specifier: string }
  | { readonly t: "child-error"; readonly message: string };

/** Frames the parent sends to the child. */
export type ParentFrame = { readonly t: "init"; readonly source: string; readonly run: unknown } | { readonly t: "host"; readonly m: unknown };

import type * as NodeV8 from "node:v8";
import type * as NodeVm from "node:vm";

type Require = (id: string) => unknown;

export function sandboxChildMain(config: SandboxChildConfig, req: Require): void {
  "use strict";

  const v8 = req("node:v8") as typeof NodeV8;
  const vm = req("node:vm") as typeof NodeVm;
  const proc = process;
  const BufferCtor = Buffer;
  const nextMacrotask = setImmediate;

  /** Reads a string data property (own or one prototype up) without running getters; "" otherwise. */
  const errorText = (value: unknown, key: string): string => {
    if (typeof value !== "object" || value === null) return key === "name" ? typeof value : String(value);
    const descriptor = Object.getOwnPropertyDescriptor(value, key) ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(value) ?? {}, key);
    return descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "string" ? descriptor.value : "";
  };

  // ---- Output frames ------------------------------------------------------

  function writeFrame(payload: Uint8Array): void {
    const header = BufferCtor.alloc(4);
    header.writeUInt32BE(payload.length, 0);
    proc.stdout.write(BufferCtor.concat([header, payload]));
  }

  function send(frame: ChildFrame): void {
    let payload: Uint8Array;
    try {
      payload = v8.serialize(frame);
    } catch (error) {
      payload = v8.serialize({ t: "child-error", message: `a frame could not be serialised: ${errorText(error, "message")}` });
    }
    if (payload.length > config.maxFrameBytes) {
      const messageType = frame.t === "harness" ? errorText(frame.m, "type") : frame.t;
      payload = v8.serialize({ t: "oversize", bytes: payload.length, messageType });
    }
    writeFrame(payload);
  }

  proc.stdout.on("error", () => {
    proc.exit(0);
  });

  // ---- 1. Self-report ------------------------------------------------------

  const permissions: Record<string, boolean | null> = {};
  for (const scope of config.permissionScopes) {
    try {
      permissions[scope] = proc.permission.has(scope);
    } catch {
      permissions[scope] = null;
    }
  }
  send({ t: "booted", node: proc.versions.node, permissions, envKeys: Object.keys(proc.env) });

  // ---- 2–5. The Execution ---------------------------------------------------

  let initialised = false;
  let onHarnessMessage: ((message: unknown) => void) | undefined;
  let onHarnessUncaught: ((kind: "error" | "unhandled-rejection", reason: unknown) => void) | undefined;
  let toContext: (value: unknown) => unknown = () => undefined;

  function uncaught(kind: "error" | "unhandled-rejection", reason: unknown): void {
    if (onHarnessUncaught === undefined) {
      send({ t: "child-error", message: `an uncaught ${kind} arrived before the harness listened: ${errorText(reason, "message")}` });
      return;
    }
    try {
      onHarnessUncaught(kind, reason);
    } catch (error) {
      send({ t: "child-error", message: `the harness failed on an uncaught ${kind}: ${errorText(error, "message")}` });
    }
  }
  proc.on("uncaughtException", (error) => {
    uncaught("error", error);
  });
  proc.on("unhandledRejection", (reason) => {
    uncaught("unhandled-rejection", reason);
  });

  const CONSOLE_SOURCE = `(() => {
    "use strict";
    const quiet = function () {};
    const console = {};
    for (const name of ["log", "info", "warn", "error", "debug", "trace", "dir", "table", "group", "groupEnd", "time", "timeEnd", "count", "assert"]) {
      Object.defineProperty(console, name, { value: quiet, enumerable: true });
    }
    Object.freeze(quiet);
    Object.defineProperty(globalThis, "console", { value: Object.freeze(console), writable: false, enumerable: false, configurable: false });
  })();`;

  const ENDPOINT_SOURCE = `(function (key, post, listen, listenUncaught, nextTask) {
    "use strict";
    const endpoint = Object.freeze({
      post(message) { post(message); },
      listen(handler) { listen(handler); },
      listenUncaught(handler) { listenUncaught(handler); },
      nextTask(callback) { nextTask(callback); },
    });
    Object.defineProperty(globalThis, key, { value: endpoint, writable: false, enumerable: false, configurable: true });
  })`;

  function init(source: unknown, run: unknown): void {
    if (initialised) {
      send({ t: "child-error", message: "a second init frame arrived; one Execution runs per child" });
      return;
    }
    initialised = true;
    if (typeof source !== "string") {
      send({ t: "child-error", message: "the init frame has no source" });
      return;
    }

    const context = vm.createContext({}, { name: "creature", codeGeneration: { strings: false, wasm: false } });
    const contextParse = vm.runInContext("JSON.parse", context) as (text: string) => unknown;
    toContext = (value) => contextParse(JSON.stringify(value));
    vm.runInContext(CONSOLE_SOURCE, context);
    const install = vm.runInContext(ENDPOINT_SOURCE, context) as (key: string, ...bridges: ((value: never) => void)[]) => void;
    install(
      config.hostEndpointKey,
      (message: unknown) => {
        send({ t: "harness", m: message });
      },
      (handler: (message: unknown) => void) => {
        onHarnessMessage = handler;
      },
      (handler: (kind: "error" | "unhandled-rejection", reason: unknown) => void) => {
        onHarnessUncaught = handler;
      },
      (callback: () => void) => {
        nextMacrotask(callback);
      },
    );

    // Dynamic import() is syntax, so the Harness cannot stub it. Without a
    // callback, Node rejects it with ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING,
    // which creature code can catch and carry on: no fault at all, and the
    // rejection is an error object from this bootstrap's realm. The callback
    // reports the attempt to the parent first (a forbidden-api fault, as the
    // stubs report fetch) and then refuses it with an error made in the
    // creature's own realm, by a factory captured before creature code ran.
    const refuseImport = vm.runInContext("((E) => (message) => new E(message))(TypeError)", context) as (message: string) => unknown;
    const importModuleDynamically = (specifier: string): never => {
      send({ t: "forbidden-import", specifier: typeof specifier === "string" ? specifier.slice(0, 200) : "" });
      // The value thrown is the creature realm's own TypeError.
      throw refuseImport("import() is not allowed (network); creatures use only alive.fetch and plain JavaScript");
    };

    let script: NodeVm.Script;
    try {
      script = new vm.Script(source, { filename: config.filename, importModuleDynamically });
    } catch (error) {
      send({ t: "compile-error", name: errorText(error, "name") || "SyntaxError", message: errorText(error, "message") });
      return;
    }
    try {
      script.runInContext(context, { displayErrors: false });
    } catch (error) {
      // A creature top-level throw: the Harness listens by now and keeps the
      // fault until the run request arrives, as a worker's error event would.
      uncaught("error", error);
    }
    deliver(run);
  }

  function deliver(message: unknown): void {
    if (onHarnessMessage === undefined) {
      send({ t: "child-error", message: "the harness registered no message handler" });
      return;
    }
    let inContext: unknown;
    try {
      inContext = toContext(message);
    } catch (error) {
      send({ t: "child-error", message: `a host message could not be copied into the creature's context: ${errorText(error, "message")}` });
      return;
    }
    onHarnessMessage(inContext);
  }

  // ---- Input frames --------------------------------------------------------

  let pending: Buffer = BufferCtor.alloc(0);
  function onFrame(frame: unknown): void {
    if (typeof frame !== "object" || frame === null) {
      send({ t: "child-error", message: "the parent sent a frame that is not an object" });
      return;
    }
    const { t } = frame as { t?: unknown };
    if (t === "init") init((frame as { source?: unknown }).source, (frame as { run?: unknown }).run);
    else if (t === "host" && initialised) deliver((frame as { m?: unknown }).m);
    else send({ t: "child-error", message: `unexpected parent frame ${String(t)}` });
  }
  proc.stdin.on("data", (chunk: Buffer) => {
    pending = pending.length === 0 ? chunk : BufferCtor.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = pending.readUInt32BE(0);
      if (length > config.maxInboundFrameBytes) {
        send({ t: "child-error", message: `the parent sent a ${String(length)}-byte frame` });
        proc.exit(1);
      }
      if (pending.length < 4 + length) break;
      const payload = pending.subarray(4, 4 + length);
      pending = pending.subarray(4 + length);
      let frame: unknown;
      try {
        frame = v8.deserialize(payload);
      } catch (error) {
        send({ t: "child-error", message: `a parent frame could not be read: ${errorText(error, "message")}` });
        continue;
      }
      onFrame(frame);
    }
  });
  proc.stdin.on("end", () => {
    proc.exit(0);
  });
}
