// The message protocol between the Harness (inside a Creature_Worker or the
// Phase 0 Node child) and its host (the Locked_Frame, or the Phase 0 sandbox
// runner's parent process). Types and fixed data only: the Harness itself
// lives in packages/frame/src/harness.ts and cannot import anything at
// runtime, so the constants it needs are serialised into its source at build
// time.
//
// One Execution is one fresh worker (R16.1, R16.7) and one run request:
//
//   host → harness   { type: "run", mode, seed, frozenNow, action?, state? }
//   harness → host   { type: "fetch", requestId, slot }        (setup only, 0..n times)
//   host → harness   { type: "fetchResult", requestId, slot, sample }
//   harness → host   exactly one terminal message: "result", "fault" or "harnessError"
//
// Modes (glossary "Execution", OD-11):
//
//   "setup"  setup(alive) → JSON check → view(state). The first Execution of
//            a Run (check 1 reads its Fetch_Log, check 3 repeats it with a
//            Second_Sample swapped in), and the first Execution of a replay.
//   "on"     on(action, state) → JSON check → view(newState). One per button,
//            always from the setup state (check 4, R30.7).
//   "view"   view(state) only, for re-drawing a known state without running
//            setup or on again.
//
// The host owns everything the Verdict_Engine trusts: the Fetch_Log (it
// records each "fetch" before answering, R17.5), the 10 s watchdog (R16.5),
// worker termination (R16.7) and the Block_Checker (R20.9, R21.1). The
// harness reports faults as data; it never decides a verdict. Everything a
// harness message carries apart from its "type" is creature-controlled data,
// so hosts validate it with `parseHarnessMessage` and check blocks with the
// Block_Checker.

import type { CreatureFunction, ErrorType, SampleSlot } from "./creature-contract.ts";
import { HARNESS_LIMITS, isCreatureFunction, isSampleSlot } from "./creature-contract.ts";
import type { JsonValue } from "./types.ts";

// ---------------------------------------------------------------------------
// Determinism (R16.6)

/**
 * The one seed and the one clock instant every Execution and every replay
 * uses. Hosts pass these in every run request. The Harness also installs them
 * before creature code loads, so nothing can observe other values.
 */
export const HARNESS_DETERMINISM = {
  /** xorshift32 seed: a non-zero unsigned 32-bit integer. */
  seed: 0x2f6b_4a1d,
  /** Epoch milliseconds returned by Date.now() and new Date(): Halloween 2026, 00:00 UTC. */
  frozenNow: Date.UTC(2026, 9, 31, 0, 0, 0),
  /** Locale used when creature code asks for the default locale. */
  locale: "en-US",
  /** Time zone used for every local-time Date method and Intl default. */
  timeZone: "UTC",
} as const;

// ---------------------------------------------------------------------------
// Forbidden globals (R16.3, R16.4)

/**
 * Every global the Harness replaces with a fault-reporting stub, grouped by
 * the reason shown in the fault message. Each stub is an accessor: reading or
 * writing the name reports a "forbidden-api" fault and throws, so even
 * `typeof fetch` is reported. The stubs are non-configurable, so creature
 * code cannot restore the original.
 *
 * This list covers every name in the Parse_Check's FORBIDDEN_GLOBALS
 * (harness-protocol.test.ts asserts that), plus engine names the static check
 * does not need to know about.
 *
 * Not stubbable as a global: dynamic `import()` is syntax. It is rejected by
 * the Parse_Check, blocked by the Frame_Policy (`script-src` allows only the
 * frame's hash, `worker-src blob:`) in the browser, and by the sandbox
 * runner's isolation in Node. In the browser the Harness also reports the
 * Frame_Policy's refusal as a "policy-violation" fault (see
 * POLICY_DIRECTIVE_RESOURCES), so a creature that catches the rejected
 * import still fails check 5; the Node child reports it as "forbidden-api".
 */
export const HARNESS_STUBBED_GLOBALS = {
  network: [
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "WebTransport",
    "EventSource",
    "importScripts",
    "Worker",
    "SharedWorker",
    "BroadcastChannel",
    "RTCPeerConnection",
    "navigator",
  ],
  "code generation": ["eval", "Function"],
  timers: ["setTimeout", "setInterval", "setImmediate", "requestAnimationFrame", "requestIdleCallback"],
  "the worker's global scope": [
    "self",
    "globalThis",
    "location",
    "postMessage",
    "close",
    "addEventListener",
    "removeEventListener",
    "dispatchEvent",
    "onmessage",
    "onmessageerror",
    "onerror",
    "onunhandledrejection",
    "onrejectionhandled",
    "indexedDB",
    "caches",
    "localStorage",
    "sessionStorage",
  ],
  "the DOM": [
    "document",
    "window",
    "parent",
    "top",
    "frames",
    "opener",
    "customElements",
    "Document",
    "Window",
    "Node",
    "Element",
    "HTMLElement",
    "Text",
    "DOMParser",
    "XMLSerializer",
  ],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/**
 * Prototype properties that lead back to a code-from-string constructor:
 * `(() => {}).constructor`, `(async () => {}).constructor` and the generator
 * equivalents. The Harness replaces `constructor` on each of these
 * prototypes with the same kind of stub.
 */
export const HARNESS_STUBBED_FUNCTION_CONSTRUCTORS = ["Function", "AsyncFunction", "GeneratorFunction", "AsyncGeneratorFunction"] as const;

// ---------------------------------------------------------------------------
// Policy violations (R18.2)

/**
 * The resource each CSP directive governs, as the word a policy-violation
 * fault names (R18.2). One table for both reporters: the Locked_Frame's
 * document listener (runtime.ts) and the Harness's listener on the
 * Creature_Worker's global, which gets it serialised into its config. Both
 * build the same message from it:
 *
 *   the Locked_Frame's policy blocked a <resource> (<scheme://host>): directive <directive>
 *
 * A directive missing from the table is a "resource".
 */
export const POLICY_DIRECTIVE_RESOURCES: Readonly<Record<string, string>> = {
  "connect-src": "network connection",
  "script-src": "script",
  "script-src-elem": "script",
  "script-src-attr": "inline event handler",
  "worker-src": "worker",
  "child-src": "worker or frame",
  "frame-src": "frame",
  "img-src": "image",
  "media-src": "media",
  "style-src": "stylesheet",
  "style-src-elem": "stylesheet",
  "style-src-attr": "inline style",
  "font-src": "font",
  "object-src": "plugin object",
  "base-uri": "base URL",
  "form-action": "form submission",
  "frame-ancestors": "embedding",
  "default-src": "resource",
  "manifest-src": "manifest",
};

/** The event a browser fires on the global whose policy refused something. */
export const POLICY_VIOLATION_EVENT = "securitypolicyviolation";

// ---------------------------------------------------------------------------
// Limits

export const HARNESS_PROTOCOL_LIMITS = {
  /** Fault messages are cut to this many UTF-16 code units (R18.5). */
  maxErrorMessageChars: HARNESS_LIMITS.maxErrorMessageChars,
  /** Error names (`TypeError`, or whatever a creature put in `name`) are cut to this. */
  maxErrorNameChars: 100,
  /**
   * State limits. A state deeper or larger than this is rejected as not
   * plain JSON. The cap protects the worker, not the contract: samples are at
   * most 1,536 bytes each, so a real state is a few hundred nodes.
   */
  maxStateDepth: 64,
  maxStateNodes: 100_000,
  /**
   * Snapshot limits for what `view` returns. Beyond them a value is replaced
   * by an unclonable marker, which the Block_Checker rejects with its path.
   * Arrays keep their length, so "too many blocks" is still reported as such.
   */
  maxSnapshotDepth: 16,
  maxSnapshotNodes: 10_000,
  maxSnapshotArrayItems: 64,
} as const;

/**
 * Key of the marker object that stands in for a value `view` returned that
 * structured clone cannot carry or that is not plain data (a function, a
 * symbol, a getter, a Date, a Promise, a value past the snapshot limits). The
 * marker's value names what was there, for the repair prompt.
 */
export const UNCLONABLE_MARKER_KEY = "@its-alive/unclonable";

// ---------------------------------------------------------------------------
// Host endpoint (how the Harness reaches its host)

/**
 * In a browser Creature_Worker the Harness builds its endpoint from the
 * worker's own `postMessage`, `addEventListener` and `setTimeout`, captured
 * before any stub is installed. Another host (the Phase 0 Node child) defines
 * a configurable global property with this key holding a
 * `HarnessHostEndpoint` before the Harness runs; the Harness takes it and
 * deletes the property, so creature code never sees it.
 */
export const HARNESS_HOST_ENDPOINT_KEY = "__itsAliveHarnessHost";

export type UncaughtKind = "error" | "unhandled-rejection";

export interface HarnessHostEndpoint {
  /** Send one message to the host. Messages are plain data. */
  readonly post: (message: HarnessToHostMessage) => void;
  /** Register the single handler for messages from the host. */
  readonly listen: (onMessage: (message: unknown) => void) => void;
  /** Register the single handler for uncaught errors and unhandled rejections. */
  readonly listenUncaught: (onUncaught: (kind: UncaughtKind, reason: unknown) => void) => void;
  /**
   * Call `callback` on a later macrotask, after the host has delivered any
   * pending uncaught-error and unhandled-rejection events. The Harness waits
   * on this before sending a result, so a late rejection is not missed.
   */
  readonly nextTask: (callback: () => void) => void;
}

// ---------------------------------------------------------------------------
// Messages

export const EXECUTION_MODES = ["setup", "on", "view"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

interface RunRequestBase {
  readonly type: "run";
  /** Must be HARNESS_DETERMINISM.seed for every real Execution (R16.6). */
  readonly seed: number;
  /** Must be HARNESS_DETERMINISM.frozenNow for every real Execution (R16.6). */
  readonly frozenNow: number;
}
export interface SetupRunRequest extends RunRequestBase {
  readonly mode: "setup";
}
export interface OnRunRequest extends RunRequestBase {
  readonly mode: "on";
  readonly action: string;
  /** The state a previous "setup" Execution returned. */
  readonly state: JsonValue;
}
export interface ViewRunRequest extends RunRequestBase {
  readonly mode: "view";
  readonly state: JsonValue;
}
export type RunRequest = SetupRunRequest | OnRunRequest | ViewRunRequest;

/** The host's answer to one `alive.fetch` request, after logging it. */
export interface FetchResponse {
  readonly type: "fetchResult";
  readonly requestId: number;
  readonly slot: SampleSlot;
  readonly sample: JsonValue;
}

export type HostToHarnessMessage = RunRequest | FetchResponse;

/** Creature code called `alive.fetch(slot)` during setup (R17.5). */
export interface FetchRequest {
  readonly type: "fetch";
  /** Unique within one Execution, counting up from 0. */
  readonly requestId: number;
  readonly slot: SampleSlot;
}

/** The Execution finished without a fault. */
export interface ExecutionResult {
  readonly type: "result";
  readonly mode: ExecutionMode;
  /**
   * A plain-data snapshot of what `view` returned, unchecked. Values that
   * cannot be carried are replaced by `{ [UNCLONABLE_MARKER_KEY]: "<what>" }`.
   * The host runs the Block_Checker on it (check 2).
   */
  readonly blocks: unknown;
  /** The state `view` was called with, proven to survive a JSON round-trip (R19.6, R19.7). */
  readonly state: JsonValue;
}

/**
 * The fault kinds the Harness reports; the frame and host add timeouts.
 * "policy-violation" comes from the Harness's `securitypolicyviolation`
 * listener on a browser Creature_Worker's global, which sees the Frame_Policy
 * refusing something the worker asked for (a dynamic `import()`), even when
 * creature code catches the refusal. The frame reports violations its own
 * document sees with the same kind (R18.2).
 */
export const HARNESS_FAULT_KINDS = ["thrown", "unhandled-rejection", "forbidden-api", "policy-violation", "state-not-json", "contract"] as const satisfies readonly ErrorType[];
export type HarnessFaultKind = (typeof HARNESS_FAULT_KINDS)[number];

/** Creature code broke a rule at runtime (R16.3, R16.4, R18.1, R19.6, R19.7). */
export interface HarnessFault {
  readonly type: "fault";
  readonly kind: HarnessFaultKind;
  /** The JavaScript error type, e.g. "TypeError", or "string" for `throw "x"` (R18.1). */
  readonly errorName: string;
  /** At most HARNESS_PROTOCOL_LIMITS.maxErrorMessageChars characters (R18.5). */
  readonly message: string;
  /** The Creature function that was running, or null before any ran (R18.1). */
  readonly fn: CreatureFunction | null;
}

/**
 * The Harness could not do its job: a host message was malformed, or a stub
 * could not be installed. Not the creature's fault; the host must treat the
 * Execution as failed and never as passed.
 */
export interface HarnessError {
  readonly type: "harnessError";
  readonly message: string;
}

export type HarnessToHostMessage = FetchRequest | ExecutionResult | HarnessFault | HarnessError;
export type HarnessTerminalMessage = ExecutionResult | HarnessFault | HarnessError;

// ---------------------------------------------------------------------------
// Host-side validation

const isFaultKind = (value: unknown): value is HarnessFaultKind => (HARNESS_FAULT_KINDS as readonly unknown[]).includes(value);
const isMode = (value: unknown): value is ExecutionMode => (EXECUTION_MODES as readonly unknown[]).includes(value);

function ownData(record: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

/** True when `value` is plain JSON (the shape structured clone gives a JSON state). */
export function isJsonValue(value: unknown, depth = 0): value is JsonValue {
  if (depth > HARNESS_PROTOCOL_LIMITS.maxStateDepth) return false;
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value !== "object") return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i) || !isJsonValue(ownData(value, String(i)), depth + 1)) return false;
    }
    return true;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) return false;
    if (!isJsonValue(descriptor.value, depth + 1)) return false;
  }
  return true;
}

/**
 * Validates one message received from a Harness. Returns the message, or
 * undefined when it is not a well-formed HarnessToHostMessage. Hosts treat an
 * undefined result as a failed Execution.
 */
export function parseHarnessMessage(value: unknown): HarnessToHostMessage | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  switch (ownData(value, "type")) {
    case "fetch": {
      const requestId = ownData(value, "requestId");
      const slot = ownData(value, "slot");
      if (!Number.isSafeInteger(requestId) || (requestId as number) < 0 || !isSampleSlot(slot)) return undefined;
      return { type: "fetch", requestId: requestId as number, slot };
    }
    case "result": {
      const mode = ownData(value, "mode");
      const state = ownData(value, "state");
      if (!isMode(mode) || !isJsonValue(state)) return undefined;
      return { type: "result", mode, blocks: ownData(value, "blocks"), state };
    }
    case "fault": {
      const kind = ownData(value, "kind");
      const errorName = ownData(value, "errorName");
      const message = ownData(value, "message");
      const fn = ownData(value, "fn");
      if (!isFaultKind(kind)) return undefined;
      if (!isBoundedString(errorName, HARNESS_PROTOCOL_LIMITS.maxErrorNameChars)) return undefined;
      if (!isBoundedString(message, HARNESS_PROTOCOL_LIMITS.maxErrorMessageChars)) return undefined;
      if (fn !== null && !isCreatureFunction(fn)) return undefined;
      return { type: "fault", kind, errorName, message, fn };
    }
    case "harnessError": {
      const message = ownData(value, "message");
      if (!isBoundedString(message, HARNESS_PROTOCOL_LIMITS.maxErrorMessageChars)) return undefined;
      return { type: "harnessError", message };
    }
    default:
      return undefined;
  }
}

/** True for the messages that end an Execution. */
export function isTerminalMessage(message: HarnessToHostMessage): message is HarnessTerminalMessage {
  return message.type !== "fetch";
}
