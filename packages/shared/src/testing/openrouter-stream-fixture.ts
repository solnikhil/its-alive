// Constructed OpenRouter streams for tests (tasks 18.2-18.4). No paid call has
// been made in this repository, so there is no recorded stream; these are
// built event by event in the format OpenRouter documents for streamed chat
// completions (https://openrouter.ai/docs/api/reference/streaming, checked
// 29 Nov 2026): keep-alive comments `: OPENROUTER PROCESSING`, one
// `chat.completion.chunk` per token with `choices[0].delta.content` (or
// `delta.reasoning`), a final chunk with `finish_reason` and `usage`
// (token counts and `cost` in USD), then `data: [DONE]`. A mid-stream error
// is a chunk with a top-level `error` object and `finish_reason: "error"`.
//
// Test support only: nothing in the Page, the frame or the Worker imports it.

import { formatGenerationText } from "../markers.ts";

export const FIXTURE_MODEL_ID = "test-vendor/test-model-1";
export const FIXTURE_GENERATION_ID = "gen-1764460800-Kx7Qm2Lp9Rt4Vw8Yz1Ab";
const FIXTURE_CREATED = 1_764_460_800;
const FIXTURE_PROVIDER = "TestProvider";

/** A keep-alive comment event, as OpenRouter sends while the model is busy. */
export const KEEP_ALIVE = ": OPENROUTER PROCESSING\n\n";
/** The stream's last event. */
export const DONE_EVENT = "data: [DONE]\n\n";

function chunkJson(choice: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return `data: ${JSON.stringify({
    id: FIXTURE_GENERATION_ID,
    provider: FIXTURE_PROVIDER,
    model: FIXTURE_MODEL_ID,
    object: "chat.completion.chunk",
    created: FIXTURE_CREATED,
    choices: [{ index: 0, logprobs: null, ...choice }],
    ...extra,
  })}\n\n`;
}

/** One content token as an SSE event. */
export function contentEvent(content: string): string {
  return chunkJson({ delta: { role: "assistant", content }, finish_reason: null, native_finish_reason: null });
}

/** One reasoning token as an SSE event (no content). */
export function reasoningEvent(reasoning: string): string {
  return chunkJson({ delta: { role: "assistant", content: "", reasoning }, finish_reason: null, native_finish_reason: null });
}

/** The final chunk: the finish reason and the usage with cost. */
export function finalEvent(options: { finishReason?: string; promptTokens?: number; completionTokens: number; reasoningTokens?: number; costUsd?: number }): string {
  const reasoningTokens = options.reasoningTokens ?? 0;
  const promptTokens = options.promptTokens ?? 3_412;
  return chunkJson(
    { delta: { role: "assistant", content: "" }, finish_reason: options.finishReason ?? "stop", native_finish_reason: options.finishReason ?? "stop" },
    {
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: options.completionTokens,
        total_tokens: promptTokens + options.completionTokens,
        cost: options.costUsd ?? 0.004_871,
        is_byok: false,
        prompt_tokens_details: { cached_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: reasoningTokens },
      },
    },
  );
}

/** A mid-stream error chunk (HTTP status stays 200). */
export function midStreamErrorEvent(options: { code: number; message: string; errorType?: string }): string {
  return chunkJson(
    { delta: { role: "assistant", content: "" }, finish_reason: "error", native_finish_reason: "error" },
    { error: { code: options.code, message: options.message, ...(options.errorType === undefined ? {} : { metadata: { error_type: options.errorType } }) } },
  );
}

/** Cuts `text` into exactly `count` pieces of near-equal length, never inside a surrogate pair. */
export function splitIntoTokens(text: string, count: number): string[] {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("count must be a positive integer");
  const units = Array.from(text);
  if (units.length < count) throw new RangeError(`text has ${String(units.length)} characters, fewer than ${String(count)} tokens`);
  const pieces: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const start = Math.floor((i * units.length) / count);
    const end = Math.floor(((i + 1) * units.length) / count);
    pieces.push(units.slice(start, end).join(""));
  }
  return pieces;
}

export interface ConstructedStreamOptions {
  /** The Generation_Text the content deltas add up to. */
  readonly text: string;
  /** Content deltas to cut the text into. Default: about 4 characters each. */
  readonly contentTokens?: number;
  /** Reasoning deltas streamed before the content. Default: none. */
  readonly reasoningTokens?: number;
  /** Keep-alive comments before the first token. Default: 2. */
  readonly keepAlives?: number;
  readonly finishReason?: string;
}

/** A whole stream, one string per SSE event, ending with `[DONE]`. */
export function constructOpenRouterStream(options: ConstructedStreamOptions): string[] {
  const contentTokens = options.contentTokens ?? Math.max(1, Math.ceil(Array.from(options.text).length / 4));
  const reasoningTokens = options.reasoningTokens ?? 0;
  const events: string[] = Array.from({ length: options.keepAlives ?? 2 }, () => KEEP_ALIVE);
  for (let i = 0; i < reasoningTokens; i += 1) events.push(reasoningEvent(i === 0 ? "Planning the creature" : ` step ${String(i)}`));
  for (const token of splitIntoTokens(options.text, contentTokens)) events.push(contentEvent(token));
  events.push(
    finalEvent({
      ...(options.finishReason === undefined ? {} : { finishReason: options.finishReason }),
      completionTokens: contentTokens + reasoningTokens,
      reasoningTokens,
    }),
    DONE_EVENT,
  );
  return events;
}

/** A small creature that follows the code contract, used as the CODE section of constructed Generation_Texts. */
export const FIXTURE_CREATURE_CODE = [
  'const meta = { name: "Seismic Scribe", mood: "ominous" };',
  "async function setup(alive) {",
  '  const a = await alive.fetch("A");',
  '  const b = await alive.fetch("B");',
  "  const features = a && Array.isArray(a.features) ? a.features : [];",
  "  const mag = Number(features[0] && features[0].properties && features[0].properties.mag);",
  "  const poem = (Array.isArray(b) && b[0]) || {};",
  '  return { mag: Number.isFinite(mag) ? mag : 0, title: typeof poem.title === "string" ? poem.title : "Untitled", verse: 0 };',
  "}",
  "function view(state) {",
  "  return [",
  '    { kind: "title", text: state.title + ", shaken" },',
  '    { kind: "stat", label: "Magnitude", value: state.mag, unit: "M" },',
  '    { kind: "text", text: "Verse " + String(state.verse + 1) },',
  '    { kind: "button", label: "Next verse", action: "next" },',
  "  ];",
  "}",
  "function on(action, state) {",
  '  return action === "next" ? { ...state, verse: state.verse + 1 } : state;',
  "}",
].join("\n");

/**
 * A Generation_Text with all four markers and EARS requirements, padded with
 * further requirement lines until it has at least `minChars` characters.
 */
export function fixtureGenerationText(minChars = 0): string {
  const requirements = [
    "WHEN the creature wakes THE SYSTEM SHALL read the latest earthquake from sample A.",
    "WHEN the visitor presses Next verse THE SYSTEM SHALL show the next verse of the poem from sample B.",
  ];
  const design = "The state holds the magnitude, the poem title and the verse number. view draws a title, a stat, a text and one button.";
  let text = formatGenerationText({ requirements: requirements.join("\n"), design, code: FIXTURE_CREATURE_CODE });
  for (let n = 1; text.length < minChars; n += 1) {
    requirements.push(`WHEN aftershock ${String(n)} is felt THE SYSTEM SHALL shake the title by ${String(n % 10)} tenths and keep the verse.`);
    text = formatGenerationText({ requirements: requirements.join("\n"), design, code: FIXTURE_CREATURE_CODE });
  }
  return text;
}
