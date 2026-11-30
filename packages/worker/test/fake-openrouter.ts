// A fake OpenRouter for the Generator's tests (task 18.3), injected through
// `createRoutes({ openRouterFetch })`. It records every call like the
// upstream spy and answers with a scripted SSE body: the events of a stream
// built in OpenRouter's documented format (@its-alive/shared/testing/
// openrouter-stream), sent chunk by chunk with real pauses, optionally
// hanging. It behaves like the platform fetch on abort: a pending call
// rejects with the signal's reason and a body being read errors with it.
// No test reaches the real endpoint and no key exists.

import type { FetchFn } from "../src/db.ts";
import { UpstreamSpy, type RecordedCall } from "./upstream-spy.ts";

export interface StreamScript {
  /** SSE events (or any text), sent in order. */
  readonly events: readonly string[];
  /** Real milliseconds to wait before each chunk. Default 0. */
  readonly gapMs?: number;
  /** After this many chunks the body sends nothing more and never ends (until aborted). */
  readonly hangAfter?: number;
  /** Re-cuts the bytes into chunks of this size, so events split across chunks. Default: one chunk per event. */
  readonly chunkBytes?: number;
  /** Real milliseconds before the response headers arrive, or "hang" to never answer. Default 0. */
  readonly headersAfterMs?: number | "hang";
}

const encoder = new TextEncoder();

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("The operation was aborted.", "AbortError");
}

/** Resolves after `ms`, or rejects with the signal's reason when it aborts first. */
function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      if (signal !== undefined) reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Never resolves; rejects with the signal's reason when it aborts. */
function hang(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal === undefined) return;
    if (signal.aborted) reject(abortReason(signal));
    signal.addEventListener("abort", () => {
      reject(abortReason(signal));
    }, { once: true });
  });
}

function chunksOf(script: StreamScript): Uint8Array[] {
  if (script.chunkBytes === undefined) return script.events.map((event) => encoder.encode(event));
  const all = encoder.encode(script.events.join(""));
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < all.length; at += script.chunkBytes) chunks.push(all.subarray(at, at + script.chunkBytes));
  return chunks;
}

/** A body that sends the script's chunks and errors with the abort reason if the call is cancelled. */
export function scriptedBody(script: StreamScript, signal: AbortSignal | undefined): ReadableStream<Uint8Array> {
  const chunks = chunksOf(script);
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (script.hangAfter !== undefined && sent >= script.hangAfter) await hang(signal);
        if (sent >= chunks.length) {
          controller.close();
          return;
        }
        if ((script.gapMs ?? 0) > 0) await wait(script.gapMs ?? 0, signal);
        else if (signal?.aborted === true) throw abortReason(signal);
        const chunk = chunks[sent];
        sent += 1;
        if (chunk !== undefined) controller.enqueue(chunk);
      } catch (error) {
        controller.error(error);
      }
    },
  });
}

export class FakeOpenRouter {
  readonly spy = new UpstreamSpy(() => new Response("no OpenRouter answer configured", { status: 599 }));

  get fetch(): FetchFn {
    return this.spy.fetch;
  }

  get calls(): readonly RecordedCall[] {
    return this.spy.calls;
  }

  /** The signal of the latest call, to see whether the Server cancelled it. */
  get lastSignal(): AbortSignal | undefined {
    return this.spy.calls.at(-1)?.init?.signal ?? undefined;
  }

  /** The parsed JSON body of call `index`. */
  requestBody(index = 0): { model: string; messages: { role: string; content: string }[]; stream: boolean; max_tokens: number; reasoning: unknown } {
    const body = this.spy.calls[index]?.init?.body;
    if (typeof body !== "string") throw new Error(`call ${String(index)} has no string body`);
    return JSON.parse(body) as ReturnType<FakeOpenRouter["requestBody"]>;
  }

  /** Answers every call with 200 and the scripted stream. */
  streams(script: StreamScript): void {
    this.spy.answer = async (_url, init) => {
      const signal = init?.signal ?? undefined;
      const delay = script.headersAfterMs;
      if (delay === "hang") await hang(signal);
      else if (delay !== undefined && delay > 0) await wait(delay, signal);
      return new Response(scriptedBody(script, signal), {
        status: 200,
        headers: { "Content-Type": "text/event-stream", "X-Generation-Id": "gen-upstream-header", "Set-Cookie": "provider-session=upstream-cookie" },
      });
    };
  }

  /** Answers every call with an error status and body, plus headers a provider might send. */
  fails(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): void {
    this.spy.answer = () =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
  }

  /** Rejects every call as a network failure. */
  unreachable(): void {
    this.spy.answer = () => Promise.reject(new TypeError("fetch failed"));
  }
}
