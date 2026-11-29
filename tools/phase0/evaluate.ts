// Evaluate one Creature against one Pair's samples (task 6.4; R18.3, R19,
// R21.1–R21.7, OD-11). The Phase 0 CLI (task 6.8) calls this for every
// Attempt; the fixture tests in `evaluate.test.ts` prove each check can fail.
//
// Pipeline:
//
//   1. Parse_Check (`@its-alive/shared/parse-check`). A failure stops here
//      with a parse-stage result: no Execution is started, so the model's
//      code never runs when its shape is already wrong.
//   2. Three `setup` Executions, started together: the base (A1, B1), the
//      A swap (A2, B1) and the B swap (A1, B2), where A2 and B2 are the
//      Second_Samples (check 3).
//   3. As soon as the base Execution has a valid view, one `on` Execution
//      per button Block of that view, in Block order, each from the base
//      setup state (check 4, "pressing each button once, from the setup
//      state"). These start while the swaps may still be running.
//   4. `checkExecutions` (checks 5, 1, 2, 3, 4) on the records the sandbox
//      runner observed. Check 6 (replay) needs the Bundle (task 22) and is
//      not part of Phase 0.
//
// Concurrency. Every Execution is one fresh child process. They are
// independent, so they run in parallel, bounded by a `Limiter` the caller can
// share across Pairs and models: a 10-Pair run never has more than
// `limit.size` children alive, and a creature that loops forever costs one
// 10 s slot per Execution instead of serialising the run. The wall time of
// one healthy evaluation is about two Executions (setup, then the buttons).
//
// Buttons are run only when the base view passes the Block_Checker. When it
// does not, check 2 reports the base view before it would ever look at a
// button, and an invalid view has no trustworthy button list. When the base
// Execution faulted there is no setup state to press buttons from, and
// check 5 reports the fault first.
//
// Outcomes:
//   - "parse":      the Parse_Check failed; `failure.kind` is "parse".
//   - "checks":     the Executions ran; `passed` says whether checks 1–5 all
//                   held, and `failure` (kind "check") names the first
//                   failure otherwise.
//   - "host-error": the sandbox itself failed (or built an inconsistent
//                   record). Not the creature's fault: never ALIVE, never a
//                   repair prompt, reported to the operator instead.
//
// `failure` has the same shape as the Prompt_Builder's RepairFailure
// (`packages/worker/src/prompt.ts`) for the "parse" and "check" kinds, so
// the CLI passes it straight into a repair prompt.

import { availableParallelism } from "node:os";

import type { AliveCheckNumber, BlockCheckContext, ButtonBlock, JsonValue, Mood, SampleSlot } from "@its-alive/shared";
import { checkBlocks, createBlockCheckContext } from "@its-alive/shared";
import type { ParseIssue, ParseWarning } from "@its-alive/shared/parse-check";
import { describeParseFailure, parseCheck } from "@its-alive/shared/parse-check";
import type { ButtonExecution, ChecksOutcome, VerdictFailure, VerdictInput } from "@its-alive/shared/verdict";
import { VerdictInputError, checkExecutions } from "@its-alive/shared/verdict";

import type { ExecutionRequest, SandboxExecution, SandboxHostError, SandboxRan } from "./sandbox-runner.ts";
import { runExecution } from "./sandbox-runner.ts";

// ---------------------------------------------------------------------------
// Limiter

/** A counting semaphore over async tasks. Share one across evaluations to cap the live child processes. */
export interface Limiter {
  /** The most tasks running at once. */
  readonly size: number;
  /** Runs `task` once a slot is free; settles with the task. */
  run<T>(task: () => Promise<T>): Promise<T>;
}

/** The default number of sandbox children alive at once: one per core, between 2 and 8. */
export function defaultConcurrency(): number {
  return Math.max(2, Math.min(8, availableParallelism()));
}

export function createLimiter(size: number = defaultConcurrency()): Limiter {
  if (!Number.isInteger(size) || size < 1) throw new RangeError(`a limiter needs a whole number of slots of at least 1, not ${String(size)}`);
  let active = 0;
  const waiting: (() => void)[] = [];
  const release = (): void => {
    const next = waiting.shift();
    if (next === undefined) active--;
    else next();
  };
  return {
    size,
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (active < size) active++;
      else await new Promise<void>((resolve) => waiting.push(resolve));
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Types

/** A Pair's samples as the lab hands them out: `first` are the Trimmed_Samples, `second` the Second_Samples. */
export interface PairSamples {
  readonly first: Readonly<Record<SampleSlot, JsonValue>>;
  readonly second: Readonly<Record<SampleSlot, JsonValue>>;
}

/** Which Execution a sandbox run was, for reports and diagnostics. */
export type ExecutionRole =
  | { readonly kind: "base" }
  | { readonly kind: "a-swapped" }
  | { readonly kind: "b-swapped" }
  | { readonly kind: "button"; readonly index: number; readonly action: string };

export interface EvaluatedExecution {
  readonly role: ExecutionRole;
  readonly result: SandboxExecution;
}

/** Why the creature failed, in the Prompt_Builder's RepairFailure shape (plus the check's name and error type). */
export type EvaluationFailure =
  | {
      readonly kind: "parse";
      readonly errorType: "syntax" | "contract";
      readonly errorText: string;
      readonly issues: readonly [ParseIssue, ...ParseIssue[]];
    }
  | {
      readonly kind: "check";
      readonly check: AliveCheckNumber;
      readonly checkName: string;
      readonly errorType: VerdictFailure["errorType"];
      readonly errorText: string;
    };

interface EvaluationBase {
  readonly warnings: readonly ParseWarning[];
  /** Wall time of the whole evaluation, parse check included. */
  readonly elapsedMs: number;
}

export interface ParseStageEvaluation extends EvaluationBase {
  readonly stage: "parse";
  readonly passed: false;
  readonly failure: Extract<EvaluationFailure, { kind: "parse" }>;
}

export interface ChecksStageEvaluation extends EvaluationBase {
  readonly stage: "checks";
  /** True when checks 1–5 all held. */
  readonly passed: boolean;
  /** The first failure; null when `passed`. */
  readonly failure: Extract<EvaluationFailure, { kind: "check" }> | null;
  /** `meta` as written in the source (the Parse_Check's reading, never the creature's own claim). */
  readonly meta: { readonly name: string; readonly mood: Mood };
  /** Exactly what `checkExecutions` was given. */
  readonly input: VerdictInput;
  /** The base Execution's setup state, the state buttons are pressed from; null when it faulted. */
  readonly setupState: JsonValue | null;
  readonly executions: readonly EvaluatedExecution[];
}

export interface HostErrorEvaluation extends EvaluationBase {
  readonly stage: "host-error";
  readonly passed: false;
  readonly message: string;
  readonly executions: readonly EvaluatedExecution[];
}

export type CreatureEvaluation = ParseStageEvaluation | ChecksStageEvaluation | HostErrorEvaluation;

export interface EvaluateOptions {
  /** Caps the sandbox children alive at once. Defaults to a fresh limiter of `defaultConcurrency()` slots. */
  readonly limiter?: Limiter;
}

// ---------------------------------------------------------------------------
// evaluateCreature

/**
 * Parse-checks `creatureCode`, runs every Execution checks 1–5 need in the
 * sandbox and applies the checks. Resolves for anything the creature does;
 * rejects only for a caller bug (for example samples that are not JSON).
 */
export async function evaluateCreature(creatureCode: string, samples: PairSamples, options: EvaluateOptions = {}): Promise<CreatureEvaluation> {
  const started = performance.now();
  const elapsed = (): number => performance.now() - started;
  const limiter = options.limiter ?? createLimiter();

  const parsed = parseCheck(creatureCode);
  if (!parsed.ok) {
    const [first] = parsed.issues;
    return {
      stage: "parse",
      passed: false,
      failure: { kind: "parse", errorType: first.errorType, errorText: describeParseFailure(parsed), issues: parsed.issues },
      warnings: parsed.warnings,
      elapsedMs: elapsed(),
    };
  }

  const executions: EvaluatedExecution[] = [];
  const run = async (role: ExecutionRole, request: ExecutionRequest): Promise<SandboxExecution> => {
    const result = await limiter.run(() => runExecution(request));
    executions.push({ role, result });
    return result;
  };
  const setup = (role: ExecutionRole, slots: Readonly<Record<SampleSlot, JsonValue>>): Promise<SandboxExecution> =>
    run(role, { creatureCode, mode: "setup", samples: slots });

  const firstContext = createBlockCheckContext([samples.first.A, samples.first.B]);
  const basePromise = setup({ kind: "base" }, samples.first);
  const aSwappedPromise = setup({ kind: "a-swapped" }, { A: samples.second.A, B: samples.first.B });
  const bSwappedPromise = setup({ kind: "b-swapped" }, { A: samples.first.A, B: samples.second.B });
  const buttonsPromise = basePromise.then((base) => runButtons(base, firstContext, (role, request) => run(role, request), creatureCode, samples.first));

  const [base, aSwapped, bSwapped, buttons] = await Promise.all([basePromise, aSwappedPromise, bSwappedPromise, buttonsPromise]);

  const hostError = [base, aSwapped, bSwapped, ...buttons.map((button) => button.result)].find((result): result is SandboxHostError => result.status === "host-error");
  if (hostError !== undefined) {
    return { stage: "host-error", passed: false, message: hostError.message, warnings: parsed.warnings, elapsedMs: elapsed(), executions: ordered(executions) };
  }

  const input: VerdictInput = {
    samples,
    base: (base as SandboxRan).record,
    aSwapped: (aSwapped as SandboxRan).record,
    bSwapped: (bSwapped as SandboxRan).record,
    buttons: buttons.map(({ action, result }): ButtonExecution => ({ action, execution: (result as SandboxRan).record })),
  };

  let outcome: ChecksOutcome;
  try {
    outcome = checkExecutions(input);
  } catch (error) {
    if (!(error instanceof VerdictInputError)) throw error;
    return {
      stage: "host-error",
      passed: false,
      message: `the evaluator built an inconsistent record: ${error.message}`,
      warnings: parsed.warnings,
      elapsedMs: elapsed(),
      executions: ordered(executions),
    };
  }

  return {
    stage: "checks",
    passed: !("alive" in outcome),
    failure:
      "alive" in outcome
        ? { kind: "check", check: outcome.check.number, checkName: outcome.check.name, errorType: outcome.errorType, errorText: outcome.errorText }
        : null,
    meta: parsed.meta,
    input,
    setupState: (base as SandboxRan).state,
    warnings: parsed.warnings,
    elapsedMs: elapsed(),
    executions: ordered(executions),
  };
}

interface ButtonRun {
  readonly action: string;
  readonly result: SandboxExecution;
}

/** One `on` Execution per button of a valid base view, from the base setup state; none otherwise. */
async function runButtons(
  base: SandboxExecution,
  context: BlockCheckContext,
  run: (role: ExecutionRole, request: ExecutionRequest) => Promise<SandboxExecution>,
  creatureCode: string,
  slots: Readonly<Record<SampleSlot, JsonValue>>,
): Promise<readonly ButtonRun[]> {
  if (base.status !== "ran" || base.state === null || base.record.view === null) return [];
  const view = base.record.view.value;
  if (!checkBlocks(view, context).ok) return [];
  const state = base.state;
  const buttons = (view as readonly { kind: string }[]).filter((block): block is ButtonBlock => block.kind === "button");
  return Promise.all(
    buttons.map(async ({ action }, index) => ({
      action,
      result: await run({ kind: "button", index, action }, { creatureCode, mode: "on", action, state, samples: slots }),
    })),
  );
}

const ROLE_ORDER: Readonly<Record<ExecutionRole["kind"], number>> = { base: 0, "a-swapped": 1, "b-swapped": 2, button: 3 };

/** Executions in the order the verdict reads them: base, A swap, B swap, buttons in Block order. */
function ordered(executions: readonly EvaluatedExecution[]): readonly EvaluatedExecution[] {
  const rank = (role: ExecutionRole): number => ROLE_ORDER[role.kind] * 1_000 + (role.kind === "button" ? role.index : 0);
  return [...executions].sort((a, b) => rank(a.role) - rank(b.role));
}
