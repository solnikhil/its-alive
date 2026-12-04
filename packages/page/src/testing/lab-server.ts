// Test support: the Server's HTTP contract for the run session tests, at the
// fetch boundary (design.md "HTTP interface", "/api/publish"; shared
// API_ERRORS). /api/run answers a RunResponse the test chooses;
// /api/generate answers each Attempt as the test scripts it: a 200 SSE
// stream in OpenRouter's documented chunk format built by the shared stream
// fixture (@its-alive/shared/testing/openrouter-stream), an ApiErrorBody
// refusal with the code's real status, a stream that never ends, or no
// answer at all; /api/publish answers 200 or a scripted refusal, the same
// for every call or scripted call by call. Every
// request is recorded with its parsed JSON body, and an aborted request
// fails as fetch does.
//
// It stands in for the Worker only where the agent sandbox cannot run it
// (no listen()); the Worker's own handlers are tested against the same
// contract in packages/worker. Never imported by shipped code.

import { API_ERRORS, type ApiErrorCode, type JsonValue, type RunResponse } from "@its-alive/shared";
import { constructOpenRouterStream, midStreamErrorEvent } from "@its-alive/shared/testing/openrouter-stream";

export type GenerateScript =
  | { readonly kind: "stream"; readonly text: string }
  | { readonly kind: "stream-error"; readonly textBefore: string; readonly code: number; readonly message: string }
  | { readonly kind: "refuse"; readonly code: ApiErrorCode; readonly reason?: string }
  | { readonly kind: "hang" }
  | { readonly kind: "no-answer" };

export interface RecordedRequest {
  readonly path: string;
  readonly method: string;
  readonly body: JsonValue | null;
}

export interface LabServerOptions {
  readonly run: RunResponse | { readonly refuse: ApiErrorCode };
  /** One script per /api/generate call, in order. */
  readonly generate: readonly GenerateScript[];
  /** One refusal for every /api/publish call, or one script per call in order (the last repeats); none: 200. */
  readonly publish?: PublishScript | readonly PublishScript[];
}

export type PublishScript = { readonly refuse: ApiErrorCode; readonly reason?: string } | { readonly accept: true };

export class LabServer {
  readonly requests: RecordedRequest[] = [];
  readonly #options: LabServerOptions;
  #generateCalls = 0;
  #publishCalls = 0;

  constructor(options: LabServerOptions) {
    this.#options = options;
  }

  readonly fetch = async (path: string, init: RequestInit): Promise<Response> => {
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as JsonValue) : null;
    this.requests.push({ path, method: init.method ?? "GET", body });
    const signal = init.signal ?? undefined;
    if (signal?.aborted === true) throw abortError();
    switch (path) {
      case "/api/run": {
        const run = this.#options.run;
        return "refuse" in run ? refusal(run.refuse) : json(200, run);
      }
      case "/api/generate":
        return this.#generate(signal);
      case "/api/publish": {
        const scripts = this.#options.publish;
        const call = this.#publishCalls++;
        const publish = scripts === undefined || "refuse" in scripts || "accept" in scripts ? scripts : scripts[Math.min(call, scripts.length - 1)];
        if (publish !== undefined && "refuse" in publish) return refusal(publish.refuse, publish.reason);
        const request = body as { runId: string; state: string };
        return json(200, { runId: request.runId, state: request.state });
      }
      default:
        return refusal("not-found");
    }
  };

  /** The JSON bodies sent to one path, in order. */
  bodies(path: string): (JsonValue | null)[] {
    return this.requests.filter((request) => request.path === path).map((request) => request.body);
  }

  #generate(signal: AbortSignal | undefined): Promise<Response> {
    const script = this.#options.generate[this.#generateCalls++];
    if (script === undefined) throw new Error(`the test scripted ${String(this.#options.generate.length)} generation(s), not ${String(this.#generateCalls)}`);
    switch (script.kind) {
      case "stream":
        return Promise.resolve(sse(constructOpenRouterStream({ text: script.text }), signal));
      case "stream-error": {
        const events = constructOpenRouterStream({ text: script.textBefore }).slice(0, -2);
        events.push(midStreamErrorEvent({ code: script.code, message: script.message }));
        return Promise.resolve(sse(events, signal));
      }
      case "refuse":
        return Promise.resolve(refusal(script.code, script.reason));
      case "hang":
        return Promise.resolve(sse(null, signal));
      case "no-answer":
        return Promise.reject(new TypeError("Failed to fetch"));
    }
  }
}

function abortError(): Error {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

function refusal(code: ApiErrorCode, reason?: string): Response {
  const { status, message } = API_ERRORS[code];
  const extra = code === "quota-exceeded" ? { resetsAt: "2026-12-02T00:00:00.000Z" } : {};
  return json(status, { error: { code, message, ...(reason === undefined ? {} : { reason }), ...extra } });
}

/** A 200 event stream of `events` (null: one that never ends), which fails when `signal` aborts, as a fetch body does. */
function sse(events: readonly string[] | null, signal: AbortSignal | undefined): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener("abort", () => {
        try {
          controller.error(abortError());
        } catch {
          // already closed
        }
      });
      if (events === null) return;
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}
