// Read-time extraction of a stored Attempt (task 18.2; R13.7, R25.3, R25.5,
// design.md departure 3, OD-2).
//
// The Worker stores each Attempt's OpenRouter stream as raw SSE text, exactly
// as the bytes arrived, without parsing it on the hot path (R27.4). Whoever
// needs the Generation_Text reads it back from that copy here: the Server's
// repair prompt (the previous Attempt's Creature_Code, R22.2), the publish
// path (R25.5) and the Gallery viewer in the browser.
//
// Extraction reuses the incremental decoder in openrouter-sse.ts, so the
// stored copy is read by exactly the rules the Page used on the live stream:
// events split across chunks, CRLF line ends, keep-alive comments (including
// the Server's own claim-marker comment), `data: [DONE]`, mid-stream provider
// errors and the Server's `event: its-alive-error` guard events. It never
// throws.
//
// "complete" means the stream ended with `[DONE]` and no failure, the only
// state in which a stored Generation_Text counts as complete (R25.5). The
// text is returned in every case, so a failed Attempt still shows what the
// visitor saw.

import type { OpenRouterFailure } from "./openrouter-errors.ts";
import { OpenRouterStreamDecoder, type OpenRouterStreamEvent, type OpenRouterUsage } from "./openrouter-sse.ts";

export interface ExtractedGeneration {
  /** "complete" when the stream ended with [DONE] and no failure (R25.5). */
  readonly status: "complete" | "failed";
  /** The Generation_Text: every content delta, joined (R13.7). */
  readonly text: string;
  /** Why the stream did not complete; null when it did. */
  readonly failure: OpenRouterFailure | null;
  readonly finishReason: string | null;
  readonly usage: OpenRouterUsage | null;
  /** Characters of reasoning the model streamed (never part of the Generation_Text). */
  readonly reasoningChars: number;
}

/**
 * Extracts the Generation_Text from a stored raw stream: one string, or the
 * stream's chunks in order (text or bytes, split anywhere).
 */
export function extractGeneration(raw: string | Iterable<string | Uint8Array>): ExtractedGeneration {
  const decoder = new OpenRouterStreamDecoder();
  const parts: string[] = [];
  let reasoningChars = 0;
  const terminals: Extract<OpenRouterStreamEvent, { type: "done" | "error" }>[] = [];
  const take = (events: readonly OpenRouterStreamEvent[]): void => {
    for (const event of events) {
      if (event.type === "text") parts.push(event.text);
      else if (event.type === "reasoning") reasoningChars += event.text.length;
      else terminals.push(event);
    }
  };
  if (typeof raw === "string") take(decoder.push(raw));
  else {
    for (const chunk of raw) {
      take(decoder.push(chunk));
      if (decoder.finished) break;
    }
  }
  take(decoder.end());
  const text = parts.join("");
  // The decoder ends every input with exactly one terminal event; a missing one is read as a failure.
  const [terminal] = terminals;
  if (terminal === undefined || terminal.type === "error") {
    return {
      status: "failed",
      text,
      failure: terminal?.failure ?? null,
      finishReason: null,
      usage: terminal?.usage ?? null,
      reasoningChars,
    };
  }
  return { status: "complete", text, failure: null, finishReason: terminal.finishReason, usage: terminal.usage, reasoningChars };
}

/** The Generation_Text of a complete stored stream, or null when the stream did not complete (R25.5). */
export function completeGenerationText(raw: string | Iterable<string | Uint8Array>): string | null {
  const extracted = extractGeneration(raw);
  return extracted.status === "complete" ? extracted.text : null;
}
