// The CPU budget harness for the generation path (task 18.4; R27.4, OD-2).
//
// The Worker may use 10 ms of CPU per request. The design keeps
// /api/generate inside it by doing no per-token work beyond what the shared
// client needs: the client forwards each chunk after a byte scan for `data:`
// lines (to reset the idle deadline), the body is teed, one branch goes to
// the Page and the other is decoded chunk by chunk and joined into one
// string for the D1 write. A repair also extracts the previous Attempt's
// Creature_Code from the stored copy (a full decode with JSON.parse per
// chunk) and builds the repair prompt.
//
// This module runs those paths on a full max_tokens = 2000 stream with the
// Worker's real code and measures them with a CPU clock the caller passes
// in, so the same measurement runs in Node (process.threadCpuUsage, the
// calling thread only) and in workerd (where no CPU clock exists and time
// does not advance during execution; see generate.cpu.runtime.test.ts). The
// D1 writes themselves are I/O for the Worker and are not part of these
// paths; the Node test also times the whole request with node:sqlite as an
// upper bound.
//
// Measurement choices that make the number an over-estimate: the Page's
// branch is read by JavaScript here, while in production the platform pipes
// it; the upstream body is a JavaScript stream here, a native one in
// production.

import {
  buildOpenRouterRequestBody,
  extractGeneration,
  OpenRouterKey,
  openRouterRequest,
  splitGenerationText,
  type WebFetch,
} from "@its-alive/shared";
import { constructOpenRouterStream, fixtureGenerationText } from "@its-alive/shared/testing/openrouter-stream";
import { sql } from "../src/db.ts";
import { readStreamCopy } from "../src/generate.ts";
import { CREATURE_CODEGEN_PROMPT } from "../src/generated/creature-codegen.prompt.ts";
import { buildRepairMessages, type PromptInput } from "../src/prompt.ts";
import { newClaimMarker } from "../src/quota.ts";

/** R27.4: CPU allowed per request on the Workers free plan. */
export const CPU_BUDGET_MS = 10;
/** The first-generation path fails above this: half the budget, leaving room for the router, D1 calls and a slower production CPU. */
export const CPU_ASSERT_MS = 5;
/**
 * A repair request fails above this: three quarters of the budget. A repair
 * also decodes the previous Attempt's whole stored stream (2,000 JSON.parse
 * calls), measured at about 2 ms in Node, on top of the stream path.
 */
export const CPU_REPAIR_ASSERT_MS = 7.5;
/** The largest stream an Attempt can produce: max_tokens = 2000 (R13.2, R28.7). */
export const STREAM_TOKENS = 2000;

/** Milliseconds of CPU used so far by the measuring thread, or null where the runtime has no CPU clock. */
export type CpuClock = () => number | null;

export interface MaxTokenStream {
  /** One chunk per SSE event, as OpenRouter sends them. */
  readonly chunks: readonly Uint8Array[];
  /** The whole stream as text: what the Server stores. */
  readonly raw: string;
  /** The Generation_Text the content deltas add up to. */
  readonly text: string;
}

/** A 2,000-token stream in OpenRouter's format: two keep-alives, 2,000 content chunks, the usage chunk, [DONE]. */
export function maxTokenStream(): MaxTokenStream {
  const text = fixtureGenerationText(STREAM_TOKENS * 4);
  const events = constructOpenRouterStream({ text, contentTokens: STREAM_TOKENS });
  const encoder = new TextEncoder();
  return { chunks: events.map((event) => encoder.encode(event)), raw: events.join(""), text };
}

/** A fetch that answers 200 with the stream's chunks, one per read, as fast as they are read. */
function streamingFetch(stream: MaxTokenStream): WebFetch {
  return () => {
    let next = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = stream.chunks[next];
        next += 1;
        if (chunk === undefined) controller.close();
        else controller.enqueue(chunk);
      },
    });
    return Promise.resolve({ status: 200, body });
  };
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<number> {
  const reader = stream.getReader();
  let bytes = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) return bytes;
    bytes += result.value.byteLength;
  }
}

export interface StreamPathResult {
  /** CPU milliseconds, or null without a CPU clock. */
  readonly cpuMs: number | null;
  /** Bytes the Page's branch carried. */
  readonly pageBytes: number;
  /** The Server's copy, as it would be written. */
  readonly stored: string;
}

const KEY = new OpenRouterKey("cpu-harness-placeholder-not-a-key");

/**
 * The first-generation hot path: the shared client's guarded body, the tee,
 * both branches read to the end, and the copy's UPDATE statement built with
 * its 2 MB row check.
 */
export async function measureStreamPath(clock: CpuClock, stream: MaxTokenStream): Promise<StreamPathResult> {
  const start = clock();
  const response = await openRouterRequest({
    key: KEY,
    model: "test-vendor/test-model-1",
    messages: [{ role: "user", content: "measure" }],
    attemptKind: "first",
    fetch: streamingFetch(stream),
  });
  if (!response.ok) throw new Error(`the stream path failed: ${response.failure.kind}`);
  const [toPage, toCopy] = (response.body as unknown as ReadableStream<Uint8Array>).tee();
  const [pageBytes, stored] = await Promise.all([drain(toPage), readStreamCopy(toCopy)]);
  sql("UPDATE generation_text SET raw_sse = ?1 WHERE run_id = ?2 AND attempt = ?3 AND raw_sse = ?4", stored, "0123456789abcdef0123456789abcdef", 0, newClaimMarker());
  await response.outcome;
  const end = clock();
  return { cpuMs: start === null || end === null ? null : end - start, pageBytes, stored };
}

export interface RepairPrepResult {
  readonly cpuMs: number | null;
  /** The previous Attempt's Creature_Code, as the repair prompt carries it. */
  readonly previousCode: string;
  /** Size of the request body sent to OpenRouter. */
  readonly bodyChars: number;
}

/**
 * The repair request's own extra work: decode the stored copy of the
 * previous Attempt, split it, and build the repair prompt and request body.
 */
export function measureRepairPrep(clock: CpuClock, stored: string, inputs: Readonly<Record<"A" | "B", PromptInput>>): RepairPrepResult {
  const start = clock();
  const extracted = extractGeneration(stored);
  if (extracted.status !== "complete") throw new Error("the stored copy is not complete");
  const previousCode = splitGenerationText(extracted.text).sections.code;
  const messages = buildRepairMessages({
    creatureCodegenPrompt: CREATURE_CODEGEN_PROMPT,
    inputs,
    previousCode,
    failure: { kind: "check", check: 3, errorText: "x".repeat(2_000) },
  });
  const body = buildOpenRouterRequestBody("test-vendor/test-model-1", messages);
  const end = clock();
  return { cpuMs: start === null || end === null ? null : end - start, previousCode, bodyChars: body.length };
}

export interface Summary {
  readonly first: number;
  readonly median: number;
  readonly max: number;
  readonly runs: number;
}

/** First run, median and maximum of a list of measurements. */
export function summarise(values: readonly number[]): Summary {
  const [first] = values;
  if (first === undefined) throw new RangeError("no measurements");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? (sorted[mid] ?? first) : ((sorted[mid - 1] ?? first) + (sorted[mid] ?? first)) / 2;
  return { first, median, max: sorted.at(-1) ?? first, runs: values.length };
}
