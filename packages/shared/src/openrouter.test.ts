import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attemptKindFor,
  buildOpenRouterRequestBody,
  GENERATION_MAX_TOKENS,
  OPENROUTER_CHAT_COMPLETIONS_URL,
  OpenRouterKey,
  openRouterRequest,
  runOpenRouterCompletion,
  type ChatMessage,
} from "./openrouter.ts";
import { decodeOpenRouterText, GUARD_EVENT_NAME } from "./openrouter-sse.ts";
import { web, type WebAbortSignal, type WebFetch, type WebFetchInit, type WebReadableStream } from "./web-platform.ts";

// A fake transport stands in for the network: it answers with scripted
// statuses and bodies on a fake clock and behaves like fetch on abort (the
// pending call or body read rejects with an AbortError). The client code
// under test is real.

type Step = { wait: number; text?: string } | "hang";

interface FakeTransport {
  fetch: WebFetch;
  calls: { url: string; init: WebFetchInit }[];
  aborted(): boolean;
}

function abortError(): Error {
  const error = new Error("This operation was aborted");
  error.name = "AbortError";
  return error;
}

function sleep(ms: number, signal: WebAbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    if (ms === 0) {
      resolve();
      return;
    }
    const timer = web.setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      web.clearTimeout(timer);
      reject(abortError());
    }, { once: true });
  });
}

function hang(signal: WebAbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => {
      reject(abortError());
    }, { once: true });
  });
}

function scriptedBody(steps: readonly Step[], signal: WebAbortSignal): WebReadableStream<Uint8Array> {
  let i = 0;
  const encoder = new web.TextEncoder();
  return new web.ReadableStream<Uint8Array>({
    async pull(controller) {
      const step = steps[i];
      i += 1;
      if (step === undefined) {
        controller.close();
        return;
      }
      if (step === "hang") {
        await hang(signal);
        return;
      }
      await sleep(step.wait, signal);
      if (step.text !== undefined) controller.enqueue(encoder.encode(step.text));
    },
  });
}

function fakeTransport(status: number, steps: readonly Step[], options: { headersAfterMs?: number | "hang"; reject?: boolean } = {}): FakeTransport {
  const calls: FakeTransport["calls"] = [];
  let signal: WebAbortSignal | null = null;
  return {
    calls,
    aborted: () => signal?.aborted === true,
    fetch: async (url, init) => {
      calls.push({ url, init });
      signal = init.signal;
      if (options.reject === true) throw new TypeError("fetch failed");
      if (options.headersAfterMs === "hang") await hang(init.signal);
      else await sleep(options.headersAfterMs ?? 0, init.signal);
      return { status, body: scriptedBody(steps, init.signal) };
    },
  };
}

function chunk(content: string): string {
  return `data: ${JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
}
const usageChunk = `data: ${JSON.stringify({
  object: "chat.completion.chunk",
  choices: [{ index: 0, delta: { content: "" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 900, completion_tokens: 600, cost: 0.0031 },
})}\n\n`;
const keepAlive = ": OPENROUTER PROCESSING\n\n";

const key = new OpenRouterKey("test-key-for-unit-tests-only");
const messages: ChatMessage[] = [
  { role: "system", content: "You write creatures." },
  { role: "user", content: "Combine A and B." },
];
const model = "example/model-1";

async function readAll(stream: WebReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new web.TextDecoder();
  let text = "";
  for (;;) {
    const result = await reader.read();
    if (result.done) return text + decoder.decode();
    text += decoder.decode(result.value, { stream: true });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the request", () => {
  it("makes one streamed call with max_tokens 2000, low reasoning effort, the model id and attribution headers", async () => {
    const transport = fakeTransport(200, [{ wait: 10, text: chunk("hi") }, { wait: 10, text: "data: [DONE]\n\n" }]);
    const pending = runOpenRouterCompletion({ key, model, messages, attemptKind: "first", fetch: transport.fetch });
    await vi.advanceTimersByTimeAsync(100);
    await pending;

    expect(transport.calls).toHaveLength(1);
    const call = transport.calls[0];
    expect(call?.url).toBe(OPENROUTER_CHAT_COMPLETIONS_URL);
    expect(call?.init.method).toBe("POST");
    expect(JSON.parse(call?.init.body ?? "")).toEqual({
      model,
      messages,
      stream: true,
      max_tokens: GENERATION_MAX_TOKENS,
      reasoning: { effort: "low" },
    });
    expect(GENERATION_MAX_TOKENS).toBe(2000);
    expect(call?.init.headers).toMatchObject({
      Authorization: "Bearer test-key-for-unit-tests-only",
      "Content-Type": "application/json",
      "HTTP-Referer": expect.stringMatching(/^https:\/\//) as unknown,
      "X-OpenRouter-Title": "IT'S ALIVE!",
      "X-Title": "IT'S ALIVE!",
    });
  });

  it("refuses a malformed model id or an empty prompt without calling", async () => {
    const transport = fakeTransport(200, []);
    const badModel = await openRouterRequest({ key, model: "bad model\n", messages, attemptKind: "first", fetch: transport.fetch });
    const noMessages = await openRouterRequest({ key, model, messages: [], attemptKind: "first", fetch: transport.fetch });
    expect(badModel).toMatchObject({ ok: false, failure: { kind: "bad-request" } });
    expect(noMessages).toMatchObject({ ok: false, failure: { kind: "bad-request" } });
    expect(transport.calls).toHaveLength(0);
  });

  it("maps attempt numbers to deadline kinds", () => {
    expect(attemptKindFor(0)).toBe("first");
    expect(attemptKindFor(1)).toBe("repair");
    expect(attemptKindFor(2)).toBe("repair");
  });

  it("builds the body from the given messages only", () => {
    expect(JSON.parse(buildOpenRouterRequestBody(model, messages))).toHaveProperty("messages", messages);
  });
});

describe("the pass-through stream", () => {
  it("forwards the upstream bytes unchanged and reports a clean outcome", async () => {
    const upstream = [keepAlive, chunk("@@REQUIREMENTS@@\n"), keepAlive, chunk("WHEN ü"), usageChunk, "data: [DONE]\n\n"];
    const transport = fakeTransport(200, upstream.map((text) => ({ wait: 500, text })));
    const pending = (async () => {
      const response = await openRouterRequest({ key, model, messages, attemptKind: "first", fetch: transport.fetch });
      if (!response.ok) throw new Error("expected a stream");
      return { raw: await readAll(response.body), outcome: await response.outcome };
    })();
    await vi.advanceTimersByTimeAsync(5_000);
    const { raw, outcome } = await pending;
    expect(raw).toBe(upstream.join(""));
    expect(outcome).toEqual({ ok: true });
  });
});

describe("pre-stream errors", () => {
  it("maps 402 to the credit-limit category and never returns the key, even when the provider echoes it", async () => {
    const echoKey = new OpenRouterKey(`${["sk", "or", "v1", ""].join("-")}${"ab12".repeat(16)}`);
    const body = JSON.stringify({ error: { code: 402, message: `Insufficient credits for key ${echoKey.reveal()}` } });
    const transport = fakeTransport(402, [{ wait: 0, text: body }]);
    const pending = openRouterRequest({ key: echoKey, model, messages, attemptKind: "first", fetch: transport.fetch });
    await vi.advanceTimersByTimeAsync(10);
    const response = await pending;
    expect(response).toMatchObject({
      ok: false,
      failure: { kind: "credit-limit", errorType: "provider-credit-limit", status: 402 },
    });
    expect(JSON.stringify(response)).not.toContain(echoKey.reveal());
    expect(JSON.stringify(response)).not.toContain("ab12ab12");
  });

  it("maps a spent key limit (403 with limit_source) to the credit-limit category", async () => {
    const body = JSON.stringify({ error: { code: 403, message: "Key limit exceeded", metadata: { limit_source: "openrouter_key_limit" } } });
    const transport = fakeTransport(403, [{ wait: 0, text: body }]);
    const pending = openRouterRequest({ key, model, messages, attemptKind: "first", fetch: transport.fetch });
    await vi.advanceTimersByTimeAsync(10);
    expect(await pending).toMatchObject({ ok: false, failure: { kind: "credit-limit" } });
  });

  it("maps 429, 503 and a body that is not JSON", async () => {
    for (const [status, text, kind] of [
      [429, '{"error":{"code":429,"message":"slow down"}}', "rate-limited"],
      [503, '{"error":{"code":503,"message":"no provider"}}', "provider-unavailable"],
      [502, "<html>Bad gateway</html>", "provider-unavailable"],
    ] as const) {
      const transport = fakeTransport(status, [{ wait: 0, text }]);
      const pending = openRouterRequest({ key, model, messages, attemptKind: "first", fetch: transport.fetch });
      await vi.advanceTimersByTimeAsync(10);
      expect(await pending, String(status)).toMatchObject({ ok: false, failure: { kind, errorType: "provider-error", status } });
    }
  });

  it("reports a failed fetch as a network failure", async () => {
    const transport = fakeTransport(200, [], { reject: true });
    expect(await openRouterRequest({ key, model, messages, attemptKind: "first", fetch: transport.fetch })).toMatchObject({
      ok: false,
      failure: { kind: "network", errorType: "provider-error" },
    });
  });
});

describe("deadlines and cancellation", () => {
  it("ends the Attempt after 10 s without a token, even while keep-alive comments arrive", async () => {
    const transport = fakeTransport(200, [{ wait: 1_000, text: chunk("start") }, ...Array.from({ length: 10 }, () => ({ wait: 3_000, text: keepAlive }))]);
    const pending = (async () => {
      const response = await openRouterRequest({ key, model, messages, attemptKind: "first", fetch: transport.fetch });
      if (!response.ok) throw new Error("expected a stream");
      return { raw: await readAll(response.body), outcome: await response.outcome };
    })();
    await vi.advanceTimersByTimeAsync(10_999);
    expect(transport.aborted()).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const { raw, outcome } = await pending;

    expect(transport.aborted()).toBe(true);
    expect(outcome).toMatchObject({ ok: false, failure: { kind: "idle-timeout", errorType: "generation-timeout" } });
    expect(raw).toContain(`event: ${GUARD_EVENT_NAME}`);
    // The stored copy of these bytes explains itself to the browser's decoder.
    expect(decodeOpenRouterText(raw)).toMatchObject({ text: "start", failure: { kind: "idle-timeout" } });
  });

  it("ends a repair Attempt after 30 s in total although tokens keep coming", async () => {
    const transport = fakeTransport(200, Array.from({ length: 20 }, () => ({ wait: 5_000, text: chunk("x") })));
    const pending = runOpenRouterCompletion({ key, model, messages, attemptKind: "repair", fetch: transport.fetch });
    await vi.advanceTimersByTimeAsync(30_001);
    const result = await pending;
    expect(result.failure).toMatchObject({ kind: "total-timeout", errorType: "generation-timeout" });
    expect(result.text).toBe("xxxxx");
    expect(transport.aborted()).toBe(true);
  });

  it("gives a first Attempt 45 s in total", async () => {
    const transport = fakeTransport(200, Array.from({ length: 20 }, () => ({ wait: 5_000, text: chunk("x") })));
    const pending = runOpenRouterCompletion({ key, model, messages, attemptKind: "first", fetch: transport.fetch });
    await vi.advanceTimersByTimeAsync(44_000);
    expect(transport.aborted()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_001);
    expect((await pending).failure?.kind).toBe("total-timeout");
  });

  it("applies the idle deadline while waiting for the response headers", async () => {
    const transport = fakeTransport(200, [], { headersAfterMs: "hang" });
    const pending = openRouterRequest({ key, model, messages, attemptKind: "first", fetch: transport.fetch });
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await pending).toMatchObject({ ok: false, failure: { kind: "idle-timeout" } });
    expect(transport.aborted()).toBe(true);
  });

  it("uses replacement deadlines when a caller passes them, for both the idle and the total limit", async () => {
    const idle = fakeTransport(200, [{ wait: 10, text: chunk("a") }, "hang"]);
    const idlePending = runOpenRouterCompletion({ key, model, messages, attemptKind: "first", fetch: idle.fetch, deadlines: { totalMs: 1_000, idleMs: 200 } });
    await vi.advanceTimersByTimeAsync(209);
    expect(idle.aborted()).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect((await idlePending).failure?.kind).toBe("idle-timeout");

    const total = fakeTransport(200, Array.from({ length: 20 }, () => ({ wait: 100, text: chunk("x") })));
    const totalPending = runOpenRouterCompletion({ key, model, messages, attemptKind: "repair", fetch: total.fetch, deadlines: { totalMs: 450, idleMs: 200 } });
    await vi.advanceTimersByTimeAsync(451);
    expect((await totalPending).failure?.kind).toBe("total-timeout");
  });

  it("refuses unusable replacement deadlines without calling", async () => {
    for (const deadlines of [{ totalMs: 0, idleMs: 10 }, { totalMs: 10, idleMs: -1 }, { totalMs: Number.NaN, idleMs: 10 }, { totalMs: 10, idleMs: 1.5 }]) {
      const transport = fakeTransport(200, []);
      expect(await openRouterRequest({ key, model, messages, attemptKind: "first", fetch: transport.fetch, deadlines })).toMatchObject({ ok: false, failure: { kind: "bad-request" } });
      expect(transport.calls).toHaveLength(0);
    }
  });

  it("cancels the model call when the caller's signal fires mid-stream", async () => {
    const caller = new web.AbortController();
    const transport = fakeTransport(200, [{ wait: 100, text: chunk("a") }, "hang"]);
    const pending = runOpenRouterCompletion({ key, model, messages, attemptKind: "first", fetch: transport.fetch, signal: caller.signal });
    await vi.advanceTimersByTimeAsync(2_000);
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    const result = await pending;
    expect(transport.aborted()).toBe(true);
    expect(result.failure).toMatchObject({ kind: "aborted", errorType: "lost-connection" });
  });

  it("does not call at all when the signal has already fired", async () => {
    const caller = new web.AbortController();
    caller.abort();
    const transport = fakeTransport(200, []);
    expect(await openRouterRequest({ key, model, messages, attemptKind: "first", fetch: transport.fetch, signal: caller.signal })).toMatchObject({
      ok: false,
      failure: { kind: "aborted" },
    });
    expect(transport.calls).toHaveLength(0);
  });

  it("cancels upstream when the reader of the body cancels it", async () => {
    const transport = fakeTransport(200, [{ wait: 100, text: chunk("a") }, "hang"]);
    const pending = openRouterRequest({ key, model, messages, attemptKind: "first", fetch: transport.fetch });
    await vi.advanceTimersByTimeAsync(10);
    const response = await pending;
    if (!response.ok) throw new Error("expected a stream");
    await response.body.cancel();
    expect(await response.outcome).toMatchObject({ ok: false, failure: { kind: "aborted" } });
    expect(transport.aborted()).toBe(true);
  });
});

describe("runOpenRouterCompletion", () => {
  it("collects the Generation_Text, usage and cost, and the time to first token", async () => {
    const transport = fakeTransport(200, [
      { wait: 1_200, text: keepAlive },
      { wait: 300, text: chunk("@@REQUIREMENTS@@\n") },
      { wait: 200, text: chunk("WHEN") },
      { wait: 100, text: usageChunk },
      { wait: 0, text: "data: [DONE]\n\n" },
    ]);
    const seen: string[] = [];
    const pending = runOpenRouterCompletion({
      key,
      model,
      messages,
      attemptKind: "first",
      fetch: transport.fetch,
      onEvent: (event) => seen.push(event.type),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await pending;
    expect(result).toMatchObject({
      ok: true,
      text: "@@REQUIREMENTS@@\nWHEN",
      finishReason: "stop",
      usage: { promptTokens: 900, completionTokens: 600, costUsd: 0.0031 },
      failure: null,
      timing: { firstTokenMs: 1_500, totalMs: 1_800 },
    });
    expect(seen).toEqual(["text", "text", "done"]);
  });
});

describe("OpenRouterKey", () => {
  it("never shows the key in its string, JSON or inspect forms", () => {
    const secret = "test-key-for-unit-tests-only";
    const inspect = (key as unknown as Record<symbol, () => string>)[Symbol.for("nodejs.util.inspect.custom")];
    const custom = inspect?.call(key) ?? "";
    expect(custom).toBe("[OpenRouterKey redacted]");
    for (const form of [String(key), JSON.stringify({ key }), custom]) expect(form).not.toContain(secret);
    expect(key.reveal()).toBe(secret);
  });

  it("rejects an empty key without echoing anything", () => {
    expect(() => new OpenRouterKey("  ")).toThrow(/empty/);
    expect(() => new OpenRouterKey("abc def")).toThrow(/header/);
  });
});
