// The Phase 0 cost guard (task 6.8; build-plan "Cost caps": the whole Phase 0
// run costs under $1, and the CLI aborts before any call that would pass $1).
//
// Prices. Only models in PHASE0_PRICES can be called: an unknown id has no
// price, so no worst case can be computed and the CLI refuses it before any
// call. Prices are the brief's, in USD per million tokens (build-plan.md,
// "Candidate models").
//
// Worst case of one call, computed before the call:
//
//   input  = (UTF-8 bytes of every message + MESSAGE_OVERHEAD_TOKENS per
//             message) tokens. One token per byte is a strict upper bound
//             for byte-level BPE tokenizers, whose every token covers at
//             least one byte; real prompts run 3–4 bytes per token.
//   output = GENERATION_MAX_TOKENS (2,000), the fixed max_tokens, which
//            covers reasoning tokens too.
//   worst  = (input × input price + output × output price) × PRICE_MARGIN.
//
// PRICE_MARGIN (2) covers a provider whose price differs from the table, and
// OpenRouter routing to a dearer provider. It costs little: one worst-case
// call is under a cent for every candidate.
//
// The ledger. Generations run concurrently (at most three), so a check
// against spent money alone could let three calls start together and
// overshoot. Each call reserves its worst case first; the reservation is
// granted only when spent + reserved + worst ≤ cap. When the call ends the
// reservation is replaced by the cost OpenRouter reported. When no cost was
// reported (a failure before or during the stream), the worst case stays
// charged: the ledger never assumes a call was free. The first refusal stops
// the run; calls already in flight finish inside their reservations.

import { GENERATION_MAX_TOKENS, type ChatMessage } from "@its-alive/shared";

export interface ModelPrice {
  /** USD per million input tokens. */
  readonly inputPerMillion: number;
  /** USD per million output tokens. */
  readonly outputPerMillion: number;
}

/** The Phase 0 candidates and their prices (build-plan.md). */
export const PHASE0_PRICES: Readonly<Record<string, ModelPrice>> = Object.freeze({
  "anthropic/claude-haiku-5.5": { inputPerMillion: 0.1, outputPerMillion: 0.5 },
  "openai/gpt-6-luna": { inputPerMillion: 0.1, outputPerMillion: 0.5 },
  "deepseek/deepseek-v4.1-flash-1017": { inputPerMillion: 0.15, outputPerMillion: 0.6 },
  "openai/gpt-oss-120b": { inputPerMillion: 0.05, outputPerMillion: 0.25 },
});

export const PHASE0_MODEL_IDS: readonly string[] = Object.freeze(Object.keys(PHASE0_PRICES));

/** The default and the highest cap without `--allow-over-cap`, in USD. */
export const PHASE0_COST_CAP_USD = 1;

export const MESSAGE_OVERHEAD_TOKENS = 64;
export const PRICE_MARGIN = 2;

/**
 * OpenRouter's `:free` variants cost $0 per token (they are rate-limited
 * instead: 20 requests a minute and 50 a day account-wide without $10 of
 * lifetime credits). A well-formed `<vendor>/<model>:free` id is priced at
 * zero, so it can be called without growing the paid table; the ledger still
 * records every call, and a reported non-zero cost is still charged.
 */
export const FREE_MODEL_ID = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*:free$/;
export const FREE_PRICE: ModelPrice = Object.freeze({ inputPerMillion: 0, outputPerMillion: 0 });

export function isFreeModelId(model: string): boolean {
  return FREE_MODEL_ID.test(model);
}

export function priceFor(model: string): ModelPrice | undefined {
  if (Object.hasOwn(PHASE0_PRICES, model)) return PHASE0_PRICES[model];
  return isFreeModelId(model) ? FREE_PRICE : undefined;
}

const encoder = new TextEncoder();

/** An upper bound on the input tokens of `messages` (see the file header). */
export function inputTokenBound(messages: readonly ChatMessage[]): number {
  let tokens = 0;
  for (const message of messages) tokens += encoder.encode(message.content).length + MESSAGE_OVERHEAD_TOKENS;
  return tokens;
}

/** The most one call with these messages can cost, in USD. */
export function worstCaseCallUsd(price: ModelPrice, messages: readonly ChatMessage[]): number {
  const input = inputTokenBound(messages) * price.inputPerMillion;
  const output = GENERATION_MAX_TOKENS * price.outputPerMillion;
  return ((input + output) / 1_000_000) * PRICE_MARGIN;
}

export interface CostRefusal {
  readonly spentUsd: number;
  readonly reservedUsd: number;
  readonly worstCaseUsd: number;
  readonly capUsd: number;
}

/** One granted reservation; settle it exactly once. */
export interface CostReservation {
  readonly worstCaseUsd: number;
  /** Replaces the reservation with the reported cost, or keeps the worst case charged when none was reported. */
  settle(reportedUsd: number | null): { readonly chargedUsd: number; readonly reported: boolean };
}

export class CostLedger {
  readonly capUsd: number;
  #spent = 0;
  #reserved = 0;
  #refusal: CostRefusal | null = null;

  constructor(capUsd: number) {
    if (!Number.isFinite(capUsd) || capUsd <= 0) throw new RangeError(`the cost cap must be a positive number of USD, not ${String(capUsd)}`);
    this.capUsd = capUsd;
  }

  /** Money charged so far: reported costs plus the worst case of calls that reported none. */
  get spentUsd(): number {
    return this.#spent;
  }

  get reservedUsd(): number {
    return this.#reserved;
  }

  /** The first refusal, once the run has been stopped by the cap. */
  get refusal(): CostRefusal | null {
    return this.#refusal;
  }

  /** Grants a reservation, or refuses (and stops every later call) when it could take the run past the cap. */
  reserve(worstCaseUsd: number): CostReservation | CostRefusal {
    if (!Number.isFinite(worstCaseUsd) || worstCaseUsd < 0) throw new RangeError(`a worst case must be a non-negative number, not ${String(worstCaseUsd)}`);
    if (this.#refusal !== null) return this.#refusal;
    if (this.#spent + this.#reserved + worstCaseUsd > this.capUsd) {
      this.#refusal = { spentUsd: this.#spent, reservedUsd: this.#reserved, worstCaseUsd, capUsd: this.capUsd };
      return this.#refusal;
    }
    this.#reserved += worstCaseUsd;
    let settled = false;
    return {
      worstCaseUsd,
      settle: (reportedUsd) => {
        if (settled) throw new Error("a cost reservation was settled twice");
        settled = true;
        this.#reserved -= worstCaseUsd;
        // Floating-point drift: once nothing is in flight, nothing is reserved.
        if (this.#reserved < 1e-12) this.#reserved = 0;
        const reported = reportedUsd !== null && Number.isFinite(reportedUsd) && reportedUsd >= 0;
        const charged = reported ? reportedUsd : worstCaseUsd;
        this.#spent += charged;
        return { chargedUsd: charged, reported };
      },
    };
  }
}

export function isRefusal(value: CostReservation | CostRefusal): value is CostRefusal {
  return !("settle" in value);
}

export function formatUsd(usd: number): string {
  return `$${usd.toFixed(usd !== 0 && Math.abs(usd) < 0.01 ? 6 : 4)}`;
}
