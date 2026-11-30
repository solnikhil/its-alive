import { describe, expect, it } from "vitest";
import {
  collectOpenRouterStream,
  decodeOpenRouterStream,
  decodeOpenRouterText,
  formatGuardEvent,
  MAX_SSE_LINE_CHARS,
  OpenRouterStreamDecoder,
  SseDataLineDetector,
  type OpenRouterStreamEvent,
} from "./openrouter-sse.ts";
import { web } from "./web-platform.ts";

// Chunks in the shapes https://openrouter.ai/docs/api/reference/streaming documents.
function chunk(content: string, extra: Record<string, unknown> = {}): string {
  return `data: ${JSON.stringify({
    id: "gen-1",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
    ...extra,
  })}\n\n`;
}
const usageChunk = `data: ${JSON.stringify({
  id: "gen-1",
  object: "chat.completion.chunk",
  choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: "stop", native_finish_reason: "stop" }],
  usage: { prompt_tokens: 194, completion_tokens: 2, completion_tokens_details: { reasoning_tokens: 0 }, cost: 0.00042 },
})}\n\n`;
const done = "data: [DONE]\n\n";

const goodStream = [
  ": OPENROUTER PROCESSING\n\n",
  chunk("@@REQUIREMENTS@@\nWHEN ü "),
  ": OPENROUTER PROCESSING\n\n",
  chunk("THE SYSTEM SHALL 🧪\n"),
  usageChunk,
  done,
].join("");

function decodeChunks(chunks: readonly (string | Uint8Array)[]): OpenRouterStreamEvent[] {
  const decoder = new OpenRouterStreamDecoder();
  const events: OpenRouterStreamEvent[] = [];
  for (const c of chunks) events.push(...decoder.push(c));
  events.push(...decoder.end());
  return events;
}

/** Text deltas are merged so results compare independently of how the input was cut. */
function normalise(events: readonly OpenRouterStreamEvent[]): unknown[] {
  const out: unknown[] = [];
  for (const event of events) {
    const last = out.at(-1) as { type?: string; text?: string } | undefined;
    if ((event.type === "text" || event.type === "reasoning") && last?.type === event.type) {
      last.text = `${last.text ?? ""}${event.text}`;
    } else {
      out.push({ ...event });
    }
  }
  return out;
}

const encode = (text: string): Uint8Array => new web.TextEncoder().encode(text);

describe("OpenRouterStreamDecoder", () => {
  it("yields content deltas, skips keep-alive comments, and ends with usage and cost", () => {
    const result = decodeOpenRouterText(goodStream);
    expect(result).toEqual({
      text: "@@REQUIREMENTS@@\nWHEN ü THE SYSTEM SHALL 🧪\n",
      reasoningChars: 0,
      finishReason: "stop",
      usage: { promptTokens: 194, completionTokens: 2, reasoningTokens: 0, costUsd: 0.00042 },
      failure: null,
    });
  });

  it("gives the same events for every split of the text into two chunks", () => {
    const whole = normalise(decodeChunks([goodStream]));
    for (let at = 0; at <= goodStream.length; at += 1) {
      expect(normalise(decodeChunks([goodStream.slice(0, at), goodStream.slice(at)])), `split at ${at}`).toEqual(whole);
    }
  });

  it("gives the same events for every split of the bytes, including inside UTF-8 sequences", () => {
    const bytes = encode(goodStream);
    const whole = normalise(decodeChunks([bytes]));
    for (let at = 0; at <= bytes.length; at += 1) {
      expect(normalise(decodeChunks([bytes.subarray(0, at), bytes.subarray(at)])), `split at ${at}`).toEqual(whole);
    }
  });

  it("treats CRLF and lone CR as line breaks, also when split between chunks", () => {
    const crlf = goodStream.replaceAll("\n", "\r\n");
    const cr = goodStream.replaceAll("\n", "\r");
    const expected = normalise(decodeChunks([goodStream]));
    expect(normalise(decodeChunks([crlf]))).toEqual(expected);
    expect(normalise(decodeChunks([cr]))).toEqual(expected);
    const at = crlf.indexOf("\r\n") + 1; // between the CR and the LF
    expect(normalise(decodeChunks([crlf.slice(0, at), crlf.slice(at)]))).toEqual(expected);
  });

  it("joins multi-line data fields and accepts a field without the optional space", () => {
    const multiLine = `data:{"choices":\ndata: [{"delta":{"content":"hi"}}]}\n\n${done}`;
    expect(decodeOpenRouterText(multiLine)).toMatchObject({ text: "hi", failure: null });
  });

  it("reports reasoning separately and never as text", () => {
    const reasoning = `data: ${JSON.stringify({ choices: [{ delta: { content: "", reasoning: "thinking" } }] })}\n\n`;
    const result = decodeOpenRouterText(`${reasoning}${chunk("x")}${done}`);
    expect(result.text).toBe("x");
    expect(result.reasoningChars).toBe("thinking".length);
  });

  it("ends with an error on a mid-stream error chunk and yields nothing after it", () => {
    const error = `data: ${JSON.stringify({
      id: "gen-1",
      object: "chat.completion.chunk",
      error: { code: 429, message: "Rate limit exceeded", metadata: { error_type: "rate_limit_exceeded" } },
      choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
    })}\n\n`;
    const events = decodeChunks([chunk("partial"), error, chunk("after"), done]);
    expect(events.map((e) => e.type)).toEqual(["text", "error"]);
    const last = events.at(-1);
    expect(last?.type === "error" && last.failure).toMatchObject({
      kind: "rate-limited",
      errorType: "provider-error",
      status: 429,
      providerErrorType: "rate_limit_exceeded",
    });
  });

  it("maps a mid-stream credit error to the credit-limit category", () => {
    const error = `data: ${JSON.stringify({ error: { code: 402, message: "Insufficient credits" }, choices: [{ delta: { content: "" }, finish_reason: "error" }] })}\n\n`;
    expect(decodeOpenRouterText(error).failure).toMatchObject({ kind: "credit-limit", errorType: "provider-credit-limit" });
  });

  it("fails on finish_reason error without an error object", () => {
    const text = `data: ${JSON.stringify({ choices: [{ delta: { content: "" }, finish_reason: "error" }] })}\n\n`;
    expect(decodeOpenRouterText(text).failure?.kind).toBe("provider-error");
  });

  it("fails with provider-format on an unparseable data event", () => {
    expect(decodeOpenRouterText(`${chunk("a")}data: {"choices":\n\n${done}`).failure).toMatchObject({
      kind: "provider-format",
      errorType: "provider-error",
    });
  });

  it("fails with provider-format when the stream ends before [DONE]", () => {
    const result = decodeOpenRouterText(chunk("cut off"));
    expect(result.text).toBe("cut off");
    expect(result.failure?.kind).toBe("provider-format");
  });

  it("lets a guard event explain a line the request layer cut short", () => {
    const cut = `${chunk("a")}data: {"choices":[{"del`;
    const guarded = `${cut}${formatGuardEvent({ kind: "idle-timeout", message: "The model sent no new token for 10 s." })}`;
    expect(decodeOpenRouterText(guarded).failure).toMatchObject({ kind: "idle-timeout", errorType: "generation-timeout" });
    expect(decodeOpenRouterText(guarded).text).toBe("a");
  });

  it("accepts a final [DONE] without its blank line", () => {
    expect(decodeOpenRouterText(`${chunk("a")}data: [DONE]`).failure).toBeNull();
  });

  it("fails instead of buffering an endless line", () => {
    const decoder = new OpenRouterStreamDecoder();
    const events = [...decoder.push(`data: ${"x".repeat(MAX_SSE_LINE_CHARS)}`), ...decoder.end()];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", failure: { kind: "provider-format" } });
  });

  it("never throws and always ends with exactly one terminal event", () => {
    const hostile = [
      "",
      "\r",
      "data: null\n\n",
      "data: 42\n\n",
      'data: {"choices": 5}\n\n',
      'data: {"choices": [null, 1]}\n\ndata: [DONE]\n\n',
      'data: {"error": "string"}\n\ndata: [DONE]\n\n',
      'data: {"__proto__": {"error": {"code": 402}}}\n\ndata: [DONE]\n\n',
      'event: its-alive-error\ndata: {"kind":"no-such-kind"}\n\n',
      "event: its-alive-error\ndata: not json\n\n",
      "\u0000\u0001\ud800data:\n\n",
      ":".repeat(1000),
    ];
    for (const input of hostile) {
      const events = decodeChunks([input]);
      const terminal = events.filter((e) => e.type === "done" || e.type === "error");
      expect(terminal, JSON.stringify(input)).toHaveLength(1);
      expect(events.at(-1), JSON.stringify(input)).toBe(terminal[0]);
    }
  });

  it("does not read an error object through the prototype", () => {
    const result = decodeOpenRouterText('data: {"__proto__": {"error": {"code": 402}}}\n\ndata: [DONE]\n\n');
    expect(result.failure).toBeNull();
  });
});

describe("decodeOpenRouterStream", () => {
  function streamOf(chunks: readonly (string | Uint8Array)[], failAtEnd = false): { stream: ReturnType<typeof make>; cancelled: () => boolean } {
    let cancelled = false;
    let i = 0;
    function make() {
      return new web.ReadableStream<string | Uint8Array>({
        pull(controller) {
          const next = chunks[i];
          i += 1;
          if (next !== undefined) controller.enqueue(next);
          else if (failAtEnd) controller.error(new Error("socket closed"));
          else controller.close();
        },
        cancel() {
          cancelled = true;
        },
      });
    }
    return { stream: make(), cancelled: () => cancelled };
  }

  it("decodes a byte stream as it arrives", async () => {
    const { stream } = streamOf([...encode(goodStream)].map((b) => Uint8Array.of(b)));
    const result = await collectOpenRouterStream(stream);
    expect(result.text).toBe("@@REQUIREMENTS@@\nWHEN ü THE SYSTEM SHALL 🧪\n");
    expect(result.usage?.costUsd).toBe(0.00042);
  });

  it("turns a failing source into a network failure without throwing", async () => {
    const { stream } = streamOf([chunk("a")], true);
    const result = await collectOpenRouterStream(stream);
    expect(result.text).toBe("a");
    expect(result.failure?.kind).toBe("network");
  });

  it("cancels the source after a terminal event and when the consumer stops early", async () => {
    const afterError = streamOf([`data: ${JSON.stringify({ error: { code: 502, message: "down" } })}\n\n`, chunk("never")]);
    await collectOpenRouterStream(afterError.stream);
    expect(afterError.cancelled()).toBe(true);

    const early = streamOf([chunk("a"), chunk("b"), done]);
    for await (const event of decodeOpenRouterStream(early.stream)) {
      expect(event.type).toBe("text");
      break;
    }
    expect(early.cancelled()).toBe(true);
  });

  it("accepts any async iterable of text", async () => {
    async function* source() {
      await Promise.resolve();
      yield goodStream.slice(0, 7);
      yield goodStream.slice(7);
    }
    expect((await collectOpenRouterStream(source())).failure).toBeNull();
  });
});

describe("SseDataLineDetector", () => {
  it("signals data lines, not comments or other fields, across chunk boundaries", () => {
    const detector = new SseDataLineDetector();
    expect(detector.scan(encode(": OPENROUTER PROCESSING\n\n"))).toBe(false);
    expect(detector.scan(encode("da"))).toBe(false);
    expect(detector.scan(encode("ta: {}\n"))).toBe(true);
    expect(detector.scan(encode("xdata: {}\nevent: data:\n"))).toBe(false);
    expect(detector.scan(encode("\r\ndata:"))).toBe(true);
  });

  it("agrees with a byte-by-byte reference on random SSE-like input cut at random places", () => {
    // The reference is the definition: a chunk signals when some line, possibly begun in an
    // earlier chunk, has "data:" as its first five bytes and the fifth arrives in this chunk.
    class Reference {
      matched = 0;
      scan(bytes: Uint8Array): boolean {
        let found = false;
        for (const byte of bytes) {
          if (byte === 0x0a || byte === 0x0d) this.matched = 0;
          else if (this.matched >= 0) {
            if (byte === [0x64, 0x61, 0x74, 0x61, 0x3a][this.matched]) {
              this.matched += 1;
              if (this.matched === 5) {
                found = true;
                this.matched = -1;
              }
            } else this.matched = -1;
          }
        }
        return found;
      }
    }
    let seed = 0x2545f491;
    const random = (n: number): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % n;
    };
    const pieces = ["data:", "data: {}", "dat", "a:", ":", " ", "\n", "\r", "\r\n", "x", "event: data:", ": OPENROUTER PROCESSING", "d"];
    for (let round = 0; round < 2_000; round += 1) {
      const text = Array.from({ length: 1 + random(30) }, () => pieces[random(pieces.length)] ?? "").join("");
      const bytes = encode(text);
      const fast = new SseDataLineDetector();
      const slow = new Reference();
      let at = 0;
      while (at < bytes.length) {
        const end = Math.min(bytes.length, at + 1 + random(12));
        const chunk = bytes.subarray(at, end);
        expect(fast.scan(chunk), JSON.stringify({ text, at, end })).toBe(slow.scan(chunk));
        at = end;
      }
    }
  });
});
