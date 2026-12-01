// The Harness: the fixed source that runs before Creature_Code in every
// Creature_Worker (R16.1) and in every Phase 0 Node child (task 6.2).
//
// How it is built
// ---------------
// `harnessMain` is written once, as ordinary type-checked TypeScript, and
// serialised with Function.prototype.toString into HARNESS_SOURCE:
//
//   ;(<harnessMain source>)(<HARNESS_CONFIG as JSON>, <creature lookup>);\n
//
// The Locked_Frame puts HARNESS_SOURCE in front of the Creature_Code in one
// Blob; the Node sandbox runner puts the same string in front of the same
// code. `harnessMain` must therefore be self-contained: it may not reference
// anything from this module's scope (imports, constants, helpers), because
// none of that exists where the string runs. Everything it needs comes in
// through `config` (JSON) or is a JavaScript intrinsic. harness.test.ts
// evaluates HARNESS_SOURCE in a fresh `vm` context with no module scope, so a
// stray outside reference fails the tests with a ReferenceError.
//
// The serialised text is whatever the toolchain produced for `harnessMain`
// (Node type stripping, Vite's transform, a minifier); every host builds it
// from the same function, so the behaviour is identical. The frame's CSP hash
// is computed from the frame build's own output (R15.4).
//
// The creature lookup is the only source text written as a string: a
// function that names `meta`, `setup`, `view` and `on` as free identifiers, so
// they resolve to the creature's top-level declarations when it is called, after
// the creature code has run.
//
// The creature code is a classic sloppy-mode script, as the Parse_Check
// assumes. "use strict" sits inside `harnessMain`'s body, so it applies to the
// Harness only and never to the creature.
//
// What the Harness does, before creature code loads
// --------------------------------------------------
// 1. Captures every intrinsic it uses after creature code has run, so
//    creature code that patches Object, Array, JSON, String or Promise
//    prototypes cannot change how the Harness checks or reports.
// 2. Finds its host endpoint (HARNESS_HOST_ENDPOINT_KEY, or the worker's own
//    postMessage/addEventListener/setTimeout), captures it and hides it.
// 3. Pins determinism (R16.6): seeded xorshift32 Math.random; a Date whose
//    no-argument forms return the frozen instant; local-time Date methods and
//    local-time string parsing behave as UTC; Intl and toLocale* default to
//    en-US and UTC; Intl.DateTimeFormat#format() with no date formats the
//    frozen instant; Temporal.Now (where present) reads the frozen instant in
//    UTC; performance.now() is 0; crypto.getRandomValues/randomUUID draw from
//    the seeded generator. Results then match across visitors whose machines
//    use other time zones and locales, which check 6 and the Gallery need.
// 4. Replaces every name in HARNESS_STUBBED_GLOBALS, on the global object and
//    anywhere on its prototype chain, with a non-configurable accessor that
//    reports a "forbidden-api" fault and throws (R16.3, R16.4). The
//    `constructor` of Function.prototype and of the async, generator and
//    async-generator function prototypes gets the same stub, so
//    `(() => {}).constructor("...")` is reported too. If any stub or pin
//    cannot be installed the Harness fails closed with a "harnessError".
// 5. In a browser worker, listens for `securitypolicyviolation` on the
//    worker's own global (captured addEventListener; creature code cannot
//    reach, remove or pre-empt the listener) and reports each one as a
//    "policy-violation" fault naming the directive and the blocked resource
//    type, with the message the frame builds for its own document (R18.2).
//    The Frame_Policy refuses a dynamic `import()` (syntax, so no stub can
//    reach it) with this event on the worker's global, which the frame's
//    document never sees; a creature that catches the rejection still fails
//    check 5. A Node host has no such event: the Phase 0 child reports
//    `import()` itself (sandbox-child.ts).
//
// One Execution (see harness-protocol.ts for the message protocol)
// -----------------------------------------------------------------
//   setup:  setup(alive) → JSON round-trip check → view(copy of state)
//   on:     on(action, copy of state) → JSON round-trip check → view(copy)
//   view:   view(copy of state)
// then the Harness waits two host macrotasks, so a late unhandled rejection
// is still reported, and sends exactly one terminal message. `alive.fetch` is
// available only while setup runs; each call is forwarded to the host, which
// logs it before answering. The first fault ends the Execution: it is the
// only terminal message, and everything after it is ignored. Errors thrown by
// creature functions are caught around each call, so the real type and
// message reach the Page even in engines that report only "Script error." to
// the worker's owner (R18.1). Messages are cut to 2,000 characters (R18.5)
// and read from own data properties only, so a hostile getter or toString is
// never invoked by the Harness.
//
// The 10 s watchdog and worker termination stay in the host (R16.5, R16.7).

/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/prefer-for-of --
   The Harness captures prototype methods unbound and calls them through the
   captured Reflect.apply, and walks arrays with index loops, because creature
   code can replace Array.prototype[Symbol.iterator] and any method. */

import type {
  ExecutionMode,
  HarnessFaultKind,
  HarnessHostEndpoint,
  HarnessToHostMessage,
  RunRequest,
  UncaughtKind,
} from "@its-alive/shared/harness-protocol";
import {
  HARNESS_DETERMINISM,
  HARNESS_HOST_ENDPOINT_KEY,
  HARNESS_PROTOCOL_LIMITS,
  HARNESS_STUBBED_FUNCTION_CONSTRUCTORS,
  HARNESS_STUBBED_GLOBALS,
  POLICY_DIRECTIVE_RESOURCES,
  POLICY_VIOLATION_EVENT,
  UNCLONABLE_MARKER_KEY,
} from "@its-alive/shared/harness-protocol";
import type { CreatureFunction, CreatureName, JsonValue } from "@its-alive/shared";

/** Everything `harnessMain` needs, as JSON. */
export interface HarnessConfig {
  readonly seed: number;
  readonly frozenNow: number;
  readonly locale: string;
  readonly timeZone: string;
  readonly hostEndpointKey: string;
  /** [global name, reason shown in the fault message]. */
  readonly stubbedGlobals: readonly (readonly [string, string])[];
  readonly functionConstructors: readonly string[];
  readonly unclonableKey: string;
  /** The browser event a refused request fires on the worker's global, and the resource word for each directive (R18.2). */
  readonly policyViolationEvent: string;
  readonly policyResources: Readonly<Record<string, string>>;
  readonly limits: typeof HARNESS_PROTOCOL_LIMITS;
}

/** Resolves a creature top-level name at call time; throws when it is not declared. */
export type CreatureLookup = (name: CreatureName) => unknown;

export const HARNESS_CONFIG: HarnessConfig = {
  seed: HARNESS_DETERMINISM.seed,
  frozenNow: HARNESS_DETERMINISM.frozenNow,
  locale: HARNESS_DETERMINISM.locale,
  timeZone: HARNESS_DETERMINISM.timeZone,
  hostEndpointKey: HARNESS_HOST_ENDPOINT_KEY,
  stubbedGlobals: Object.entries(HARNESS_STUBBED_GLOBALS).flatMap(([reason, names]) => names.map((name) => [name, reason] as const)),
  functionConstructors: HARNESS_STUBBED_FUNCTION_CONSTRUCTORS,
  unclonableKey: UNCLONABLE_MARKER_KEY,
  policyViolationEvent: POLICY_VIOLATION_EVENT,
  policyResources: POLICY_DIRECTIVE_RESOURCES,
  limits: HARNESS_PROTOCOL_LIMITS,
};

/**
 * The creature lookup, as source. Each name is a free identifier, resolved in
 * the global scope when the function is called, which is after the creature
 * code has run. An undeclared name throws a ReferenceError; `meta` in its
 * temporal dead zone throws too. The Harness turns both into a "contract" fault.
 */
const CREATURE_LOOKUP_SOURCE =
  'function (name) { switch (name) { case "meta": return meta; case "setup": return setup; case "view": return view; case "on": return on; default: return undefined; } }';

/** Builds the Harness source: one statement, ending in a newline, to go in front of Creature_Code. */
export function buildHarnessSource(config: HarnessConfig = HARNESS_CONFIG): string {
  return `;(${harnessMain.toString()})(${JSON.stringify(config)}, ${CREATURE_LOOKUP_SOURCE});\n`;
}

/** The Harness source shared by the Locked_Frame and the Phase 0 sandbox runner. */
export const HARNESS_SOURCE: string = buildHarnessSource();

// ---------------------------------------------------------------------------
// The Harness itself. Self-contained: see the header.

type AnyFunction = (...args: never[]) => unknown;
type Dict = Record<PropertyKey, unknown>;

export function harnessMain(config: HarnessConfig, lookup: CreatureLookup): void {
  "use strict";

  // ---- 1. Intrinsics, captured before creature code can touch them --------

  const G = globalThis as unknown as Dict;
  const ObjectProto: object = Object.prototype;
  const FunctionProto: object = Function.prototype;
  const ArrayProto: object = Array.prototype;
  const defineProperty = Object.defineProperty;
  const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const getPrototypeOf = Object.getPrototypeOf as (value: object) => object | null;
  const freeze = Object.freeze;
  const createObject = Object.create as (proto: object | null) => Dict;
  const hasOwn = Object.hasOwn;
  const objectIs = Object.is;
  const reflectApply = Reflect.apply;
  const reflectConstruct = Reflect.construct;
  const ownKeys = Reflect.ownKeys;
  const isArray = Array.isArray;
  const isFiniteNumber = Number.isFinite;
  const isSafeInteger = Number.isSafeInteger;
  const mathFloor = Math.floor;
  const mathTrunc = Math.trunc;
  const mathMin = Math.min;
  const StringCtor = String;
  const NumberCtor = Number;
  const ErrorCtor = Error;
  const TypeErrorCtor = TypeError;
  const RangeErrorCtor = RangeError;
  const PromiseCtor = Promise;
  const promiseReject = Promise.reject.bind(Promise) as (reason: unknown) => Promise<never>;
  const jsonStringify = JSON.stringify as (value: unknown) => string | undefined;
  const stringSlice = String.prototype.slice;
  const stringCharCodeAt = String.prototype.charCodeAt;
  const regExpExec = RegExp.prototype.exec;
  const numberToString = Number.prototype.toString;
  const RealDate = Date;
  const realDateProto = Date.prototype as unknown as Dict;
  const dateUTC = Date.UTC as (...args: unknown[]) => number;
  const dateParse = Date.parse;
  const dateGetTime = Date.prototype.getTime;
  const dateGetTimezoneOffset = Date.prototype.getTimezoneOffset;
  const dateSetTime = Date.prototype.setTime;
  const dateSetUTCFullYear = Date.prototype.setUTCFullYear;
  const dateGetUTCFullYear = Date.prototype.getUTCFullYear;
  const dateGetUTCMonth = Date.prototype.getUTCMonth;
  const dateGetUTCDate = Date.prototype.getUTCDate;
  const dateGetUTCDay = Date.prototype.getUTCDay;
  const dateGetUTCHours = Date.prototype.getUTCHours;
  const dateGetUTCMinutes = Date.prototype.getUTCMinutes;
  const dateGetUTCSeconds = Date.prototype.getUTCSeconds;
  const mapSizeGetter = getOwnPropertyDescriptor(Map.prototype, "size")?.get;
  const setSizeGetter = getOwnPropertyDescriptor(Set.prototype, "size")?.get;
  const TypedArrayProto = getPrototypeOf(Uint8Array.prototype) ?? ObjectProto;
  const typedArrayTagGetter = getOwnPropertyDescriptor(TypedArrayProto, Symbol.toStringTag)?.get;
  const typedArrayBufferGetter = getOwnPropertyDescriptor(TypedArrayProto, "buffer")?.get;
  const typedArrayByteOffsetGetter = getOwnPropertyDescriptor(TypedArrayProto, "byteOffset")?.get;
  const typedArrayByteLengthGetter = getOwnPropertyDescriptor(TypedArrayProto, "byteLength")?.get;
  const Uint8ArrayCtor = Uint8Array;
  const limits = config.limits;

  /** Calls `fn` with an explicit receiver through the captured Reflect.apply. */
  function call(fn: unknown, receiver: unknown, args: readonly unknown[]): unknown {
    return reflectApply(fn as AnyFunction, receiver, args as never[]);
  }

  function slice(text: string, start: number, end?: number): string {
    return call(stringSlice, text, end === undefined ? [start] : [start, end]) as string;
  }

  /** Cuts `text` to at most `max` UTF-16 code units, never splitting a surrogate pair. */
  function clip(text: string, max: number): string {
    if (text.length <= max) return text;
    let cut = slice(text, 0, max);
    const last = call(stringCharCodeAt, cut, [max - 1]) as number;
    if (last >= 0xd800 && last <= 0xdbff) cut = slice(cut, 0, max - 1);
    return cut;
  }

  function quote(text: string): string {
    return jsonStringify(text) ?? '""';
  }

  /** Defines an own data property; immune to setters on prototypes. */
  function put(target: object, key: PropertyKey, value: unknown): void {
    defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
  }

  /** Reads an own data property without running getters, or undefined. */
  function ownData(target: object, key: PropertyKey): unknown {
    const descriptor = getOwnPropertyDescriptor(target, key);
    return descriptor !== undefined && hasOwn(descriptor, "value") ? descriptor.value : undefined;
  }

  // ---- 2. The host endpoint ----------------------------------------------

  let setupProblem: string | undefined;
  function problem(message: string): void {
    setupProblem ??= message;
  }

  type Post = (message: HarnessToHostMessage) => void;
  let post: Post | undefined;
  let listen: ((onMessage: (message: unknown) => void) => void) | undefined;
  let listenUncaught: ((onUncaught: (kind: UncaughtKind, reason: unknown) => void) => void) | undefined;
  let nextTask: ((callback: () => void) => void) | undefined;
  /** Browser workers only: the Frame_Policy refused something this worker asked for. Node hosts have no such event. */
  let listenViolations: ((onViolation: (effectiveDirective: string, violatedDirective: string, blockedURI: string) => void) => void) | undefined;
  const hostDescriptor = getOwnPropertyDescriptor(G, config.hostEndpointKey);
  if (hostDescriptor !== undefined) {
    // A non-browser host (the Phase 0 Node child) handed over its endpoint.
    const endpoint: unknown = hostDescriptor.value;
    if (!reflectDelete(G, config.hostEndpointKey)) problem(`could not hide the host endpoint ${config.hostEndpointKey}`);
    if (typeof endpoint === "object" && endpoint !== null) {
      const fields = endpoint as Partial<HarnessHostEndpoint>;
      const p = fields.post;
      const l = fields.listen;
      const u = fields.listenUncaught;
      const n = fields.nextTask;
      if (typeof p === "function" && typeof l === "function" && typeof u === "function" && typeof n === "function") {
        post = (message) => {
          call(p, endpoint, [message]);
        };
        listen = (handler) => {
          call(l, endpoint, [handler]);
        };
        listenUncaught = (handler) => {
          call(u, endpoint, [handler]);
        };
        nextTask = (callback) => {
          call(n, endpoint, [callback]);
        };
      }
    }
  } else {
    // A browser dedicated worker: the worker's own channel and timer.
    const workerPost = G.postMessage;
    const workerListen = G.addEventListener;
    const workerSetTimeout = G.setTimeout;
    if (typeof workerPost === "function" && typeof workerListen === "function" && typeof workerSetTimeout === "function") {
      const getter = (ctorName: string, field: string): ((event: unknown) => unknown) => {
        const ctor = G[ctorName];
        const proto = typeof ctor === "function" ? (ctor as { prototype?: unknown }).prototype : undefined;
        const get = typeof proto === "object" && proto !== null ? getOwnPropertyDescriptor(proto, field)?.get : undefined;
        return (event) => {
          if (get !== undefined) return call(get, event, []);
          return typeof event === "object" && event !== null ? ownData(event, field) : undefined;
        };
      };
      const readData = getter("MessageEvent", "data");
      const readError = getter("ErrorEvent", "error");
      const readErrorMessage = getter("ErrorEvent", "message");
      const readReason = getter("PromiseRejectionEvent", "reason");
      const eventCtor = G.Event;
      const eventProto = typeof eventCtor === "function" ? (eventCtor as { prototype?: unknown }).prototype : undefined;
      const preventDefault = typeof eventProto === "object" && eventProto !== null ? ownData(eventProto, "preventDefault") : undefined;
      const prevent = (event: unknown): void => {
        if (typeof preventDefault === "function") call(preventDefault, event, []);
        else if (typeof event === "object" && event !== null) {
          const own = ownData(event, "preventDefault");
          if (typeof own === "function") call(own, event, []);
        }
      };
      post = (message) => {
        call(workerPost, G, [message]);
      };
      listen = (handler) => {
        call(workerListen, G, [
          "message",
          (event: unknown) => {
            handler(readData(event));
          },
        ]);
      };
      listenUncaught = (handler) => {
        call(workerListen, G, [
          "error",
          (event: unknown) => {
            prevent(event);
            const error = readError(event);
            handler("error", error ?? readErrorMessage(event));
          },
        ]);
        call(workerListen, G, [
          "unhandledrejection",
          (event: unknown) => {
            prevent(event);
            handler("unhandled-rejection", readReason(event));
          },
        ]);
      };
      nextTask = (callback) => {
        call(workerSetTimeout, G, [callback, 0]);
      };
      // The fields are read through SecurityPolicyViolationEvent's own
      // getters, captured now, so creature code cannot change what is read.
      const readEffectiveDirective = getter("SecurityPolicyViolationEvent", "effectiveDirective");
      const readViolatedDirective = getter("SecurityPolicyViolationEvent", "violatedDirective");
      const readBlockedURI = getter("SecurityPolicyViolationEvent", "blockedURI");
      const field = (read: (event: unknown) => unknown, event: unknown): string => {
        try {
          const value = read(event);
          return typeof value === "string" ? value : "";
        } catch {
          return "";
        }
      };
      listenViolations = (handler) => {
        call(workerListen, G, [
          config.policyViolationEvent,
          (event: unknown) => {
            handler(field(readEffectiveDirective, event), field(readViolatedDirective, event), field(readBlockedURI, event));
          },
        ]);
      };
    }
  }

  function reflectDelete(target: object, key: PropertyKey): boolean {
    try {
      return Reflect.deleteProperty(target, key);
    } catch {
      return false;
    }
  }

  // With no way to talk to the host there is nothing to report to. The host's
  // watchdog ends the Execution; creature code still meets every stub below.
  if (post === undefined || listen === undefined || listenUncaught === undefined || nextTask === undefined) {
    problem("no host endpoint: neither a host-provided endpoint nor the worker's postMessage/addEventListener/setTimeout");
  }

  // ---- Terminal state and fault reporting --------------------------------

  let started = false;
  let terminal: HarnessToHostMessage | undefined;
  let currentFn: CreatureFunction | null = null;
  let setupRunning = false;

  /** True once a terminal message exists; a function, so awaits do not narrow it away. */
  function over(): boolean {
    return terminal !== undefined;
  }

  function send(message: HarnessToHostMessage): void {
    if (post === undefined) return;
    try {
      post(message);
    } catch {
      // The channel is gone; the host's watchdog ends the Execution.
    }
  }

  function finish(message: HarnessToHostMessage): void {
    if (over()) return;
    terminal = message;
    if (started) send(message);
  }

  function fault(kind: HarnessFaultKind, errorName: string, message: string): void {
    finish({
      type: "fault",
      kind,
      errorName: clip(errorName, limits.maxErrorNameChars),
      message: clip(message, limits.maxErrorMessageChars),
      fn: currentFn,
    });
  }

  function harnessError(message: string): void {
    finish({ type: "harnessError", message: clip(message, limits.maxErrorMessageChars) });
  }

  /** Reads a string-valued data property along the prototype chain, never running a getter. */
  function readDataString(value: object, key: string): string | undefined {
    let target: object | null = value;
    for (let depth = 0; target !== null && depth < 32; depth++) {
      const descriptor = getOwnPropertyDescriptor(target, key);
      if (descriptor !== undefined) {
        if (!hasOwn(descriptor, "value")) return undefined;
        const found: unknown = descriptor.value;
        return typeof found === "string" ? found : undefined;
      }
      target = getPrototypeOf(target);
    }
    return undefined;
  }

  /** Error type and message of any thrown value, without running creature code. */
  function describeThrown(value: unknown): { errorName: string; message: string } {
    try {
      if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number" || typeof value === "bigint") {
        return { errorName: value === null ? "null" : typeof value, message: StringCtor(value) };
      }
      if (typeof value === "string") return { errorName: "string", message: value };
      if (typeof value === "symbol") return { errorName: "symbol", message: "a symbol was thrown" };
      const name = readDataString(value, "name");
      const message = readDataString(value, "message");
      return {
        errorName: name !== undefined && name !== "" ? name : typeof value === "function" ? "function" : "object",
        message: message ?? "(the thrown value has no message)",
      };
    } catch {
      return { errorName: "unknown", message: "(the thrown value could not be read)" };
    }
  }

  function thrown(value: unknown): void {
    const { errorName, message } = describeThrown(value);
    fault("thrown", errorName, message);
  }

  /** Reports a forbidden-API use and returns the error the stub throws. */
  function forbidden(name: string, reason: string): Error {
    const message = `${name} is not allowed (${reason}); creatures use only alive.fetch and plain JavaScript`;
    fault("forbidden-api", "ForbiddenApiError", message);
    return new ErrorCtor(message);
  }

  // The same message runtime.ts's describePolicyViolation builds for the
  // frame's own document, from the same directive table (R18.2).
  const BLOCKED_SCHEME = /^([a-z][a-z0-9+.-]*):(\/\/([^/?#]*))?/i;
  function blockedOrigin(blockedURI: string): string {
    if (blockedURI === "") return "an unnamed resource";
    const match = call(regExpExec, BLOCKED_SCHEME, [blockedURI]) as object | null;
    if (match === null) return slice(blockedURI, 0, 40);
    const scheme = ownData(match, 1);
    const host = ownData(match, 3);
    const schemeText = typeof scheme === "string" ? scheme : "";
    return typeof host !== "string" || host === "" ? `${schemeText}:` : `${schemeText}://${host}`;
  }

  function policyViolation(effectiveDirective: string, violatedDirective: string, blockedURI: string): void {
    let directive = effectiveDirective;
    if (directive === "") {
      let end = 0;
      while (end < violatedDirective.length && (call(stringCharCodeAt, violatedDirective, [end]) as number) !== 32) end++;
      directive = slice(violatedDirective, 0, end);
    }
    const resource = ownData(config.policyResources, directive);
    const resourceType = typeof resource === "string" ? resource : "resource";
    fault(
      "policy-violation",
      "SecurityPolicyViolation",
      `the Locked_Frame's policy blocked a ${resourceType} (${blockedOrigin(blockedURI)}): directive ${directive === "" ? "(unnamed)" : directive}`,
    );
  }

  // ---- 3. Determinism (R16.6) --------------------------------------------

  let prngState = config.seed >>> 0 || 1;
  let now = config.frozenNow;

  /** Defines a frozen, non-configurable data property; records a problem on failure. */
  function lock(target: object, key: PropertyKey, value: unknown): void {
    if (typeof value === "function" || (typeof value === "object" && value !== null)) freeze(value);
    try {
      defineProperty(target, key, { value, writable: false, enumerable: false, configurable: false });
    } catch {
      problem(`could not pin ${StringCtor(key)}`);
    }
  }

  function nextRandom(): number {
    let x = prngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    prngState = x >>> 0;
    return prngState / 4294967296;
  }

  lock(Math, "random", function random(): number {
    return nextRandom();
  });

  // Date: frozen instant for the no-argument forms; local time is UTC.
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n: number, width: number): string => {
    let text = call(numberToString, n, [10]) as string;
    while (text.length < width) text = `0${text}`;
    return text;
  };
  const timeValue = (date: unknown): number => call(dateGetTime, date, []) as number;
  const utc = (fn: unknown, date: unknown): number => call(fn, date, []) as number;
  function dateString(date: unknown): string {
    const year = utc(dateGetUTCFullYear, date);
    const yearText = year < 0 ? `-${pad(-year, 6)}` : pad(year, 4);
    return `${DAYS[utc(dateGetUTCDay, date)] ?? ""} ${MONTHS[utc(dateGetUTCMonth, date)] ?? ""} ${pad(utc(dateGetUTCDate, date), 2)} ${yearText}`;
  }
  function timeString(date: unknown): string {
    return `${pad(utc(dateGetUTCHours, date), 2)}:${pad(utc(dateGetUTCMinutes, date), 2)}:${pad(utc(dateGetUTCSeconds, date), 2)} GMT+0000 (Coordinated Universal Time)`;
  }
  const isNaNNumber = (n: number): boolean => n !== n;

  // A date string with an explicit zone (Z, an offset, GMT/UTC/UT or a US
  // zone name) or an ISO date-only form is absolute. Anything else is parsed
  // by the engine as local time, so it is shifted back by the real local
  // offset, which reads it as UTC.
  const EXPLICIT_ZONE = /(?:^|[^A-Za-z])(?:Z|UTC|UT|GMT|[ECMP][SD]T)(?:[^A-Za-z]|$)|[+-]\d{2}:?\d{2}\s*(?:\([^)]*\))?\s*$/i;
  const ISO_DATE_ONLY = /^(?:[+-]\d{6}|\d{4})(?:-\d{2}(?:-\d{2})?)?$/;
  function parseAsUtc(text: string): number {
    const parsed = call(dateParse, RealDate, [text]) as number;
    if (isNaNNumber(parsed)) return parsed;
    if (call(regExpExec, EXPLICIT_ZONE, [text]) !== null || call(regExpExec, ISO_DATE_ONLY, [text]) !== null) return parsed;
    const offsetMinutes = call(dateGetTimezoneOffset, new RealDate(parsed), []) as number;
    return parsed - offsetMinutes * 60_000;
  }

  const FrozenDate = function (this: unknown, ...args: unknown[]): unknown {
    const calledWithNew: unknown = new.target;
    if (calledWithNew === undefined) return `${dateString(new RealDate(now))} ${timeString(new RealDate(now))}`;
    if (args.length === 0) return reflectConstruct(RealDate, [now], new.target);
    if (args.length === 1) {
      const only = args[0];
      return reflectConstruct(RealDate, [typeof only === "string" ? parseAsUtc(only) : only], new.target);
    }
    return reflectConstruct(RealDate, [call(dateUTC, RealDate, args)], new.target);
  };
  defineProperty(FrozenDate, "name", { value: "Date" });
  defineProperty(FrozenDate, "length", { value: 7 });
  try {
    defineProperty(FrozenDate, "prototype", { value: realDateProto, writable: false });
  } catch {
    problem("could not pin Date.prototype");
  }
  lock(FrozenDate, "now", function now_(): number {
    return now;
  });
  lock(FrozenDate, "parse", function parse(text: unknown): number {
    return parseAsUtc(StringCtor(text));
  });
  lock(FrozenDate, "UTC", dateUTC);
  lock(realDateProto, "constructor", FrozenDate);

  for (const part of ["FullYear", "Month", "Date", "Day", "Hours", "Minutes", "Seconds", "Milliseconds"]) {
    lock(realDateProto, `get${part}`, realDateProto[`getUTC${part}`]);
    if (part !== "Day") lock(realDateProto, `set${part}`, realDateProto[`setUTC${part}`]);
  }
  lock(realDateProto, "getTimezoneOffset", function getTimezoneOffset(this: unknown): number {
    return isNaNNumber(timeValue(this)) ? NaN : 0;
  });
  if (hasOwn(realDateProto, "getYear")) {
    lock(realDateProto, "getYear", function getYear(this: unknown): number {
      return isNaNNumber(timeValue(this)) ? NaN : utc(dateGetUTCFullYear, this) - 1900;
    });
  }
  if (hasOwn(realDateProto, "setYear")) {
    lock(realDateProto, "setYear", function setYear(this: unknown, year: unknown): number {
      const y = NumberCtor(year);
      if (isNaNNumber(y)) return call(dateSetTime, this, [NaN]) as number;
      const whole = mathTrunc(y);
      if (isNaNNumber(timeValue(this))) call(dateSetTime, this, [0]);
      return call(dateSetUTCFullYear, this, [whole >= 0 && whole <= 99 ? 1900 + whole : whole]) as number;
    });
  }
  lock(realDateProto, "toString", function toString(this: unknown): string {
    if (isNaNNumber(timeValue(this))) return "Invalid Date";
    return `${dateString(this)} ${timeString(this)}`;
  });
  lock(realDateProto, "toDateString", function toDateString(this: unknown): string {
    return isNaNNumber(timeValue(this)) ? "Invalid Date" : dateString(this);
  });
  lock(realDateProto, "toTimeString", function toTimeString(this: unknown): string {
    return isNaNNumber(timeValue(this)) ? "Invalid Date" : timeString(this);
  });
  lock(G, "Date", FrozenDate);

  // Locale and time zone: an omitted locale is en-US, an omitted time zone UTC.
  const pinLocales = (locales: unknown): unknown => (locales === undefined ? config.locale : locales);
  const pinDateOptions = (options: unknown): unknown => {
    if (options === undefined) {
      const fresh = createObject(ObjectProto);
      put(fresh, "timeZone", config.timeZone);
      return fresh;
    }
    if (typeof options !== "object" || options === null) return options;
    if ((options as Dict).timeZone !== undefined) return options;
    const layered = createObject(options);
    put(layered, "timeZone", config.timeZone);
    return layered;
  };
  const wrapMethod = (target: object | undefined, key: string, adapt: (args: unknown[]) => unknown[]): void => {
    if (target === undefined) return;
    const original = ownData(target, key);
    if (typeof original !== "function") return;
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      return call(original, this, adapt(args));
    };
    defineProperty(wrapped, "name", { value: key });
    lock(target, key, wrapped);
  };
  const localeArgs = (args: unknown[]): unknown[] => [pinLocales(args[0]), args[1]];
  const dateLocaleArgs = (args: unknown[]): unknown[] => [pinLocales(args[0]), pinDateOptions(args[1])];
  wrapMethod(Number.prototype, "toLocaleString", localeArgs);
  wrapMethod(BigInt.prototype, "toLocaleString", localeArgs);
  wrapMethod(realDateProto, "toLocaleString", dateLocaleArgs);
  wrapMethod(realDateProto, "toLocaleDateString", dateLocaleArgs);
  wrapMethod(realDateProto, "toLocaleTimeString", dateLocaleArgs);
  wrapMethod(String.prototype, "localeCompare", (args) => [args[0], pinLocales(args[1]), args[2]]);
  wrapMethod(String.prototype, "toLocaleUpperCase", (args) => [pinLocales(args[0])]);
  wrapMethod(String.prototype, "toLocaleLowerCase", (args) => [pinLocales(args[0])]);

  const intl = G.Intl as Dict | undefined;
  if (typeof intl === "object") {
    for (const name of ["Collator", "DateTimeFormat", "DisplayNames", "DurationFormat", "ListFormat", "NumberFormat", "PluralRules", "RelativeTimeFormat", "Segmenter"]) {
      const original = ownData(intl, name);
      if (typeof original !== "function") continue;
      const originalProto = ownData(original, "prototype") as object;
      const isDateTime = name === "DateTimeFormat";
      const wrapped = function (this: unknown, ...args: unknown[]): unknown {
        const adapted = [pinLocales(args[0]), isDateTime ? pinDateOptions(args[1]) : args[1]];
        const calledWithNew: unknown = new.target;
        if (calledWithNew === undefined) return call(original, undefined, adapted);
        return reflectConstruct(original as new (...a: unknown[]) => object, adapted, new.target);
      };
      defineProperty(wrapped, "name", { value: name });
      defineProperty(wrapped, "length", { value: ownData(original, "length") ?? 0 });
      try {
        defineProperty(wrapped, "prototype", { value: originalProto, writable: false });
      } catch {
        problem(`could not pin Intl.${name}.prototype`);
      }
      const supported = ownData(original, "supportedLocalesOf");
      if (typeof supported === "function") lock(wrapped, "supportedLocalesOf", supported);
      lock(originalProto, "constructor", wrapped);
      if (isDateTime) {
        const formatGetter = getOwnPropertyDescriptor(originalProto, "format")?.get;
        if (formatGetter !== undefined) {
          const get = freeze(function format(this: unknown): unknown {
            const bound = call(formatGetter, this, []);
            return (date?: unknown): unknown => call(bound, undefined, [date === undefined ? now : date]);
          });
          try {
            defineProperty(originalProto, "format", { get, enumerable: false, configurable: false });
          } catch {
            problem("could not pin Intl.DateTimeFormat.prototype.format");
          }
        }
        wrapMethod(originalProto, "formatToParts", (args) => [args[0] === undefined ? now : args[0]]);
      }
      lock(intl, name, wrapped);
    }
  }

  // Temporal.Now, where the engine has it: the frozen instant, in UTC.
  const temporal = G.Temporal as Dict | undefined;
  if (typeof temporal === "object") {
    const temporalNow = ownData(temporal, "Now") as Dict | undefined;
    const instantCtor = ownData(temporal, "Instant") as Dict | undefined;
    const fromEpochMilliseconds = instantCtor === undefined ? undefined : ownData(instantCtor, "fromEpochMilliseconds");
    const instantProto = instantCtor === undefined ? undefined : (ownData(instantCtor, "prototype") as Dict | undefined);
    const toZoned = instantProto === undefined ? undefined : ownData(instantProto, "toZonedDateTimeISO");
    const zonedCtor = ownData(temporal, "ZonedDateTime") as Dict | undefined;
    const zonedProto = zonedCtor === undefined ? undefined : (ownData(zonedCtor, "prototype") as Dict | undefined);
    if (typeof temporalNow === "object" && typeof fromEpochMilliseconds === "function" && typeof toZoned === "function" && zonedProto !== undefined) {
      const instant = (): unknown => call(fromEpochMilliseconds, instantCtor, [now]);
      const zoned = (zone: unknown): unknown => call(toZoned, instant(), [zone === undefined ? config.timeZone : zone]);
      const fromZoned = (method: string) => (zone: unknown): unknown => call(ownData(zonedProto, method), zoned(zone), []);
      lock(temporalNow, "instant", instant);
      lock(temporalNow, "timeZoneId", () => config.timeZone);
      lock(temporalNow, "zonedDateTimeISO", zoned);
      lock(temporalNow, "plainDateTimeISO", fromZoned("toPlainDateTime"));
      lock(temporalNow, "plainDateISO", fromZoned("toPlainDate"));
      lock(temporalNow, "plainTimeISO", fromZoned("toPlainTime"));
    } else if (typeof temporalNow === "object") {
      problem("could not pin Temporal.Now");
    }
  }

  // performance and crypto: a fixed clock and the seeded generator.
  const performanceStub = createObject(null);
  lock(performanceStub, "now", function now_(): number {
    return 0;
  });
  defineProperty(performanceStub, "timeOrigin", {
    get: freeze(function timeOrigin(): number {
      return now;
    }),
    enumerable: true,
  });
  lock(G, "performance", performanceStub);

  const INTEGER_ARRAYS = ["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "BigInt64Array", "BigUint64Array"];
  const randomBytes = (count: number): Uint8Array => {
    const bytes = new Uint8ArrayCtor(count);
    for (let i = 0; i < count; i++) bytes[i] = mathFloor(nextRandom() * 256);
    return bytes;
  };
  const originalCrypto = G.crypto;
  const subtle = typeof originalCrypto === "object" && originalCrypto !== null ? (originalCrypto as Dict).subtle : undefined;
  const cryptoStub = createObject(null);
  lock(cryptoStub, "getRandomValues", function getRandomValues(array: unknown): unknown {
    let tag: unknown;
    try {
      tag = typedArrayTagGetter === undefined ? undefined : call(typedArrayTagGetter, array, []);
    } catch {
      tag = undefined;
    }
    let isInteger = false;
    for (let i = 0; i < INTEGER_ARRAYS.length; i++) if (tag === INTEGER_ARRAYS[i]) isInteger = true;
    if (!isInteger) throw new TypeErrorCtor("crypto.getRandomValues needs an integer typed array");
    const byteLength = call(typedArrayByteLengthGetter, array, []) as number;
    if (byteLength > 65_536) throw new RangeErrorCtor("crypto.getRandomValues can fill at most 65,536 bytes");
    const view = new Uint8ArrayCtor(call(typedArrayBufferGetter, array, []) as ArrayBuffer, call(typedArrayByteOffsetGetter, array, []) as number, byteLength);
    const bytes = randomBytes(byteLength);
    for (let i = 0; i < byteLength; i++) view[i] = bytes[i] ?? 0;
    return array;
  });
  lock(cryptoStub, "randomUUID", function randomUUID(): string {
    const bytes = randomBytes(16);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    let hex = "";
    for (let i = 0; i < 16; i++) {
      const byte = bytes[i] ?? 0;
      const digits = call(numberToString, byte, [16]) as string;
      hex += digits.length === 1 ? `0${digits}` : digits;
      if (i === 3 || i === 5 || i === 7 || i === 9) hex += "-";
    }
    return hex;
  });
  if (subtle !== undefined) defineProperty(cryptoStub, "subtle", { value: subtle, enumerable: true });
  lock(G, "crypto", cryptoStub);

  // ---- 4. Forbidden-API stubs (R16.3, R16.4) ------------------------------

  function stubDescriptor(name: string, reason: string): PropertyDescriptor {
    const get = freeze(function forbiddenGet(): never {
      throw forbidden(name, reason);
    });
    const set = freeze(function forbiddenSet(): never {
      throw forbidden(name, reason);
    });
    return { get, set, enumerable: false, configurable: false };
  }

  function stub(target: object, name: string, reason: string): boolean {
    try {
      defineProperty(target, name, stubDescriptor(name, reason));
      return true;
    } catch {
      return false;
    }
  }

  for (const [name, reason] of config.stubbedGlobals) {
    for (let proto = getPrototypeOf(G); proto !== null; proto = getPrototypeOf(proto)) {
      if (hasOwn(proto, name) && !stub(proto, name, reason)) problem(`could not stub ${name} on the global prototype chain`);
    }
    if (!stub(G, name, reason)) problem(`could not stub ${name}`);
  }

  const functionPrototypes: Record<string, object> = {
    Function: FunctionProto,
    AsyncFunction: getPrototypeOf(async function () {
      /* intrinsic probe */
    }) ?? FunctionProto,
    GeneratorFunction: getPrototypeOf(function* () {
      /* intrinsic probe */
    }) ?? FunctionProto,
    AsyncGeneratorFunction: getPrototypeOf(async function* () {
      /* intrinsic probe */
    }) ?? FunctionProto,
  };
  for (const name of config.functionConstructors) {
    const proto = functionPrototypes[name];
    if (proto === undefined || !stub(proto, "constructor", "code generation")) problem(`could not stub ${name}.prototype.constructor`);
  }

  if (setupProblem !== undefined) harnessError(`the harness could not lock the worker: ${setupProblem}`);

  // ---- JSON state check (R19.6, R19.7) -----------------------------------

  /** `$.name` for identifier-like keys, `$["odd key"]` otherwise; no RegExp, which creature code can patch. */
  function keyPath(path: string, key: string): string {
    let plain = key.length > 0;
    for (let i = 0; i < key.length && plain; i++) {
      const c = call(stringCharCodeAt, key, [i]) as number;
      const letter = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
      plain = letter || (i > 0 && c >= 48 && c <= 57);
    }
    return plain ? `${path}.${key}` : `${path}[${quote(key)}]`;
  }

  /** True when `key` is an own property of `value` or of anything on its prototype chain. */
  function inChain(value: object, key: string): boolean {
    let target: object | null = value;
    for (let depth = 0; target !== null && depth < 32; depth++) {
      if (getOwnPropertyDescriptor(target, key) !== undefined) return true;
      target = getPrototypeOf(target);
    }
    return false;
  }

  /** Brand checks for the built-ins a creature most often puts in state by mistake. */
  function builtinName(value: object): string | undefined {
    const brands: readonly (readonly [unknown, string])[] = [
      [dateGetTime, "a Date (JSON turns it into a string)"],
      [mapSizeGetter, "a Map (JSON turns it into {})"],
      [setSizeGetter, "a Set (JSON turns it into {})"],
    ];
    for (let i = 0; i < brands.length; i++) {
      const brand = brands[i];
      if (brand === undefined) continue;
      const probe = brand[0];
      const label = brand[1];
      if (probe === undefined) continue;
      try {
        call(probe, value, []);
        return label;
      } catch {
        // Not this brand.
      }
    }
    return undefined;
  }

  /**
   * Returns a fresh copy of `value` that equals JSON.parse(JSON.stringify(value)),
   * or the path and reason of the first part that would not survive.
   */
  function jsonCopy(value: unknown): { ok: true; value: JsonValue } | { ok: false; path: string; reason: string } {
    let nodes = 0;
    const ancestors: object[] = [];
    let failure: { path: string; reason: string } | undefined;
    const fail = (path: string, reason: string): JsonValue | undefined => {
      failure ??= { path, reason };
      return undefined;
    };
    // A function, so the check is not narrowed away across the recursive calls that set it.
    const failed = (): boolean => failure !== undefined;

    const visit = (current: unknown, path: string, inArray: boolean): JsonValue | undefined => {
      if (failed()) return undefined;
      nodes++;
      if (nodes > limits.maxStateNodes) return fail(path, `the state has more than ${limits.maxStateNodes} values`);
      if (current === null || typeof current === "boolean" || typeof current === "string") return current;
      if (typeof current === "number") {
        if (!isFiniteNumber(current)) return fail(path, `${StringCtor(current)} becomes null in JSON`);
        if (objectIs(current, -0)) return fail(path, "-0 becomes 0 in JSON");
        return current;
      }
      if (current === undefined) return fail(path, inArray ? "undefined becomes null in JSON" : "undefined is dropped by JSON");
      if (typeof current === "bigint") return fail(path, "a BigInt cannot be written as JSON");
      if (typeof current === "symbol") return fail(path, "a symbol cannot be written as JSON");
      if (typeof current === "function") return fail(path, "a function cannot be written as JSON");

      for (let i = 0; i < ancestors.length; i++) if (ancestors[i] === current) return fail(path, "the state refers to itself (a cycle)");
      if (ancestors.length >= limits.maxStateDepth) return fail(path, `the state is nested more than ${limits.maxStateDepth} levels deep`);

      const proto = getPrototypeOf(current);
      const array = isArray(current);
      if (array ? proto !== ArrayProto : proto !== ObjectProto && proto !== null) {
        return fail(path, array ? "an array with a custom prototype is not plain JSON" : (builtinName(current) ?? "an object with a custom prototype (a class instance or built-in) is not plain JSON"));
      }
      if (inChain(current, "toJSON")) return fail(path, "toJSON changes what JSON writes");
      put(ancestors, ancestors.length, current);
      try {
        if (array) {
          const length = ownData(current, "length") as number;
          if (length > limits.maxStateNodes) return fail(path, `the state has more than ${limits.maxStateNodes} values`);
          const keys = ownKeys(current);
          if (keys.length !== length + 1) {
            for (let k = 0; k < keys.length; k++) {
              const key = keys[k];
              if (typeof key !== "string") return fail(path, "a symbol-keyed property is dropped by JSON");
              const index = +key;
              if (key !== "length" && !(isSafeInteger(index) && index >= 0 && index < length && StringCtor(index) === key)) {
                return fail(keyPath(path, key), "an extra property on an array is dropped by JSON");
              }
            }
          }
          const copy: JsonValue[] = [];
          for (let i = 0; i < length; i++) {
            const descriptor = getOwnPropertyDescriptor(current, i);
            if (descriptor === undefined) return fail(`${path}[${i}]`, "an empty array slot becomes null in JSON");
            if (!hasOwn(descriptor, "value")) return fail(`${path}[${i}]`, "a getter or setter is not plain JSON");
            const item = visit(descriptor.value, `${path}[${i}]`, true);
            if (failed()) return undefined;
            put(copy, i, item);
          }
          return copy;
        }
        const copy = createObject(ObjectProto);
        const keys = ownKeys(current);
        for (let k = 0; k < keys.length; k++) {
          const key = keys[k];
          if (typeof key !== "string") return fail(path, "a symbol-keyed property is dropped by JSON");
          const descriptor = getOwnPropertyDescriptor(current, key);
          const childPath = keyPath(path, key);
          if (descriptor === undefined) continue;
          if (!hasOwn(descriptor, "value")) return fail(childPath, "a getter or setter is not plain JSON");
          if (descriptor.enumerable !== true) return fail(childPath, "a non-enumerable property is dropped by JSON");
          const item = visit(descriptor.value, childPath, false);
          if (failed()) return undefined;
          put(copy, key, item);
        }
        return copy as JsonValue;
      } finally {
        ancestors.length = ancestors.length - 1;
      }
    };

    let result: JsonValue | undefined;
    try {
      result = visit(value, "$", false);
    } catch (error) {
      const { message } = describeThrown(error);
      fail("$", `the state could not be read: ${message}`);
    }
    if (failure !== undefined || result === undefined) return { ok: false, ...(failure ?? { path: "$", reason: "the state could not be read" }) };
    return { ok: true, value: result };
  }

  /** Checks a state a creature returned; reports a fault and returns undefined when it is not JSON. */
  function requireJson(value: unknown, fn: "setup" | "on"): JsonValue | undefined {
    const copy = jsonCopy(value);
    if (copy.ok) return copy.value;
    fault("state-not-json", "StateNotJsonError", `the state ${fn} returned is not plain JSON at ${copy.path}: ${copy.reason}`);
    return undefined;
  }

  /** A second independent copy of a known-JSON state, for view. */
  function cloneJson(value: JsonValue): JsonValue {
    const copy = jsonCopy(value);
    return copy.ok ? copy.value : null;
  }

  // ---- Snapshot of what view returned -------------------------------------

  function marker(what: string): Dict {
    const out = createObject(ObjectProto);
    put(out, config.unclonableKey, what);
    return out;
  }

  function snapshot(value: unknown): unknown {
    let nodes = 0;
    const ancestors: object[] = [];
    const visit = (current: unknown, depth: number): unknown => {
      nodes++;
      if (current === null || current === undefined) return current;
      const kind = typeof current;
      if (kind === "boolean" || kind === "number" || kind === "string" || kind === "bigint") return current;
      if (kind === "symbol") return marker("a symbol");
      if (kind === "function") return marker("a function");
      const object = current;
      if (nodes > limits.maxSnapshotNodes) return marker("more values than the lab reads");
      if (depth >= limits.maxSnapshotDepth) return marker("a value nested too deeply");
      for (let i = 0; i < ancestors.length; i++) if (ancestors[i] === object) return marker("a cycle");
      put(ancestors, ancestors.length, object);
      try {
        const proto = getPrototypeOf(object);
        if (isArray(object) && proto === ArrayProto) {
          const length = ownData(object, "length") as number;
          const out: unknown[] = [];
          const count = mathMin(length, limits.maxSnapshotArrayItems);
          for (let i = 0; i < count; i++) {
            const descriptor = getOwnPropertyDescriptor(object, i);
            if (descriptor === undefined) continue;
            put(out, i, hasOwn(descriptor, "value") ? visit(descriptor.value, depth + 1) : marker("a getter"));
          }
          defineProperty(out, "length", { value: length });
          return out;
        }
        if (proto === ObjectProto || proto === null) {
          const out = createObject(ObjectProto);
          const keys = ownKeys(object);
          for (let k = 0; k < keys.length; k++) {
            const key = keys[k];
            if (typeof key !== "string") continue;
            const descriptor = getOwnPropertyDescriptor(object, key);
            if (descriptor?.enumerable !== true) continue;
            nodes++;
            put(out, key, hasOwn(descriptor, "value") ? visit(descriptor.value, depth + 1) : marker("a getter"));
          }
          return out;
        }
        if (builtinName(object) !== undefined) return marker(builtinName(object) ?? "a built-in object");
        return marker(isArray(object) ? "an array with a custom prototype" : "an object that is not plain data");
      } catch {
        return marker("a value that could not be read");
      } finally {
        ancestors.length = ancestors.length - 1;
      }
    };
    return visit(value, 0);
  }

  // ---- alive.fetch (R17.5) ------------------------------------------------

  let nextRequestId = 0;
  const pendingFetches = createObject(null) as Record<string, (sample: unknown) => void>;

  const aliveFetch = freeze(function fetch(slot: unknown): Promise<unknown> {
    if (!setupRunning || terminal !== undefined) {
      throw forbidden("alive.fetch outside setup", "only setup may read the inputs, and only while it runs");
    }
    if (slot !== "A" && slot !== "B") {
      const shown = typeof slot === "string" ? quote(clip(slot, 40)) : typeof slot;
      return promiseReject(new TypeErrorCtor(`alive.fetch takes "A" or "B", not ${shown}`));
    }
    const requestId = nextRequestId++;
    return new PromiseCtor((resolve) => {
      pendingFetches[StringCtor(requestId)] = resolve;
      send({ type: "fetch", requestId, slot });
    });
  });
  const alive = createObject(null);
  lock(alive, "fetch", aliveFetch);
  freeze(alive);

  // ---- One Execution ------------------------------------------------------

  function creatureFunction(name: CreatureFunction): AnyFunction | undefined {
    currentFn = name;
    let found: unknown;
    try {
      found = lookup(name);
    } catch (error) {
      fault("contract", describeThrown(error).errorName, `${name} is not declared: ${describeThrown(error).message}`);
      return undefined;
    }
    if (typeof found !== "function") {
      fault("contract", "ContractError", `${name} is not a function`);
      return undefined;
    }
    return found as AnyFunction;
  }

  async function settle(): Promise<void> {
    const schedule = nextTask;
    if (schedule === undefined) return;
    for (let i = 0; i < 2; i++) {
      await new PromiseCtor<void>((resolve) => {
        schedule(() => {
          resolve();
        });
      });
    }
  }

  async function execute(request: RunRequest, input: JsonValue | undefined): Promise<void> {
    prngState = request.seed >>> 0;
    now = request.frozenNow;
    let state: JsonValue | undefined;

    if (request.mode === "setup") {
      const setup = creatureFunction("setup");
      if (setup === undefined) return;
      let returned: unknown;
      setupRunning = true;
      try {
        returned = await call(setup, undefined, [alive]);
      } catch (error) {
        thrown(error);
        return;
      } finally {
        setupRunning = false;
      }
      if (over()) return;
      state = requireJson(returned, "setup");
    } else if (request.mode === "on") {
      const on = creatureFunction("on");
      if (on === undefined || input === undefined) return;
      let returned: unknown;
      try {
        returned = call(on, undefined, [request.action, cloneJson(input)]);
      } catch (error) {
        thrown(error);
        return;
      }
      if (over()) return;
      state = requireJson(returned, "on");
    } else {
      state = input;
    }
    if (state === undefined || over()) return;

    const view = creatureFunction("view");
    if (view === undefined) return;
    let shown: unknown;
    try {
      shown = call(view, undefined, [cloneJson(state)]);
    } catch (error) {
      thrown(error);
      return;
    }
    if (over()) return;
    const blocks = snapshot(shown);
    await settle();
    if (over()) return;
    const mode: ExecutionMode = request.mode;
    finish({ type: "result", mode, blocks, state });
  }

  async function executeSafely(request: RunRequest, input: JsonValue | undefined): Promise<void> {
    try {
      await execute(request, input);
    } catch (error) {
      harnessError(`the harness failed: ${describeThrown(error).message}`);
    }
  }

  // ---- Host messages -----------------------------------------------------

  function readRunRequest(message: object): { request: RunRequest; input: JsonValue | undefined } | string {
    const mode = ownData(message, "mode");
    const seed = ownData(message, "seed");
    const frozenNow = ownData(message, "frozenNow");
    if (typeof seed !== "number" || !isSafeInteger(seed) || seed <= 0 || seed > 0xffff_ffff) return "seed must be an integer from 1 to 2^32 - 1";
    if (typeof frozenNow !== "number" || !isSafeInteger(frozenNow) || frozenNow < -8.64e15 || frozenNow > 8.64e15) return "frozenNow must be an integer time value";
    if (mode === "setup") return { request: { type: "run", mode, seed, frozenNow }, input: undefined };
    if (mode !== "on" && mode !== "view") return `unknown mode ${typeof mode === "string" ? quote(clip(mode, 40)) : typeof mode}`;
    const copy = jsonCopy(ownData(message, "state"));
    if (!copy.ok) return `the host's state is not plain JSON at ${copy.path}: ${copy.reason}`;
    if (mode === "view") return { request: { type: "run", mode, seed, frozenNow, state: copy.value }, input: copy.value };
    const action = ownData(message, "action");
    if (typeof action !== "string") return "an on request needs a string action";
    return { request: { type: "run", mode, seed, frozenNow, action, state: copy.value }, input: copy.value };
  }

  function onHostMessage(message: unknown): void {
    if (typeof message !== "object" || message === null) {
      send({ type: "harnessError", message: "the host sent a message that is not an object" });
      return;
    }
    const type = ownData(message, "type");
    if (type === "run") {
      if (started) {
        send({ type: "harnessError", message: "the host sent a second run request; one Execution runs per worker" });
        return;
      }
      started = true;
      if (terminal !== undefined) {
        send(terminal);
        return;
      }
      const read = readRunRequest(message);
      if (typeof read === "string") {
        harnessError(`bad run request: ${read}`);
        return;
      }
      void executeSafely(read.request, read.input);
      return;
    }
    if (type === "fetchResult") {
      const requestId = ownData(message, "requestId");
      const key = typeof requestId === "number" ? StringCtor(requestId) : "";
      const resolve = pendingFetches[key];
      if (resolve === undefined) {
        if (terminal === undefined) harnessError("the host answered a fetch that was never requested");
        return;
      }
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- null-prototype dictionary
      delete pendingFetches[key];
      if (terminal === undefined) resolve(ownData(message, "sample"));
      return;
    }
    send({ type: "harnessError", message: `unknown host message type ${typeof type === "string" ? quote(clip(type, 40)) : typeof type}` });
  }

  if (listen !== undefined && listenUncaught !== undefined) {
    listen((message) => {
      try {
        onHostMessage(message);
      } catch (error) {
        harnessError(`the harness failed on a host message: ${describeThrown(error).message}`);
      }
    });
    listenUncaught((kind, reason) => {
      const { errorName, message } = describeThrown(reason);
      fault(kind === "error" ? "thrown" : "unhandled-rejection", errorName, message);
    });
    // Registered before creature code loads, through the captured
    // addEventListener; creature code meets only the stubs of
    // addEventListener, removeEventListener, dispatchEvent and the global
    // scope, and never holds this listener, so it can neither remove it nor
    // run a listener ahead of it, nor fake an event.
    listenViolations?.(policyViolation);
  }
}
