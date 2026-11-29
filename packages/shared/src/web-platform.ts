// Structural types for the few web-standard globals shared code uses:
// fetch, ReadableStream, TextDecoder, TextEncoder, AbortController and
// timers. Every runtime this package targets (browsers, the Workers runtime
// and Node 24) provides them as globals with the same behaviour.
//
// `packages/shared` is typechecked against the ECMAScript library only (no
// DOM, Node or Workers types), so that nothing platform-specific slips in.
// Instead of widening that lib, this module names the exact subset of each
// API that shared code relies on, and reads the globals at call time. Reading
// at call time (not import time) also lets tests install fake timers and a
// fake fetch.
//
// Values from the real platform satisfy these interfaces structurally, so a
// caller in the Worker or Node can pass, for example, a real Response body
// wherever a `WebReadableStream<Uint8Array>` is expected. In the other
// direction, a stream this package creates *is* a real ReadableStream; the
// Worker converts the type once at its boundary.

export type ReadResult<T> = { done: false; value: T } | { done: true; value?: undefined };

export interface WebReadableStreamReader<T> {
  read(): Promise<ReadResult<T>>;
  cancel(reason?: unknown): Promise<void>;
  releaseLock(): void;
}

export interface WebReadableStream<T> {
  getReader(): WebReadableStreamReader<T>;
  cancel(reason?: unknown): Promise<void>;
}

export interface WebReadableStreamController<T> {
  enqueue(chunk: T): void;
  close(): void;
  error(reason?: unknown): void;
}

export interface WebUnderlyingSource<T> {
  start?(controller: WebReadableStreamController<T>): void | Promise<void>;
  pull?(controller: WebReadableStreamController<T>): void | Promise<void>;
  cancel?(reason?: unknown): void | Promise<void>;
}

export type WebReadableStreamConstructor = new <T>(
  source: WebUnderlyingSource<T>,
  strategy?: { highWaterMark?: number },
) => WebReadableStream<T>;

export interface WebTextDecoder {
  decode(input?: Uint8Array, options?: { stream?: boolean }): string;
}
export type WebTextDecoderConstructor = new (label?: string, options?: { fatal?: boolean; ignoreBOM?: boolean }) => WebTextDecoder;

export interface WebTextEncoder {
  encode(input: string): Uint8Array;
}
export type WebTextEncoderConstructor = new () => WebTextEncoder;

export interface WebAbortSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

export interface WebAbortController {
  readonly signal: WebAbortSignal;
  abort(reason?: unknown): void;
}
export type WebAbortControllerConstructor = new () => WebAbortController;

/** The subset of a fetch Response that shared code reads. Headers are deliberately absent. */
export interface WebFetchResponse {
  readonly status: number;
  readonly body: WebReadableStream<Uint8Array> | null;
}

export interface WebFetchInit {
  method: "POST";
  headers: Record<string, string>;
  body: string;
  signal: WebAbortSignal;
}

export type WebFetch = (url: string, init: WebFetchInit) => Promise<WebFetchResponse>;

/** Opaque timer id: a number in browsers, an object in Node. Only ever passed back to clearTimeout. */
export interface TimerHandle {
  readonly __timerHandle?: never;
}

/** The web-standard globals shared code uses, typed by the interfaces above. */
export interface WebPlatform {
  readonly fetch: WebFetch;
  readonly ReadableStream: WebReadableStreamConstructor;
  readonly TextDecoder: WebTextDecoderConstructor;
  readonly TextEncoder: WebTextEncoderConstructor;
  readonly AbortController: WebAbortControllerConstructor;
  setTimeout(handler: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

interface WebGlobals {
  fetch?: WebFetch;
  ReadableStream?: WebReadableStreamConstructor;
  TextDecoder?: WebTextDecoderConstructor;
  TextEncoder?: WebTextEncoderConstructor;
  AbortController?: WebAbortControllerConstructor;
  setTimeout?: (handler: () => void, ms: number) => TimerHandle;
  clearTimeout?: (handle: TimerHandle) => void;
}

/** Thrown only when a runtime lacks one of the standard globals; never expected in a supported runtime. */
export class MissingWebPlatformError extends Error {
  constructor(name: string) {
    super(`This runtime has no global ${name}; IT'S ALIVE! needs a browser, the Workers runtime or Node 24+.`);
    this.name = "MissingWebPlatformError";
  }
}

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new MissingWebPlatformError(name);
  return value;
}

/**
 * The web-standard globals, each read when it is used, so a module that
 * needs only TextDecoder works in a runtime without fetch, and fake timers
 * or a stubbed fetch installed after import are seen. Functions are called
 * with the global object as `this`, which `fetch` and the timers require in
 * browsers and the Workers runtime.
 */
export const web: WebPlatform = {
  get fetch(): WebFetch {
    const fn = required(globals().fetch, "fetch");
    return (url, init) => fn.call(globalThis, url, init);
  },
  get ReadableStream() {
    return required(globals().ReadableStream, "ReadableStream");
  },
  get TextDecoder() {
    return required(globals().TextDecoder, "TextDecoder");
  },
  get TextEncoder() {
    return required(globals().TextEncoder, "TextEncoder");
  },
  get AbortController() {
    return required(globals().AbortController, "AbortController");
  },
  setTimeout(handler, ms) {
    return required(globals().setTimeout, "setTimeout").call(globalThis, handler, ms);
  },
  clearTimeout(handle) {
    required(globals().clearTimeout, "clearTimeout").call(globalThis, handle);
  },
};

function globals(): WebGlobals {
  return globalThis as unknown as WebGlobals;
}
