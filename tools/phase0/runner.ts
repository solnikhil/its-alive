// The Phase 0 generation loop (task 6.8): for one model and the recorded
// Pairs, generate, split, parse-check, run and apply ALIVE checks 1–5, with up
// to two repairs per Pair. It follows the Run_Controller's rules (R22) so the
// gate measures what the product will do:
//
// - Attempt 0 is the first generation; a format failure (R14.4), a parse
//   failure (R19) or a check failure (R21) on Attempt 0 or 1 asks for a
//   repair (R22.1); the same failure on Attempt 2 buries the Pair (R22.5).
// - A generation timeout or an OpenRouter error buries the Pair at stage
//   "generate" without a repair (R22.7). A rate limit is such an error: the
//   CLI keeps at most three generations in flight, so a 429 is reported, not
//   retried, and it costs nothing.
// - The repair prompt carries the previous Attempt's code section (empty
//   when the splitter found none), the failed check's name and its error
//   text (R22.2; the Prompt_Builder cuts it to 2,000 characters).
// - A sandbox host error is not the creature's fault: never ALIVE, never a
//   repair prompt. The Pair ends as "host-error" and the run's exit status
//   says the gate figures need attention.
// - Check 6 (replay) needs the Bundle code (task 22) and is not run here, so
//   "ALIVE" in Phase 0 means checks 1–5 passed.
//
// Run-level stops end every later call, in every Pair and every later model:
// the cost ledger refusing a call (cost.ts), a credit-limit failure (402 or
// the key's spend limit: the key is shared by every model, so no other model
// can be called either) and an auth failure (a bad key fails every call).
// Calls already in flight finish; their Pairs are recorded as they ended.

import { createHash } from "node:crypto";

import {
  ALIVE_CHECK_NAMES,
  StreamSplitter,
  getCatalogEntry,
  runOpenRouterCompletion,
  type Attempt,
  type CatalogEntry,
  type CatalogEntryId,
  type ChatMessage,
  type GenerationSections,
  type IgnoredText,
  type Mood,
  type OpenRouterFailureKind,
  type OpenRouterKey,
  type SplitEvent,
  type WebFetch,
} from "@its-alive/shared";
import type { ParseWarning } from "@its-alive/shared/parse-check";

import { buildFirstGenerationMessages, buildRepairMessages, type PromptMessage, type RepairFailure } from "../../packages/worker/src/prompt.ts";
import { CostLedger, formatUsd, isRefusal, priceFor, worstCaseCallUsd, type CostRefusal, type ModelPrice } from "./cost.ts";
import type { CreatureEvaluation, Limiter, PairSamples } from "./evaluate.ts";
import { createLimiter, evaluateCreature } from "./evaluate.ts";
import type { Phase0Pair } from "./pairs.ts";

/** At most this many generations in flight at once (OpenRouter rate limits). */
export const MAX_GENERATION_CONCURRENCY = 3;

// ---------------------------------------------------------------------------
// Records

/** Where an Attempt stopped. "alive" means it passed checks 1–5. */
export const ATTEMPT_STAGES = ["generate", "format", "parse", "checks", "host-error", "alive"] as const;
export type AttemptStage = (typeof ATTEMPT_STAGES)[number];

export interface AttemptRecord {
  readonly model: string;
  readonly pair: Phase0Pair;
  readonly attempt: Attempt;
  readonly startedAt: string;
  /** Milliseconds from the call to the first token (content or reasoning); null when none came or no call was made. */
  readonly firstTokenMs: number | null;
  /** Milliseconds the generation call took; null when no call was made. */
  readonly generationMs: number | null;
  /** Milliseconds the parse check and sandbox Executions took; null when not reached. */
  readonly evaluationMs: number | null;
  readonly promptTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  /** The cost OpenRouter reported; null when it reported none. */
  readonly reportedCostUsd: number | null;
  /** What the ledger charged: the reported cost, or the worst case when none was reported. */
  readonly chargedUsd: number;
  readonly worstCaseUsd: number;
  readonly finishReason: string | null;
  readonly stage: AttemptStage;
  /** "format", "parse", "check N (name)", the generation failure kind, or null when ALIVE. */
  readonly failedCheck: string | null;
  /** The ALIVE check number for a check failure. */
  readonly check: number | null;
  readonly errorType: string | null;
  readonly errorText: string | null;
  /** The three sections as split; null when the generation failed. */
  readonly sections: GenerationSections | null;
  readonly ignoredText: IgnoredText | null;
  /** `meta` read by the Parse_Check; null before the checks stage. */
  readonly meta: { readonly name: string; readonly mood: Mood } | null;
  readonly warnings: readonly ParseWarning[];
}

export const PAIR_OUTCOMES = ["alive", "buried", "host-error", "stopped", "not-run"] as const;
export type PairOutcome = (typeof PAIR_OUTCOMES)[number];

export interface PairResult {
  readonly pair: Phase0Pair;
  readonly outcome: PairOutcome;
  /** The Attempt that reached ALIVE. */
  readonly aliveAttempt: Attempt | null;
  readonly attempts: readonly AttemptRecord[];
}

export type RunStopKind = "cost-cap" | "credit-limit" | "auth";

export interface RunStop {
  readonly kind: RunStopKind;
  readonly message: string;
  readonly model: string;
  readonly pair: Phase0Pair | null;
  readonly attempt: Attempt | null;
  /** For a cost-cap stop: the ledger's figures when it refused the call. */
  readonly refusal: CostRefusal | null;
}

export interface ModelResult {
  readonly model: string;
  readonly price: ModelPrice;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly pairs: readonly PairResult[];
  /** Set when a run-level stop ended or skipped any of this model's Pairs. */
  readonly stop: RunStop | null;
}

// ---------------------------------------------------------------------------
// Output

export interface AttemptContext {
  readonly model: string;
  readonly pair: Phase0Pair;
  readonly pairCount: number;
  readonly attempt: Attempt;
}

/** Receives progress. The terminal printer is in panels.ts; tests collect events. */
export interface RunObserver {
  attemptStarted?(context: AttemptContext): void;
  /** Splitter events as the model streams; only sent when `live` is true for this run. */
  streamEvents?(context: AttemptContext, events: readonly SplitEvent[]): void;
  attemptFinished?(context: AttemptContext, record: AttemptRecord): void;
  pairFinished?(model: string, result: PairResult, pairCount: number): void;
  runStopped?(stop: RunStop): void;
}

// ---------------------------------------------------------------------------
// The run

export interface RunSession {
  readonly key: OpenRouterKey;
  readonly creatureCodegenPrompt: string;
  readonly ledger: CostLedger;
  /** Shared across Pairs and models: caps the live sandbox children. */
  readonly sandboxLimiter: Limiter;
  /** Pairs in flight at once (each has at most one generation in flight): 1 to 3. */
  readonly concurrency: number;
  readonly loadSamples: (a: CatalogEntryId, b: CatalogEntryId) => Promise<PairSamples>;
  readonly observer: RunObserver;
  /** Send streamed splitter events to the observer (sensible only with concurrency 1). */
  readonly live: boolean;
  /** Replaces the global fetch for OpenRouter, for tests. */
  readonly fetch?: WebFetch;
  readonly now?: () => Date;
  /** Set by the first run-level stop; later calls are not made. */
  stop: RunStop | null;
}

export interface CreateSessionOptions {
  readonly key: OpenRouterKey;
  readonly creatureCodegenPrompt: string;
  readonly capUsd: number;
  readonly concurrency?: number;
  readonly sandboxLimiter?: Limiter;
  readonly loadSamples: RunSession["loadSamples"];
  readonly observer?: RunObserver;
  readonly live?: boolean;
  readonly fetch?: WebFetch;
  readonly now?: () => Date;
}

export function createRunSession(options: CreateSessionOptions): RunSession {
  const concurrency = options.concurrency ?? MAX_GENERATION_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_GENERATION_CONCURRENCY) {
    throw new RangeError(`generation concurrency must be 1 to ${String(MAX_GENERATION_CONCURRENCY)}, not ${String(concurrency)}`);
  }
  return {
    key: options.key,
    creatureCodegenPrompt: options.creatureCodegenPrompt,
    ledger: new CostLedger(options.capUsd),
    sandboxLimiter: options.sandboxLimiter ?? createLimiter(),
    concurrency,
    loadSamples: options.loadSamples,
    observer: options.observer ?? {},
    live: options.live ?? false,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.now === undefined ? {} : { now: options.now }),
    stop: null,
  };
}

/** SHA-256 of the Creature_Codegen_Prompt, so a report says which prompt it measured. */
export function promptSha256(prompt: string): string {
  return createHash("sha256").update(prompt, "utf8").digest("hex");
}

/** Runs every Pair for one model. Resolves with every Pair's result, run, stopped or not run. */
export async function runModel(session: RunSession, model: string, pairs: readonly Phase0Pair[]): Promise<ModelResult> {
  const price = priceFor(model);
  if (price === undefined) throw new RangeError(`no price is known for "${model}", so it cannot be called under the cost cap`);
  const now = session.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const results: (PairResult | undefined)[] = pairs.map(() => undefined);
  const slots = createLimiter(session.concurrency);
  await Promise.all(
    pairs.map((pair, i) =>
      slots.run(async () => {
        const result = session.stop === null ? await runPair(session, model, price, pair, pairs.length) : notRun(pair);
        results[i] = result;
        session.observer.pairFinished?.(model, result, pairs.length);
      }),
    ),
  );
  const stop = session.stop;
  return {
    model,
    price,
    startedAt,
    finishedAt: now().toISOString(),
    pairs: pairs.map((pair, i) => results[i] ?? notRun(pair)),
    stop: stop !== null && results.some((r) => r?.outcome === "stopped" || r?.outcome === "not-run") ? stop : null,
  };
}

function notRun(pair: Phase0Pair): PairResult {
  return { pair, outcome: "not-run", aliveAttempt: null, attempts: [] };
}

/** One Pair: up to three Attempts (R22). */
async function runPair(session: RunSession, model: string, price: ModelPrice, pair: Phase0Pair, pairCount: number): Promise<PairResult> {
  const samples = await session.loadSamples(pair.a, pair.b);
  const entries = { A: entryOf(pair.a), B: entryOf(pair.b) };
  const inputs = {
    A: { entry: entries.A, sample: samples.first.A },
    B: { entry: entries.B, sample: samples.first.B },
  };
  const attempts: AttemptRecord[] = [];
  let previous: { code: string; failure: RepairFailure } | null = null;

  for (const attempt of [0, 1, 2] as const) {
    if (session.stop !== null) return { pair, outcome: "stopped", aliveAttempt: null, attempts };
    const messages =
      previous === null
        ? buildFirstGenerationMessages({ creatureCodegenPrompt: session.creatureCodegenPrompt, inputs })
        : buildRepairMessages({ creatureCodegenPrompt: session.creatureCodegenPrompt, inputs, previousCode: previous.code, failure: previous.failure });
    const context: AttemptContext = { model, pair, pairCount, attempt };
    const record = await runAttempt(session, context, price, messages, samples);
    if (record === null) return { pair, outcome: "stopped", aliveAttempt: null, attempts };
    attempts.push(record);
    session.observer.attemptFinished?.(context, record);

    switch (record.stage) {
      case "alive":
        return { pair, outcome: "alive", aliveAttempt: attempt, attempts };
      case "host-error":
        return { pair, outcome: "host-error", aliveAttempt: null, attempts };
      case "generate":
        // A credit-limit or auth failure is the key's, not the model's: the Pair was stopped, not buried.
        return { pair, outcome: isStoppingFailure(record.failedCheck) ? "stopped" : "buried", aliveAttempt: null, attempts };
      case "format":
      case "parse":
      case "checks":
        previous = { code: record.sections?.code ?? "", failure: repairFailureOf(record) };
        break;
    }
  }
  return { pair, outcome: "buried", aliveAttempt: null, attempts };
}

function entryOf(id: CatalogEntryId): Pick<CatalogEntry, "name" | "description"> {
  const entry = getCatalogEntry(id);
  if (entry === undefined) throw new RangeError(`"${id}" is not a Catalog_Entry`);
  return { name: entry.name, description: entry.description };
}

function repairFailureOf(record: AttemptRecord): RepairFailure {
  const errorText = record.errorText ?? "";
  if (record.stage === "format") return { kind: "format", errorText };
  if (record.stage === "parse") return { kind: "parse", errorText };
  if (record.check === 1 || record.check === 2 || record.check === 3 || record.check === 4 || record.check === 5) {
    return { kind: "check", check: record.check, errorText };
  }
  throw new Error(`attempt ${String(record.attempt)} of pair ${String(record.pair.index)} failed checks without a check number`);
}

const STOPPING_FAILURES: Partial<Record<OpenRouterFailureKind, RunStopKind>> = { "credit-limit": "credit-limit", auth: "auth" };

function isStoppingFailure(kind: string | null): boolean {
  return kind === "credit-limit" || kind === "auth";
}

/** One Attempt. Null when the cost ledger refused the call (no call was made). */
async function runAttempt(
  session: RunSession,
  context: AttemptContext,
  price: ModelPrice,
  messages: readonly PromptMessage[],
  samples: PairSamples,
): Promise<AttemptRecord | null> {
  const chat: readonly ChatMessage[] = messages;
  const worstCaseUsd = worstCaseCallUsd(price, chat);
  const reservation = session.ledger.reserve(worstCaseUsd);
  if (isRefusal(reservation)) {
    stopRun(session, {
      kind: "cost-cap",
      message: costCapMessage(reservation),
      model: context.model,
      pair: context.pair,
      attempt: context.attempt,
      refusal: reservation,
    });
    return null;
  }

  const startedAt = (session.now ?? (() => new Date()))().toISOString();
  session.observer.attemptStarted?.(context);
  const splitter = new StreamSplitter();
  const completion = await runOpenRouterCompletion({
    key: session.key,
    model: context.model,
    messages: chat,
    attemptKind: context.attempt === 0 ? "first" : "repair",
    ...(session.fetch === undefined ? {} : { fetch: session.fetch }),
    onEvent: (event) => {
      if (event.type !== "text") return;
      const events = splitter.push(event.text);
      if (session.live && events.length > 0) session.observer.streamEvents?.(context, events);
    },
  });
  const { chargedUsd } = reservation.settle(completion.usage?.costUsd ?? null);

  const base = {
    model: context.model,
    pair: context.pair,
    attempt: context.attempt,
    startedAt,
    firstTokenMs: completion.timing.firstTokenMs,
    generationMs: completion.timing.totalMs,
    promptTokens: completion.usage?.promptTokens ?? null,
    outputTokens: completion.usage?.completionTokens ?? null,
    reasoningTokens: completion.usage?.reasoningTokens ?? null,
    reportedCostUsd: completion.usage?.costUsd ?? null,
    chargedUsd,
    worstCaseUsd,
    finishReason: completion.finishReason,
  };

  if (completion.failure !== null) {
    const failure = completion.failure;
    const stopKind = STOPPING_FAILURES[failure.kind];
    if (stopKind !== undefined) {
      stopRun(session, {
        kind: stopKind,
        message: `OpenRouter answered ${failure.kind}${failure.status === null ? "" : ` (HTTP ${String(failure.status)})`}: ${failure.message}`,
        model: context.model,
        pair: context.pair,
        attempt: context.attempt,
        refusal: null,
      });
    }
    return {
      ...base,
      evaluationMs: null,
      stage: "generate",
      failedCheck: failure.kind,
      check: null,
      errorType: failure.errorType,
      errorText: failure.message,
      sections: null,
      ignoredText: null,
      meta: null,
      warnings: [],
    };
  }

  const finish = splitter.finish();
  if (session.live && finish.events.length > 0) session.observer.streamEvents?.(context, finish.events);
  const split = finish.result;
  if (!split.ok) {
    return {
      ...base,
      evaluationMs: null,
      stage: "format",
      failedCheck: "format",
      check: null,
      errorType: "format",
      errorText: split.failure.message,
      sections: split.sections,
      ignoredText: split.ignored,
      meta: null,
      warnings: [],
    };
  }

  const evaluation = await evaluateCreature(split.sections.code, samples, { limiter: session.sandboxLimiter });
  return { ...base, ...evaluationFields(evaluation), sections: split.sections, ignoredText: split.ignored };
}

type EvaluationFields = Pick<AttemptRecord, "evaluationMs" | "stage" | "failedCheck" | "check" | "errorType" | "errorText" | "meta" | "warnings">;

function evaluationFields(evaluation: CreatureEvaluation): EvaluationFields {
  const common = { evaluationMs: Math.round(evaluation.elapsedMs), warnings: evaluation.warnings };
  switch (evaluation.stage) {
    case "parse":
      return {
        ...common,
        stage: "parse",
        failedCheck: "parse",
        check: null,
        errorType: evaluation.failure.errorType === "syntax" ? "syntax-error" : "contract",
        errorText: evaluation.failure.errorText,
        meta: null,
      };
    case "host-error":
      return { ...common, stage: "host-error", failedCheck: "host-error", check: null, errorType: "host-error", errorText: evaluation.message, meta: null };
    case "checks":
      if (evaluation.failure === null) {
        return { ...common, stage: "alive", failedCheck: null, check: null, errorType: null, errorText: null, meta: evaluation.meta };
      }
      return {
        ...common,
        stage: "checks",
        failedCheck: `check ${String(evaluation.failure.check)} (${ALIVE_CHECK_NAMES[evaluation.failure.check]})`,
        check: evaluation.failure.check,
        errorType: evaluation.failure.errorType,
        errorText: evaluation.failure.errorText,
        meta: evaluation.meta,
      };
  }
}

function stopRun(session: RunSession, stop: RunStop): void {
  if (session.stop !== null) return;
  session.stop = stop;
  session.observer.runStopped?.(stop);
}

function costCapMessage(refusal: CostRefusal): string {
  return (
    `the next call could cost up to ${formatUsd(refusal.worstCaseUsd)}, and the run has charged ${formatUsd(refusal.spentUsd)}` +
    (refusal.reservedUsd > 0 ? ` with ${formatUsd(refusal.reservedUsd)} reserved for calls in flight` : "") +
    `; together that could pass the ${formatUsd(refusal.capUsd)} cap, so no further call is made`
  );
}
