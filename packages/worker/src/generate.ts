// POST /api/generate (task 18.1; R13.1-R13.9, R22.2, R25.2, R27.2-R27.4,
// R28.4, R28.7, R28.8, R29.1-R29.3, OD-2).
//
// Request: `{ runId, attempt: 0 }` for the first generation, or
// `{ runId, attempt: 1 | 2, repair: { kind, check?, errorText } }` for a
// repair (requests.ts). Response: on success, 200 `text/event-stream`
// carrying OpenRouter's raw SSE bytes unparsed (R13.4), which the Page reads
// with the shared decoder (`decodeOpenRouterStream`). A failure the Server
// detects mid-stream (deadline, disconnect, broken stream) arrives as one
// `event: its-alive-error` event at the end of the stream; a provider error
// mid-stream arrives as OpenRouter's own error chunk. Before the stream
// starts, every refusal or failure is a JSON API error carrying a category
// only: 429 `quota-exceeded` (reason daily-limit, visitor-limit or
// credit-limit, with resetsAt), 502 `generation-failed` (reason: the
// failure kind), 409 for a Run or Attempt in the wrong state, 404 for an
// unknown Run, 503 `model-not-configured`.
//
// In order, the handler:
//
// 1. reads the model id from Server configuration (R13.3, R29.3) and the key
//    from the OPENROUTER_API_KEY runtime secret only (R29.1);
// 2. computes the visitor's Visitor_Key (R28.6);
// 3. reads the Run and its two stored Input_Records in one query; the
//    prompt uses exactly those Trimmed_Samples (R10.8, R13.1);
// 4. for a repair, reads the Server's own copy of the previous Attempt and
//    extracts its Creature_Code (sse-extract + Stream_Splitter, R22.2). A
//    previous Attempt that is missing, still streaming or ended in a
//    generation failure is refused: R22.7 buries such a Run;
// 5. builds the prompt from the build-time Creature_Codegen_Prompt
//    (generated module, R42) with prompt.ts;
// 6. claims the model call with the Quota_Guard (quota.ts): one atomic D1
//    batch that takes a slot of the daily and the visitor limit and the
//    Attempt's row, or nothing. A refusal is answered before any model call
//    (R28.4). The claim is the last step before the call, so a request that
//    fails earlier is never counted;
// 7. makes exactly one streamed call through the shared client with
//    max_tokens 2000 and low reasoning effort (R13.2, R28.7), the
//    Attempt's deadlines (45 s / 10 s idle first, 30 s / 10 s idle repair,
//    R13.5, R13.6) and `request.signal`, so a visitor who leaves cancels
//    the call (R13.8);
// 8. tees the body: one branch goes to the Page unchanged, the other is
//    drained inside `ctx.waitUntil` into one string and written over the
//    claim marker as the Attempt's raw SSE (R13.7, R25.2, OD-2). The drain
//    does no SSE parsing (R27.4); a copy that would pass the 2 MB row limit
//    keeps its first bytes plus a guard event (R27.2).
//
// The key never leaves the shared client's Authorization header: failures
// carry cleaned categories and messages, no upstream response header is
// copied, and logs name only the route and an error class (R13.9, R29.2).

import {
  attemptKindFor,
  extractGeneration,
  formatGuardEvent,
  getCatalogEntry,
  isOpenRouterModelId,
  OpenRouterKey,
  openRouterRequest,
  splitGenerationText,
  type AttemptKind,
  type GenerationDeadline,
  type OpenRouterFailureKind,
  type SampleSlot,
  type TrimmedSample,
  type WebAbortSignal,
  type WebFetch,
} from "@its-alive/shared";
import { budgetedFetch, MAX_ROW_BYTES, RowTooLarge, sql, type Db, type FetchFn, type RunState } from "./db.ts";
import type { WorkerEnv } from "./env.ts";
import { CREATURE_CODEGEN_PROMPT } from "./generated/creature-codegen.prompt.ts";
import { ApiError } from "./http.ts";
import { buildFirstGenerationMessages, buildRepairMessages, type PromptInput, type PromptMessage } from "./prompt.ts";
import { claimModelCall, isClaimMarker, newClaimMarker, quotaExceeded } from "./quota.ts";
import type { GenerateRequest } from "./requests.ts";
import type { Handler, RequestContext } from "./router.ts";

/** Deadlines per Attempt kind. Production uses the shared GENERATION_DEADLINES; tests may pass shorter ones. */
export type GenerationDeadlines = Readonly<Record<AttemptKind, GenerationDeadline>>;

export interface GenerateHandlerDeps {
  /** The unbudgeted OpenRouter fetch; the handler charges the call to the request's Budget. */
  readonly fetch: FetchFn;
  /** Test-only replacement deadlines (see `OpenRouterRequestOptions.deadlines`). */
  readonly deadlines?: GenerationDeadlines;
}

/**
 * The most raw SSE one stored Attempt keeps, in bytes: the 2,000,000-byte
 * row limit (R27.2) less room for a guard event and the other values the
 * UPDATE binds. A max_tokens = 2000 stream is well under 1 MB.
 */
export const MAX_STORED_STREAM_BYTES = MAX_ROW_BYTES - 16 * 1024;

/** Headers of the streamed response. Nothing from the upstream response is copied. */
export const STREAM_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-store, no-transform",
  "X-Content-Type-Options": "nosniff",
};

const LOG_LABEL = "[api] POST /api/generate";

// ---------------------------------------------------------------------------
// Configuration (R13.3, R29.1, R29.3)

interface ModelConfig {
  readonly model: string;
  readonly key: OpenRouterKey;
}

/** The model id from `[vars]` and the key from the runtime secret, or 503 `model-not-configured` naming which is missing. */
export function modelConfig(env: WorkerEnv): ModelConfig {
  const model = env.MODEL_ID.trim();
  if (!isOpenRouterModelId(model)) throw new ApiError("model-not-configured", { reason: "model-id" });
  const secret = env.OPENROUTER_API_KEY;
  if (secret === undefined || secret.trim() === "") throw new ApiError("model-not-configured", { reason: "api-key" });
  try {
    return { model, key: new OpenRouterKey(secret) };
  } catch {
    // The constructor's messages never include the value.
    throw new ApiError("model-not-configured", { reason: "api-key" });
  }
}

// ---------------------------------------------------------------------------
// The Run's stored inputs (R10.8, R13.1)

interface GenerationRunRow {
  readonly state: RunState;
  readonly published: number;
  readonly slot: string | null;
  readonly entry_id: string | null;
  readonly source: string | null;
  readonly sample_json: string | null;
}

/**
 * The Run's two stored Trimmed_Samples with their Catalog names, for the
 * prompt. 404 `run-not-found` for an unknown or abandoned Run, 409
 * `run-closed` once it is ALIVE, buried or published, 409 `inputs-missing`
 * when A or B has no Input_Record (R22.6: no model call). One query.
 */
export async function loadPromptInputs(runId: string, db: Db): Promise<Readonly<Record<SampleSlot, PromptInput>>> {
  const rows = await db.all<GenerationRunRow>(
    sql(
      "SELECT r.state, r.published, i.slot, i.entry_id, i.source, i.sample_json FROM runs r LEFT JOIN input_records i ON i.run_id = r.run_id WHERE r.run_id = ?1",
      runId,
    ),
  );
  const [first] = rows;
  if (first === undefined || first.state === "abandoned") throw new ApiError("run-not-found");
  if (first.state !== "open" || first.published !== 0) throw new ApiError("run-closed");
  const inputs: Partial<Record<SampleSlot, PromptInput>> = {};
  for (const row of rows) {
    if ((row.slot !== "A" && row.slot !== "B") || row.source === "failed" || row.entry_id === null || row.sample_json === null) continue;
    const entry = getCatalogEntry(row.entry_id);
    if (entry === undefined) continue;
    let sample: TrimmedSample;
    try {
      sample = JSON.parse(row.sample_json) as TrimmedSample;
    } catch {
      continue;
    }
    if (sample === null) continue;
    inputs[row.slot] = { entry: { name: entry.name, description: entry.description }, sample };
  }
  if (inputs.A === undefined || inputs.B === undefined) throw new ApiError("inputs-missing");
  return { A: inputs.A, B: inputs.B };
}

// ---------------------------------------------------------------------------
// The previous Attempt, from the Server's own copy (R22.2, R22.7)

/**
 * The previous Attempt's Creature_Code, extracted from its stored raw SSE.
 * Empty when that Attempt's text has no code section (a format failure).
 * 409 `previous-attempt-unfinished` when there is no copy, the copy is still
 * being stored, or the stream did not complete. One query.
 */
export async function previousCreatureCode(runId: string, attempt: 1 | 2, db: Db): Promise<string> {
  const row = await db.first<{ raw_sse: string }>(sql("SELECT raw_sse FROM generation_text WHERE run_id = ?1 AND attempt = ?2", runId, attempt - 1));
  if (row === null) throw new ApiError("previous-attempt-unfinished", { reason: "missing" });
  if (isClaimMarker(row.raw_sse)) throw new ApiError("previous-attempt-unfinished", { reason: "in-progress" });
  const extracted = extractGeneration(row.raw_sse);
  if (extracted.status !== "complete") throw new ApiError("previous-attempt-unfinished", { reason: "failed" });
  return splitGenerationText(extracted.text).sections.code;
}

// ---------------------------------------------------------------------------
// The Server's copy of the stream (R13.7, R25.2, R27.2, OD-2)

/**
 * Reads one tee branch to its end into a string, decoding each chunk as it
 * arrives (no SSE parsing). Past `maxBytes` it keeps the first `maxBytes`
 * bytes, cancels its own branch (the Page's branch is unaffected) and ends
 * the copy with a guard event saying so. Never throws.
 */
export async function readStreamCopy(stream: ReadableStream<Uint8Array>, maxBytes = MAX_STORED_STREAM_BYTES): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  const parts: string[] = [];
  let bytes = 0;
  let ending = "";
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      const chunk = result.value;
      const room = maxBytes - bytes;
      if (chunk.byteLength > room) {
        parts.push(decoder.decode(chunk.subarray(0, room), { stream: true }));
        bytes = maxBytes;
        ending = formatGuardEvent({ kind: "provider-format", message: `The stream passed the ${String(maxBytes)}-byte storage limit; the Server kept its first ${String(maxBytes)} bytes.` });
        await reader.cancel().catch(() => undefined);
        break;
      }
      bytes += chunk.byteLength;
      parts.push(decoder.decode(chunk, { stream: true }));
    }
  } catch {
    ending = formatGuardEvent({ kind: "network", message: "The Server's copy of the stream broke off." });
  }
  parts.push(decoder.decode(), ending);
  return parts.join("");
}

/** Writes an Attempt's raw SSE over its claim marker. Two queries. */
export async function storeAttemptCopy(db: Db, runId: string, attempt: number, marker: string, rawSse: string): Promise<void> {
  let statement;
  try {
    statement = sql("UPDATE generation_text SET raw_sse = ?1 WHERE run_id = ?2 AND attempt = ?3 AND raw_sse = ?4", rawSse, runId, attempt, marker);
  } catch (error) {
    // Only reachable for a copy whose decoded text grew past the row limit
    // (invalid UTF-8 replaced by U+FFFD): keep the reason, not the text.
    if (!(error instanceof RowTooLarge)) throw error;
    const guard = formatGuardEvent({ kind: "provider-format", message: "The stream was too large to store." });
    statement = sql("UPDATE generation_text SET raw_sse = ?1 WHERE run_id = ?2 AND attempt = ?3 AND raw_sse = ?4", guard, runId, attempt, marker);
  }
  const [result] = await db.write(statement);
  if (result?.meta.changes !== 1) console.warn(`${LOG_LABEL}: the Attempt's row no longer held this request's claim`);
}

async function storeQuietly(db: Db, runId: string, attempt: number, marker: string, rawSse: Promise<string> | string): Promise<void> {
  try {
    await storeAttemptCopy(db, runId, attempt, marker, await rawSse);
  } catch (error) {
    // The class name only: an unknown error may carry anything.
    console.error(`${LOG_LABEL}: the Attempt's copy was not stored (${error instanceof Error ? error.name : typeof error})`);
  }
}

// ---------------------------------------------------------------------------
// The handler

/** The shared client's fetch shape over the Worker's FetchFn. */
function asWebFetch(fetchFn: FetchFn): WebFetch {
  return async (url, init) => fetchFn(url, init as unknown as RequestInit);
}

function messagesFor(input: GenerateRequest, inputs: Readonly<Record<SampleSlot, PromptInput>>, previousCode: string): readonly PromptMessage[] {
  if (input.attempt === 0) return buildFirstGenerationMessages({ creatureCodegenPrompt: CREATURE_CODEGEN_PROMPT, inputs });
  return buildRepairMessages({ creatureCodegenPrompt: CREATURE_CODEGEN_PROMPT, inputs, previousCode, failure: input.repair });
}

function failedBeforeStream(kind: OpenRouterFailureKind, context: RequestContext): ApiError {
  // The key's USD 1/day cap shows the quota message (R28.8).
  if (kind === "credit-limit") return quotaExceeded("credit-limit", context.now);
  return new ApiError("generation-failed", { reason: kind });
}

export function createGenerateHandler(deps: GenerateHandlerDeps): Handler<GenerateRequest> {
  return async (input, context) => {
    const { model, key } = modelConfig(context.env);
    const visitorKey = await context.visitorKey();
    const inputs = await loadPromptInputs(input.runId, context.db);
    const previousCode = input.attempt === 0 ? "" : await previousCreatureCode(input.runId, input.attempt, context.db);
    const messages = messagesFor(input, inputs, previousCode);
    const signal = context.request.signal as unknown as WebAbortSignal;
    // A visitor already gone is not worth a model call or a quota slot.
    if (signal.aborted) throw new ApiError("generation-failed", { reason: "aborted" });

    const marker = newClaimMarker();
    const claim = await claimModelCall(context.db, { runId: input.runId, attempt: input.attempt, visitorKey, now: context.now, marker });
    if (!claim.ok) throw claim.refusal === "attempt-already-made" ? new ApiError("attempt-already-made") : quotaExceeded(claim.refusal, context.now);

    const attemptKind = attemptKindFor(input.attempt);
    const deadlines = deps.deadlines?.[attemptKind];
    const response = await openRouterRequest({
      key,
      model,
      messages,
      attemptKind,
      signal,
      fetch: asWebFetch(budgetedFetch(context.budget, deps.fetch)),
      ...(deadlines === undefined ? {} : { deadlines }),
    });

    if (!response.ok) {
      // The Attempt's copy records why it failed; the Page gets the category.
      await storeQuietly(context.db, input.runId, input.attempt, marker, formatGuardEvent(response.failure));
      throw failedBeforeStream(response.failure.kind, context);
    }

    const [toPage, toCopy] = (response.body as unknown as ReadableStream<Uint8Array>).tee();
    context.execution.waitUntil(storeQuietly(context.db, input.runId, input.attempt, marker, readStreamCopy(toCopy)));
    return new Response(toPage, { status: 200, headers: STREAM_HEADERS });
  };
}
