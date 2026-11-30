// The OpenRouter client: one streamed chat-completions call per Attempt
// (R13.2), built on fetch so it runs unchanged in the Worker, in Node (the
// Phase 0 CLI) and in tests.
//
// Two layers:
//
// - `openRouterRequest` makes the call and returns the response body as a
//   byte stream, without parsing it (R13.4). The Worker tees that stream to
//   the Page and to its own copy (R13.7, R25.2, OD-2). The layer enforces the
//   total and idle deadlines while the stream is read (R13.5, R13.6), cancels
//   the call when the caller's signal fires (R13.8), and maps every failure
//   before the stream starts to a category (R13.9). When it ends a stream
//   early it appends one `event: its-alive-error` SSE event, so a reader of
//   the bytes (the Page, or the stored copy) learns why. Its only per-chunk
//   work is a byte scan for `data:` lines, to tell model output from
//   keep-alive comments, which keeps the Worker inside its 10 ms CPU limit
//   (R27.4).
//
// - `runOpenRouterCompletion` adds the decoder from openrouter-sse.ts and
//   collects the Generation_Text, usage and cost, for Node callers.
//
// Request shape, per https://openrouter.ai/docs (checked 29 Nov 2026):
// `stream: true`, `max_tokens: 2000` (R28.7, fixed, not a parameter), and
// `reasoning: {effort: "low"}`. OpenRouter maps the effort onto each
// provider's reasoning control and drops it for models without reasoning,
// because the request does not set `provider.require_parameters`. Reasoning
// is not excluded: reasoning deltas keep the stream active during the
// model's thinking, so the 10 s idle deadline measures a model that has
// really gone quiet, and they are never shown in the Panels. Usage, with
// `cost` in USD, is always sent in the final chunk; the deprecated
// `usage: {include: true}` is not sent. `HTTP-Referer` and
// `X-OpenRouter-Title` (plus the older `X-Title`) attribute the calls to
// the app.
//
// The key (R29.2): it is held in an `OpenRouterKey`, whose string, JSON and
// Node inspect forms are redacted. It is read only to build the
// Authorization header. No failure, message or returned object carries it or
// any response header; provider text is cleaned of anything key-shaped. This
// module never logs.

import type { Attempt } from "./creature-contract.ts";
import { openRouterFailure, providerFailure, readProviderError, type OpenRouterFailure, type OpenRouterFailureKind } from "./openrouter-errors.ts";
import {
  collectOpenRouterStream,
  formatGuardEvent,
  SseDataLineDetector,
  type OpenRouterStreamEvent,
  type OpenRouterUsage,
} from "./openrouter-sse.ts";
import { CONTACT_URL } from "./upstream.ts";
import { web, type ReadResult, type TimerHandle, type WebAbortSignal, type WebFetch, type WebReadableStream, type WebReadableStreamController } from "./web-platform.ts";

export const OPENROUTER_CHAT_COMPLETIONS_URL = "https://openrouter.ai/api/v1/chat/completions";

/** Sent on every model call (R13.2, R28.7). */
export const GENERATION_MAX_TOKENS = 2000;

/** Low reasoning effort on every model call (R13.2). */
export const GENERATION_REASONING = { effort: "low" } as const;

/** Total and idle deadlines per Attempt kind, in milliseconds (R13.5, R13.6). */
export const GENERATION_DEADLINES = {
  first: { totalMs: 45_000, idleMs: 10_000 },
  repair: { totalMs: 30_000, idleMs: 10_000 },
} as const;
export type AttemptKind = keyof typeof GENERATION_DEADLINES;

/** One Attempt's deadlines: total time since the call started, and time without a new token. */
export interface GenerationDeadline {
  readonly totalMs: number;
  readonly idleMs: number;
}

/** Attempt 0 is the first generation; attempts 1 and 2 are repairs (R22). */
export function attemptKindFor(attempt: Attempt): AttemptKind {
  return attempt === 0 ? "first" : "repair";
}

/** App attribution headers OpenRouter recommends (https://openrouter.ai/docs/app-attribution). */
export const OPENROUTER_APP_TITLE = "IT'S ALIVE!";

/** Largest error body read from a non-200 response; the rest is discarded. */
export const MAX_ERROR_BODY_BYTES = 16 * 1024;

// ---------------------------------------------------------------------------
// The key

const REDACTED_KEY = "[OpenRouterKey redacted]";

/**
 * The OpenRouter key, kept out of every string form. Build it from the
 * runtime secret (`env.OPENROUTER_API_KEY` in the Worker, or
 * `requireOpenRouterKey()` in Node tools) and pass it only to this module.
 */
export class OpenRouterKey {
  readonly #value: string;

  constructor(value: string) {
    const trimmed = value.trim();
    // Messages never include the value, not even in part.
    if (trimmed === "") throw new TypeError("The OpenRouter key is empty.");
    if (!/^[\x21-\x7e]+$/.test(trimmed)) throw new TypeError("The OpenRouter key has characters an HTTP header cannot carry.");
    this.#value = trimmed;
  }

  /** The key itself. Used only to build the Authorization header and to scrub provider text. */
  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED_KEY;
  }

  toJSON(): string {
    return REDACTED_KEY;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return REDACTED_KEY;
  }
}

// ---------------------------------------------------------------------------
// The request

export const CHAT_ROLES = ["system", "user", "assistant"] as const;
export type ChatRole = (typeof CHAT_ROLES)[number];

export interface ChatMessage {
  readonly role: ChatRole;
  readonly content: string;
}

export interface OpenRouterRequestOptions {
  readonly key: OpenRouterKey;
  /** The model id from Server configuration (R13.3, R29.3). */
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  /** Picks the deadlines: 45 s / 10 s idle for the first generation, 30 s / 10 s idle for a repair. */
  readonly attemptKind: AttemptKind;
  /** Cancels the call, e.g. the Worker's `request.signal` when the visitor leaves (R13.8). */
  readonly signal?: WebAbortSignal;
  /** Sent as `HTTP-Referer` for attribution; defaults to the project's contact URL. */
  readonly appUrl?: string;
  /** Replaces the global fetch, for tests. */
  readonly fetch?: WebFetch;
  /**
   * Replaces GENERATION_DEADLINES[attemptKind], so tests that cannot move a
   * fake clock (the Workers runtime) can use short deadlines. The Worker's
   * production routes never set it; R13.5 and R13.6 fix the real values.
   */
  readonly deadlines?: GenerationDeadline;
}

/** How a returned stream ended, known once the stream has been read to its end or cut off. */
export type OpenRouterStreamOutcome = { readonly ok: true } | { readonly ok: false; readonly failure: OpenRouterFailure };

export type OpenRouterResponse =
  | {
      readonly ok: true;
      /** The raw SSE bytes, unparsed, ending with a guard event if this layer cut the stream short. */
      readonly body: WebReadableStream<Uint8Array>;
      /**
       * Resolves when the body ends; never rejects. `ok: false` when this
       * layer cut the stream (deadline, network) or the consumer cancelled
       * before the upstream ended ("aborted"). A provider error inside a
       * complete stream is not seen here; the decoder reports it.
       */
      readonly outcome: Promise<OpenRouterStreamOutcome>;
    }
  | { readonly ok: false; readonly failure: OpenRouterFailure };

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/~@+-]{0,199}$/;

/** Whether `model` has the shape of an OpenRouter model id, e.g. `vendor/model-name`. */
export function isOpenRouterModelId(model: string): boolean {
  return MODEL_ID.test(model);
}
const ROLE_SET: ReadonlySet<unknown> = new Set(CHAT_ROLES);

/** Checks the caller's inputs; returns a failure message, or null when they are usable. */
function checkRequest(model: string, messages: readonly ChatMessage[]): string | null {
  if (!MODEL_ID.test(model)) return "The configured model id is not a valid OpenRouter model id.";
  if (messages.length === 0) return "The prompt has no messages.";
  for (const message of messages) {
    if (!ROLE_SET.has(message.role)) return "A prompt message has an unknown role.";
  }
  return null;
}

/** The JSON body of one generation call. Exported so tests and the Phase 0 report can show it. */
export function buildOpenRouterRequestBody(model: string, messages: readonly ChatMessage[]): string {
  return JSON.stringify({
    model,
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
    stream: true,
    max_tokens: GENERATION_MAX_TOKENS,
    reasoning: GENERATION_REASONING,
  });
}

function buildHeaders(key: OpenRouterKey, appUrl: string): Record<string, string> {
  return {
    Authorization: `Bearer ${key.reveal()}`,
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "HTTP-Referer": appUrl,
    "X-OpenRouter-Title": OPENROUTER_APP_TITLE,
    "X-Title": OPENROUTER_APP_TITLE,
  };
}

function errorName(error: unknown): string {
  return error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "error";
}

function validDeadline(ms: number): boolean {
  return Number.isSafeInteger(ms) && ms > 0;
}

/**
 * Makes one streamed chat-completions call. Never rejects: every failure,
 * before or during the stream, comes back as data with a category.
 */
export async function openRouterRequest(options: OpenRouterRequestOptions): Promise<OpenRouterResponse> {
  const { key, model, messages, attemptKind, signal } = options;
  const secrets = [key.reveal()];
  const problem = checkRequest(model, messages);
  if (problem !== null) return { ok: false, failure: openRouterFailure("bad-request", problem) };
  if (signal?.aborted === true) {
    return { ok: false, failure: openRouterFailure("aborted", "The call was cancelled before it started.") };
  }

  const deadlines = options.deadlines ?? GENERATION_DEADLINES[attemptKind];
  if (!validDeadline(deadlines.totalMs) || !validDeadline(deadlines.idleMs)) {
    return { ok: false, failure: openRouterFailure("bad-request", "The generation deadlines must be positive whole milliseconds.") };
  }
  const controller = new web.AbortController();
  let failure: OpenRouterFailure | null = null;
  let onFail: ((failure: OpenRouterFailure) => void) | null = null;
  let totalTimer: TimerHandle | undefined;
  let idleTimer: TimerHandle | undefined;

  const cleanup = (): void => {
    if (totalTimer !== undefined) web.clearTimeout(totalTimer);
    if (idleTimer !== undefined) web.clearTimeout(idleTimer);
    totalTimer = undefined;
    idleTimer = undefined;
    signal?.removeEventListener("abort", onCallerAbort);
  };
  // The first failure wins; later ones (e.g. the abort error a deadline causes) are ignored.
  const fail = (kind: OpenRouterFailureKind, message: string): void => {
    if (failure !== null) return;
    failure = openRouterFailure(kind, message, { secrets });
    cleanup();
    controller.abort();
    onFail?.(failure);
  };
  const armIdle = (): void => {
    if (failure !== null) return;
    if (idleTimer !== undefined) web.clearTimeout(idleTimer);
    idleTimer = web.setTimeout(() => {
      fail("idle-timeout", `The model sent no new token for ${deadlines.idleMs / 1000} s.`);
    }, deadlines.idleMs);
  };
  // Read through a function: TypeScript would otherwise keep `failure`
  // narrowed to null across the awaits below, though the timers change it.
  const currentFailure = (): OpenRouterFailure | null => failure;
  function onCallerAbort(): void {
    fail("aborted", "The call was cancelled.");
  }

  totalTimer = web.setTimeout(() => {
    fail("total-timeout", `The model did not finish within ${deadlines.totalMs / 1000} s.`);
  }, deadlines.totalMs);
  armIdle();
  signal?.addEventListener("abort", onCallerAbort, { once: true });

  let status: number;
  let body: WebReadableStream<Uint8Array> | null;
  try {
    const response = await (options.fetch ?? web.fetch)(OPENROUTER_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: buildHeaders(key, options.appUrl ?? CONTACT_URL),
      body: buildOpenRouterRequestBody(model, messages),
      signal: controller.signal,
    });
    status = response.status;
    body = response.body;
  } catch (error) {
    fail("network", `The request to OpenRouter failed (${errorName(error)}).`);
    cleanup();
    return { ok: false, failure: currentFailure() ?? openRouterFailure("network", "The request to OpenRouter failed.") };
  }

  const early = currentFailure();
  if (early !== null) {
    // A deadline or the caller fired just as the headers arrived.
    void body?.cancel().catch(() => undefined);
    return { ok: false, failure: early };
  }

  if (status !== 200) {
    const text = body === null ? null : await readErrorBody(body);
    cleanup();
    const during = currentFailure();
    if (during !== null) return { ok: false, failure: during };
    let parsed: unknown;
    try {
      parsed = text === null ? null : JSON.parse(text);
    } catch {
      parsed = null;
    }
    const error = readProviderError(parsed, status);
    const facts = error?.facts ?? { status, providerErrorType: null, limitSource: null };
    // The facts' status is the HTTP status; a different `code` in the body is ignored for classification.
    return { ok: false, failure: providerFailure({ ...facts, status }, error?.message ?? "", secrets) };
  }

  if (body === null) {
    cleanup();
    return { ok: false, failure: openRouterFailure("provider-format", "OpenRouter answered 200 with no body.") };
  }

  return guardBody(body, {
    armIdle,
    fail,
    cleanup,
    setOnFail: (handler) => {
      onFail = handler;
    },
    currentFailure,
  });
}

interface GuardHooks {
  armIdle(): void;
  fail(kind: OpenRouterFailureKind, message: string): void;
  cleanup(): void;
  setOnFail(handler: (failure: OpenRouterFailure) => void): void;
  currentFailure(): OpenRouterFailure | null;
}

/** Wraps the upstream body: forwards bytes unchanged, resets the idle deadline on model output, appends a guard event on failure. */
function guardBody(upstream: WebReadableStream<Uint8Array>, hooks: GuardHooks): OpenRouterResponse {
  const reader = upstream.getReader();
  const detector = new SseDataLineDetector();
  let settle: (outcome: OpenRouterStreamOutcome) => void = () => undefined;
  const outcome = new Promise<OpenRouterStreamOutcome>((resolve) => {
    settle = resolve;
  });
  let settled = false;
  let closed = false;
  let sink: WebReadableStreamController<Uint8Array> | null = null;
  // `closed` changes while `pull` awaits; read it through a function so it is not narrowed.
  const isClosed = (): boolean => closed;

  const finish = (result: OpenRouterStreamOutcome): void => {
    if (settled) return;
    settled = true;
    hooks.cleanup();
    settle(result);
  };

  hooks.setOnFail((failure) => {
    reader.cancel().catch(() => undefined);
    if (!closed && sink !== null) {
      closed = true;
      try {
        sink.enqueue(new web.TextEncoder().encode(formatGuardEvent(failure)));
        sink.close();
      } catch {
        // the consumer already cancelled
      }
    }
    finish({ ok: false, failure });
  });

  const body = new web.ReadableStream<Uint8Array>(
    {
      start(controller) {
        sink = controller;
      },
      async pull(controller) {
        if (closed) return;
        let result: ReadResult<Uint8Array>;
        try {
          result = await reader.read();
        } catch (error) {
          // After a deadline or abort the read rejects; that failure is already handled.
          if (hooks.currentFailure() === null) hooks.fail("network", `The stream from OpenRouter broke off (${errorName(error)}).`);
          return;
        }
        if (isClosed()) return;
        if (result.done) {
          closed = true;
          controller.close();
          finish({ ok: true });
          return;
        }
        if (detector.scan(result.value)) hooks.armIdle();
        controller.enqueue(result.value);
      },
      cancel() {
        closed = true;
        if (hooks.currentFailure() === null) hooks.fail("aborted", "The reader cancelled the stream.");
      },
    },
    // Read upstream only when the consumer asks, so bytes are never buffered here.
    { highWaterMark: 0 },
  );
  return { ok: true, body, outcome };
}

/** Reads at most MAX_ERROR_BODY_BYTES of an error body as text; null when it cannot be read. */
async function readErrorBody(body: WebReadableStream<Uint8Array>): Promise<string | null> {
  const reader = body.getReader();
  const decoder = new web.TextDecoder("utf-8");
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      const room = MAX_ERROR_BODY_BYTES - bytes;
      const chunk = result.value.length > room ? result.value.subarray(0, room) : result.value;
      bytes += chunk.length;
      text += decoder.decode(chunk, { stream: true });
      if (bytes >= MAX_ERROR_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    return text + decoder.decode();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The whole call, decoded (Node callers: the Phase 0 CLI)

export interface OpenRouterCompletion {
  /** True when the stream ended with [DONE] and no failure. */
  readonly ok: boolean;
  /** The Generation_Text: every content delta joined. */
  readonly text: string;
  readonly reasoningChars: number;
  readonly finishReason: string | null;
  /** Token counts and cost in USD, when the provider reported them. */
  readonly usage: OpenRouterUsage | null;
  readonly failure: OpenRouterFailure | null;
  readonly timing: {
    /** Milliseconds from the call to the first content or reasoning delta; null when none came. */
    readonly firstTokenMs: number | null;
    readonly totalMs: number;
  };
}

/** Makes the call and decodes it, calling `onEvent` for each event as it arrives. Never rejects. */
export async function runOpenRouterCompletion(
  options: OpenRouterRequestOptions & { readonly onEvent?: (event: OpenRouterStreamEvent) => void },
): Promise<OpenRouterCompletion> {
  const started = Date.now();
  const response = await openRouterRequest(options);
  if (!response.ok) {
    return {
      ok: false,
      text: "",
      reasoningChars: 0,
      finishReason: null,
      usage: null,
      failure: response.failure,
      timing: { firstTokenMs: null, totalMs: Date.now() - started },
    };
  }
  let firstTokenMs: number | null = null;
  const generation = await collectOpenRouterStream(response.body, (event) => {
    if (firstTokenMs === null && (event.type === "text" || event.type === "reasoning")) firstTokenMs = Date.now() - started;
    options.onEvent?.(event);
  });
  // The decoder's verdict is authoritative: every failure this layer detects
  // is also written into the stream as a guard event. Awaiting the outcome
  // only makes sure the deadlines are cleared before returning. (It reads
  // "aborted" when the decoder stopped reading right after [DONE].)
  await response.outcome;
  const failure = generation.failure;
  return {
    ok: failure === null,
    text: generation.text,
    reasoningChars: generation.reasoningChars,
    finishReason: generation.finishReason,
    usage: generation.usage,
    failure,
    timing: { firstTokenMs, totalMs: Date.now() - started },
  };
}
