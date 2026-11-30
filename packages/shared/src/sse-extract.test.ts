// Read-time extraction of stored raw SSE (tasks 18.2, 18.3).

import { describe, expect, it } from "vitest";
import { splitGenerationText } from "./markers.ts";
import { formatGuardEvent } from "./openrouter-sse.ts";
import { completeGenerationText, extractGeneration } from "./sse-extract.ts";
import {
  constructOpenRouterStream,
  contentEvent,
  DONE_EVENT,
  FIXTURE_CREATURE_CODE,
  fixtureGenerationText,
  KEEP_ALIVE,
  midStreamErrorEvent,
} from "./testing/openrouter-stream-fixture.ts";
import { web } from "./web-platform.ts";

const text = fixtureGenerationText();
const events = constructOpenRouterStream({ text, reasoningTokens: 3 });
const raw = events.join("");

/** Cuts `value` at the given offsets. */
function cutAt(value: string, offsets: readonly number[]): string[] {
  const pieces: string[] = [];
  let start = 0;
  for (const offset of [...offsets].sort((a, b) => a - b)) {
    pieces.push(value.slice(start, offset));
    start = offset;
  }
  pieces.push(value.slice(start));
  return pieces;
}

describe("extractGeneration", () => {
  it("returns the Generation_Text of a complete stored stream with its usage", () => {
    const extracted = extractGeneration(raw);
    expect(extracted.status).toBe("complete");
    expect(extracted.text).toBe(text);
    expect(extracted.failure).toBeNull();
    expect(extracted.finishReason).toBe("stop");
    expect(extracted.usage).toMatchObject({ completionTokens: events.length - 2 - 2, reasoningTokens: 3, costUsd: 0.004871 });
    expect(extracted.reasoningChars).toBeGreaterThan(0);
    expect(completeGenerationText(raw)).toBe(text);
  });

  it("gives text the Stream_Splitter turns into the three sections, with the creature code intact", () => {
    const split = splitGenerationText(extractGeneration(raw).text);
    expect(split.ok).toBe(true);
    expect(split.sections.code).toBe(FIXTURE_CREATURE_CODE);
  });

  it("reads events split across chunks at every position, as strings and as bytes split inside UTF-8 sequences", () => {
    const unicode = constructOpenRouterStream({ text: "@@REQUIREMENTS@@\nWHEN ü 🧪 THE SYSTEM SHALL glow\n", contentTokens: 9 }).join("");
    const bytes = new web.TextEncoder().encode(unicode);
    for (let cut = 1; cut < bytes.length; cut += 7) {
      const asBytes = [bytes.subarray(0, cut), bytes.subarray(cut)];
      expect(extractGeneration(asBytes).text, `byte cut ${String(cut)}`).toBe("@@REQUIREMENTS@@\nWHEN ü 🧪 THE SYSTEM SHALL glow\n");
    }
    for (let cut = 1; cut < unicode.length; cut += 5) {
      expect(extractGeneration(cutAt(unicode, [cut])).status).toBe("complete");
    }
    const pieces = cutAt(raw, [3, 17, 200, 201, 202, 999, raw.length - 5, raw.length - 1]);
    expect(extractGeneration(pieces)).toEqual(extractGeneration(raw));
  });

  it("reads CRLF line ends like LF ones", () => {
    expect(extractGeneration(raw.replaceAll("\n", "\r\n")).text).toBe(text);
  });

  it("ignores keep-alive comments and the Server's claim marker", () => {
    const withComments = `: its-alive-claim 0123456789abcdef0123456789abcdef\n${KEEP_ALIVE}${raw}`;
    expect(extractGeneration(withComments)).toEqual(extractGeneration(raw));
  });

  it("stops at [DONE] and ignores anything after it", () => {
    expect(extractGeneration(`${raw}${contentEvent("never shown")}`).text).toBe(text);
  });

  it("reports a stream cut before [DONE] as failed, keeping the text that arrived", () => {
    const cut = events.slice(0, 10).join("");
    const extracted = extractGeneration(cut);
    expect(extracted.status).toBe("failed");
    expect(extracted.failure?.kind).toBe("provider-format");
    expect(text.startsWith(extracted.text)).toBe(true);
    expect(extracted.text.length).toBeGreaterThan(0);
    expect(completeGenerationText(cut)).toBeNull();
  });

  it("reports a mid-stream provider error with its category", () => {
    const stream = [KEEP_ALIVE, contentEvent("@@REQUIREMENTS@@\n"), midStreamErrorEvent({ code: 502, message: "Upstream overloaded", errorType: "provider_overloaded" }), DONE_EVENT].join("");
    const extracted = extractGeneration(stream);
    expect(extracted.status).toBe("failed");
    expect(extracted.text).toBe("@@REQUIREMENTS@@\n");
    expect(extracted.failure).toMatchObject({ kind: "provider-unavailable", errorType: "provider-error", status: 502 });
  });

  it("reports the Server's guard event, written after a cut-off line, with the guard's category", () => {
    const partial = events.slice(0, 6).join("") + contentEvent("half a tok").slice(0, 40);
    const stored = partial + formatGuardEvent({ kind: "idle-timeout", message: "The model sent no new token for 10 s." });
    const extracted = extractGeneration(stored);
    expect(extracted.status).toBe("failed");
    expect(extracted.failure).toMatchObject({ kind: "idle-timeout", errorType: "generation-timeout" });
  });

  it("treats a stored claim marker alone, or an empty value, as no complete text", () => {
    for (const value of ["", ": its-alive-claim 00000000000000000000000000000000\n"]) {
      const extracted = extractGeneration(value);
      expect(extracted).toMatchObject({ status: "failed", text: "" });
      expect(extracted.failure?.kind).toBe("provider-format");
    }
  });

  it("never throws on arbitrary input", () => {
    for (const value of ["data: {", "data: []\n\n", "\u0000\r\r\n", "event: its-alive-error\ndata: nope\n\n", "data: ".repeat(1000)]) {
      expect(() => extractGeneration(value)).not.toThrow();
      expect(extractGeneration(value).status).toBe("failed");
    }
  });
});
