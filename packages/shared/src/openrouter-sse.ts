// Decoder for OpenRouter's streamed chat-completions body (Server-Sent
// Events), used where text is needed: the Phase 0 CLI in Node, and the
// browser reading a stored raw stream at view time (task 18.2). The Worker
// never runs it on the hot path; it passes the raw bytes through (R13.4,
// R27.4, OD-2).
//
// Wire format, per https://openrouter.ai/docs/api/reference/streaming
// (checked 29 Nov 2026):
// - `data: {chat.completion.chunk}` events; text is in
//   `choices[0].delta.content`, reasoning (when the model returns it) in
//   `choices[0].delta.reasoning`.
// - Comment lines such as `: OPENROUTER PROCESSING` are keep-alives.
// - The last chunk before `data: [DONE]` carries `usage`, including `cost`
//   in USD. Usage is always included; `usage: {include: true}` is
//   deprecated and has no effect.
// - A failure after the 200 status arrives as a chunk with a top-level
//   `error` object and `finish_reason: "error"`, and then the stream ends.
//
// The request layer (openrouter.ts) adds one event of its own when it ends a
// stream early (timeout, abort, network failure): `event: its-alive-error`
// with `{kind, message}`. It is written by the Server, never by the model.
//
// The decoder is incremental and chunk-boundary safe (bytes or text, split
// anywhere, including inside a UTF-8 sequence, a CRLF or a marker), and total:
// it never throws on any input. Anything that does not follow the format
// becomes a `provider-format` failure. It yields exactly one terminal event
// (`done` or `error`) and nothing after it.

import {
  isRecord,
  type OpenRouterFailure,
  type OpenRouterFailureKind,
  OPENROUTER_FAILURE_KINDS,
  openRouterFailure,
  ownField,
  providerFailure,
  readProviderError,
} from "./openrouter-errors.ts";
import { web, type WebReadableStream, type WebTextDecoder } from "./web-platform.ts";

/** Token counts and cost from the final usage chunk; each null when the provider did not report it. */
export interface OpenRouterUsage {
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly reasoningTokens: number | null;
  /** Cost of the call in USD (OpenRouter credits), when reported. */
  readonly costUsd: number | null;
}

export type OpenRouterStreamEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly text: string }
  | { readonly type: "done"; readonly finishReason: string | null; readonly usage: OpenRouterUsage | null }
  | { readonly type: "error"; readonly failure: OpenRouterFailure; readonly usage: OpenRouterUsage | null };

/** The SSE event name the request layer uses for failures it detects itself. */
export const GUARD_EVENT_NAME = "its-alive-error";

/** Longest SSE line the decoder buffers; a longer one is a format failure. OpenRouter lines are a few hundred bytes. */
export const MAX_SSE_LINE_CHARS = 256 * 1024;

const KIND_SET: ReadonlySet<string> = new Set(OPENROUTER_FAILURE_KINDS);
const LINE_BREAK = /[\r\n]/g;

/**
 * Incremental decoder. Feed it chunks with `push`, then call `end` once.
 * Each call returns the events the input completed.
 */
export class OpenRouterStreamDecoder {
  #bytes: WebTextDecoder | null = null;
  #line = "";
  #data: string[] = [];
  #eventName = "";
  #finishReason: string | null = null;
  #usage: OpenRouterUsage | null = null;
  /** A format failure waits for one more event: a guard event right after a cut line explains it. */
  #pendingFormat: OpenRouterFailure | null = null;
  #terminal = false;
  #ended = false;
  #out: OpenRouterStreamEvent[] = [];

  /** True once a `done` or `error` event has been returned. */
  get finished(): boolean {
    return this.#terminal;
  }

  push(chunk: Uint8Array | string): OpenRouterStreamEvent[] {
    if (this.#terminal || this.#ended) return [];
    try {
      this.#feed(typeof chunk === "string" ? this.#flushBytes() + chunk : this.#decode(chunk, true));
    } catch (error) {
      this.#internalFailure(error);
    }
    return this.#take();
  }

  end(): OpenRouterStreamEvent[] {
    if (this.#ended) return [];
    this.#ended = true;
    if (this.#terminal) return [];
    try {
      this.#feed(this.#flushBytes());
      // Lenient at end of stream: a last line or event without its blank
      // line is still processed (the SSE spec would discard it).
      if (this.#line !== "") {
        const last = this.#line.endsWith("\r") ? this.#line.slice(0, -1) : this.#line;
        this.#line = "";
        this.#processLine(last);
      }
      this.#dispatch();
      if (!this.finished) {
        if (this.#pendingFormat !== null) this.#emitTerminalError(this.#pendingFormat);
        else this.#emitTerminalError(openRouterFailure("provider-format", "The stream ended before [DONE]."));
      }
    } catch (error) {
      this.#internalFailure(error);
    }
    return this.#take();
  }

  #decode(bytes: Uint8Array, stream: boolean): string {
    this.#bytes ??= new web.TextDecoder("utf-8");
    return this.#bytes.decode(bytes, { stream });
  }

  #flushBytes(): string {
    return this.#bytes === null ? "" : this.#bytes.decode();
  }

  #take(): OpenRouterStreamEvent[] {
    const out = this.#out;
    this.#out = [];
    return out;
  }

  #feed(text: string): void {
    if (text === "") return;
    let buffer = this.#line + text;
    let start = 0;
    LINE_BREAK.lastIndex = 0;
    for (;;) {
      if (this.#terminal) return;
      const match = LINE_BREAK.exec(buffer);
      if (match === null) break;
      const at = match.index;
      if (buffer[at] === "\r") {
        // A CR at the very end may be the first half of a CRLF: wait for more.
        if (at === buffer.length - 1) break;
        const next = at + 1;
        this.#processLine(buffer.slice(start, at));
        start = buffer[next] === "\n" ? next + 1 : next;
      } else {
        this.#processLine(buffer.slice(start, at));
        start = at + 1;
      }
      LINE_BREAK.lastIndex = start;
    }
    buffer = buffer.slice(start);
    if (buffer.length > MAX_SSE_LINE_CHARS) {
      this.#line = "";
      this.#emitTerminalError(openRouterFailure("provider-format", `An SSE line is longer than ${MAX_SSE_LINE_CHARS} characters.`));
      return;
    }
    this.#line = buffer;
  }

  #processLine(line: string): void {
    if (this.#terminal) return;
    if (line === "") {
      this.#dispatch();
      return;
    }
    if (line.startsWith(":")) return; // comment, e.g. ": OPENROUTER PROCESSING"
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.#data.push(value);
    else if (field === "event") this.#eventName = value;
    // `id`, `retry` and unknown fields are ignored, as the SSE spec says.
  }

  #dispatch(): void {
    if (this.#data.length === 0) {
      this.#eventName = "";
      return;
    }
    const data = this.#data.join("\n");
    const name = this.#eventName === "" ? "message" : this.#eventName;
    this.#data = [];
    this.#eventName = "";
    this.#handleEvent(name, data);
  }

  #handleEvent(name: string, data: string): void {
    if (name === GUARD_EVENT_NAME) {
      this.#pendingFormat = null;
      this.#emitTerminalError(parseGuardEvent(data));
      return;
    }
    if (this.#pendingFormat !== null) {
      this.#emitTerminalError(this.#pendingFormat);
      return;
    }
    if (name !== "message") return; // OpenRouter sends unnamed events only
    if (data === "[DONE]") {
      this.#terminal = true;
      this.#out.push({ type: "done", finishReason: this.#finishReason, usage: this.#usage });
      return;
    }
    let chunk: unknown;
    try {
      chunk = JSON.parse(data);
    } catch {
      this.#pendingFormat = openRouterFailure("provider-format", "A data event is not valid JSON.");
      return;
    }
    this.#handleChunk(chunk);
  }

  #handleChunk(chunk: unknown): void {
    if (!isRecord(chunk)) {
      this.#pendingFormat = openRouterFailure("provider-format", "A data event is not a JSON object.");
      return;
    }
    const usage = ownField(chunk, "usage");
    if (usage !== undefined && usage !== null) this.#usage = readUsage(usage);

    const topError = readProviderError(chunk, null);
    const choices = ownField(chunk, "choices");
    if (choices !== undefined && !Array.isArray(choices)) {
      this.#pendingFormat = openRouterFailure("provider-format", "`choices` is not an array.");
      return;
    }
    const choice: unknown = Array.isArray(choices) ? choices[0] : undefined;
    let choiceError: ReturnType<typeof readProviderError> = null;
    if (isRecord(choice)) {
      const delta = ownField(choice, "delta");
      if (isRecord(delta)) {
        const content = ownField(delta, "content");
        const reasoning = ownField(delta, "reasoning");
        if (typeof reasoning === "string" && reasoning !== "") this.#out.push({ type: "reasoning", text: reasoning });
        if (typeof content === "string" && content !== "") this.#out.push({ type: "text", text: content });
      }
      const finish = ownField(choice, "finish_reason");
      if (typeof finish === "string") this.#finishReason = finish;
      choiceError = readProviderError(choice, null);
    }

    const error = topError ?? choiceError;
    if (error !== null) {
      this.#emitTerminalError(providerFailure(error.facts, error.message));
    } else if (this.#finishReason === "error") {
      this.#emitTerminalError(openRouterFailure("provider-error", "The provider ended the stream with finish_reason \"error\"."));
    }
  }

  #emitTerminalError(failure: OpenRouterFailure): void {
    if (this.#terminal) return;
    this.#terminal = true;
    this.#out.push({ type: "error", failure, usage: this.#usage });
  }

  #internalFailure(error: unknown): void {
    // Unreachable in practice (e.g. a TextDecoder missing from the runtime);
    // kept so the decoder stays total.
    const name = error instanceof Error ? error.name : "error";
    this.#emitTerminalError(openRouterFailure("provider-format", `The stream could not be decoded (${name}).`));
  }
}

function parseGuardEvent(data: string): OpenRouterFailure {
  try {
    const value: unknown = JSON.parse(data);
    if (isRecord(value)) {
      const kind = ownField(value, "kind");
      const message = ownField(value, "message");
      if (typeof kind === "string" && KIND_SET.has(kind)) {
        return openRouterFailure(kind as OpenRouterFailureKind, typeof message === "string" ? message : kind);
      }
    }
  } catch {
    // fall through
  }
  return openRouterFailure("provider-format", "A guard event could not be read.");
}

function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function readUsage(value: unknown): OpenRouterUsage {
  if (!isRecord(value)) return { promptTokens: null, completionTokens: null, reasoningTokens: null, costUsd: null };
  const details = ownField(value, "completion_tokens_details");
  return {
    promptTokens: readCount(ownField(value, "prompt_tokens")),
    completionTokens: readCount(ownField(value, "completion_tokens")),
    reasoningTokens: isRecord(details) ? readCount(ownField(details, "reasoning_tokens")) : null,
    costUsd: readCount(ownField(value, "cost")),
  };
}

/** The SSE text of a guard event, as the request layer appends it. Starts with blank lines so a cut line is ended first. */
export function formatGuardEvent(failure: Pick<OpenRouterFailure, "kind" | "message">): string {
  return `\n\nevent: ${GUARD_EVENT_NAME}\ndata: ${JSON.stringify({ kind: failure.kind, message: failure.message })}\n\n`;
}

// ---------------------------------------------------------------------------
// Reading whole streams

export type StreamSource = WebReadableStream<Uint8Array | string> | AsyncIterable<Uint8Array | string>;

function isWebStream(source: StreamSource): source is WebReadableStream<Uint8Array | string> {
  return typeof (source as Partial<WebReadableStream<unknown>>).getReader === "function";
}

/**
 * Decodes a stream as it arrives. Yields text and reasoning deltas, then
 * exactly one `done` or `error` event, and never throws. A failure to read
 * the source becomes a `network` failure. Stops reading (and cancels the
 * source) once the terminal event is out, or when the consumer stops early.
 */
export async function* decodeOpenRouterStream(source: StreamSource): AsyncGenerator<OpenRouterStreamEvent, void, undefined> {
  const decoder = new OpenRouterStreamDecoder();
  let release: () => Promise<void>;
  let next: () => Promise<ReadResultOf>;
  try {
    if (isWebStream(source)) {
      const reader = source.getReader();
      release = () => reader.cancel();
      next = () => reader.read();
    } else {
      const iterator = source[Symbol.asyncIterator]();
      release = async () => {
        await iterator.return?.();
      };
      next = () => iterator.next() as Promise<ReadResultOf>;
    }
  } catch (error) {
    yield { type: "error", failure: readFailure(error), usage: null };
    return;
  }
  let sourceDone = false;
  try {
    for (;;) {
      let result: ReadResultOf;
      try {
        result = await next();
      } catch (error) {
        sourceDone = true; // an errored source needs no cancel
        yield { type: "error", failure: readFailure(error), usage: null };
        return;
      }
      let events: OpenRouterStreamEvent[];
      if (result.done === true) {
        sourceDone = true;
        events = decoder.end();
      } else if (typeof result.value === "string" || result.value instanceof Uint8Array) {
        events = decoder.push(result.value);
      } else {
        events = [{ type: "error", failure: openRouterFailure("provider-format", "The stream produced a chunk that is neither bytes nor text."), usage: null }];
      }
      for (const event of events) {
        yield event;
        if (event.type === "done" || event.type === "error") return;
      }
      if (sourceDone) return;
    }
  } finally {
    if (!sourceDone) {
      try {
        await release();
      } catch {
        // the source is already closed or errored
      }
    }
  }
}

interface ReadResultOf {
  done?: boolean;
  value?: unknown;
}

function readFailure(error: unknown): OpenRouterFailure {
  const name = error instanceof Error ? error.name : "error";
  return openRouterFailure("network", `Reading the stream failed (${name}).`);
}

/** Everything one Attempt produced, collected from its stream. */
export interface OpenRouterGeneration {
  /** The Generation_Text: all content deltas joined (R13.7). */
  readonly text: string;
  /** Characters of reasoning the model returned (not shown in the Panels). */
  readonly reasoningChars: number;
  readonly finishReason: string | null;
  readonly usage: OpenRouterUsage | null;
  /** Null when the stream ended with [DONE]. */
  readonly failure: OpenRouterFailure | null;
}

function collector(): { add(event: OpenRouterStreamEvent): void; result(): OpenRouterGeneration } {
  const parts: string[] = [];
  let reasoningChars = 0;
  let finishReason: string | null = null;
  let usage: OpenRouterUsage | null = null;
  let failure: OpenRouterFailure | null = null;
  return {
    add(event) {
      if (event.type === "text") parts.push(event.text);
      else if (event.type === "reasoning") reasoningChars += event.text.length;
      else if (event.type === "done") {
        finishReason = event.finishReason;
        usage = event.usage;
      } else {
        failure = event.failure;
        usage = event.usage;
      }
    },
    result: () => ({ text: parts.join(""), reasoningChars, finishReason, usage, failure }),
  };
}

/** Decodes a whole stream into one result, calling `onEvent` for each event as it arrives. Never throws. */
export async function collectOpenRouterStream(
  source: StreamSource,
  onEvent?: (event: OpenRouterStreamEvent) => void,
): Promise<OpenRouterGeneration> {
  const c = collector();
  for await (const event of decodeOpenRouterStream(source)) {
    c.add(event);
    if (onEvent !== undefined) {
      try {
        onEvent(event);
      } catch {
        // a faulty observer must not stop decoding
      }
    }
  }
  return c.result();
}

/** Decodes a complete stored raw stream (the Server's copy of an Attempt) synchronously. Never throws. */
export function decodeOpenRouterText(raw: string): OpenRouterGeneration {
  const decoder = new OpenRouterStreamDecoder();
  const c = collector();
  for (const event of decoder.push(raw)) c.add(event);
  for (const event of decoder.end()) c.add(event);
  return c.result();
}

// ---------------------------------------------------------------------------
// Activity detection without parsing (used by the request layer)

const DATA_FIELD = [0x64, 0x61, 0x74, 0x61, 0x3a]; // "data:"
const LF = 0x0a;
const CR = 0x0d;

/**
 * Detects, across chunk boundaries, whether a chunk starts a new `data:`
 * line: a model chunk, as opposed to a keep-alive comment. The request layer
 * resets its idle deadline on this signal (R13.5, R13.6). It does no
 * decoding or JSON parsing, and it does not visit every byte: once a `data:`
 * line is found, only the chunk's last line matters for the next chunk, and
 * that line is found by walking back from the end. An OpenRouter chunk
 * starts with `data:` and ends with a blank line, so a typical chunk costs a
 * few byte reads however long its JSON is. This keeps the Worker's CPU cost
 * for a 2,000-token stream far inside its 10 ms limit (R27.4; task 18.4
 * measures it).
 */
export class SseDataLineDetector {
  /** Characters of "data:" matched on the current line; -1 once the line cannot match. */
  #matched = 0;

  scan(bytes: Uint8Array): boolean {
    const length = bytes.length;
    let matched = this.#matched;
    let at = 0;
    let found = false;
    // Match "data:" at the start of each line until one matches or the chunk ends.
    for (;;) {
      if (matched >= 0) {
        while (at < length && matched < DATA_FIELD.length) {
          const byte = bytes[at];
          if (byte === LF || byte === CR) break;
          if (byte !== DATA_FIELD[matched]) {
            matched = -1;
            break;
          }
          matched += 1;
          at += 1;
        }
        if (matched === DATA_FIELD.length) {
          found = true;
          matched = -1;
          break;
        }
      }
      // Move to the start of the next line, if this chunk has one.
      while (at < length && bytes[at] !== LF && bytes[at] !== CR) at += 1;
      if (at >= length) break;
      at += 1;
      matched = 0;
    }
    if (found) {
      // Only the state at the end of the chunk is still needed: find its last line.
      let last = length - 1;
      while (last >= at && bytes[last] !== LF && bytes[last] !== CR) last -= 1;
      if (last >= at) {
        matched = 0;
        for (let i = last + 1; i < length && matched >= 0 && matched < DATA_FIELD.length; i += 1) {
          matched = bytes[i] === DATA_FIELD[matched] ? matched + 1 : -1;
        }
        if (matched === DATA_FIELD.length) matched = -1;
      }
    }
    this.#matched = matched;
    return found;
  }
}
