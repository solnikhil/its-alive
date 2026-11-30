// The Verdict_Engine in the Page (task 21.3; R18.3, R21.1-R21.10;
// design.md "Verdict_Engine and the six ALIVE checks").
//
// The engine decides whether one Attempt's Creature_Code is ALIVE, from what
// the Page itself observed: its own Fetch_Log, the faults the Locked_Frame
// reported, its own clock and the Blocks `view` returned (R21.1). It never
// reads a verdict, score or claim from the creature: the frame host builds
// every ExecutionRecord from its own observations, and a returned view is
// only ever passed to the Block_Checker and compared (sandbox-rules.md).
//
// Three steps, in the order the Run_Controller asks for them (its `parse`,
// `execute` and `check` effects):
//
//   1. checkCreature(code): the shared Parse_Check (R18.3). It is the only
//      way to get a CheckedCreature, and runExecutions accepts nothing else,
//      so no Creature_Code reaches the Locked_Frame before it passed.
//   2. runExecutions(driver, creature, facts): one Execution at a time
//      through the frame host: the first Execution (setup with A and B, then
//      view), the A-swapped and B-swapped Executions with the Second_Samples
//      (check 3), and, when the first view passes the Block_Checker, one `on`
//      Execution per button Block in Block order, each from the setup state
//      (check 4, OD-11). The Result is the first view followed by each
//      button's view.
//   3. judgeAttempt(driver, run, facts, text): checks 1-5 with the shared
//      `checkExecutions`; when they pass, builds the Bundle with the shared
//      bundle code (serialised and loaded again, exactly as the Gallery will
//      load it), replays it through the same driver from the Bundle alone
//      (replay.ts) and decides checks 1-6 with the shared `decideVerdict`
//      (R21.2, R21.8). The first failure is reported with its number, name
//      and error text (R21.9); Blocks compare by every drawn field, images
//      by their src URL (R21.10).
//
// Stopping early. Executions run in the order check 5 scans them (first,
// A-swapped, B-swapped, buttons), and the engine stops at the first
// Execution that fails check 5 (a fault, or 10 s or more). Check 5 would
// report exactly that Execution whatever ran after it, so the verdict is the
// one the Phase 0 gate computes from every Execution, without spending up
// to 10 s on each Execution that cannot change it.
//
// Frame errors. A `frame-error` from the host (the frame could not start a
// Creature_Worker, broke the protocol or stopped answering) is never the
// creature's fault and never a pass: the engine stops and returns it as
// `frame-error`, and the run screen shows the "can't wake up in this
// browser" message (design departure 5) instead of burying the creature.
//
// Halting. An optional AbortSignal is checked before every Execution; once
// it is aborted the engine returns `halted` and starts nothing more (the
// controller's `halt` effect, R23.3).
//
// DOM-free: the engine talks to the frame only through ExecutionDriver.

import {
  BundleError,
  checkExecutions,
  decideVerdict,
  liveResult,
  parseBundle,
  serialiseBundle,
  type Bundle,
  type ButtonExecution,
  type CatalogEntryId,
  type CreatureMeta,
  type CreditLine,
  type ExecutionRecord,
  type InputRecord,
  type JsonValue,
  type ReplayRecord,
  type Result,
  type TrimmedSample,
  type Verdict,
  type VerdictInput,
} from "@its-alive/shared";
import { describeParseFailure, parseCheck, type ParseIssue, type ParseWarning } from "@its-alive/shared/parse-check";
import type { ExecutionDriver, ExecutionSamples, FrameExecution, FrameHostErrorReason } from "../run/execution.ts";
import { buttonsOf, failsCheck5 } from "../run/execution.ts";
import { replayBundleExecutions } from "../run/replay.ts";

// ---------------------------------------------------------------------------
// What the engine is given about the Run

/**
 * The Run's Server-made facts the Page holds (from `/api/run`): the Pair,
 * both Input_Records, both Second_Samples and the Credit_Lines. The samples
 * every Execution reads come from here, so the engine has one source for
 * them.
 */
export interface LiveRunFacts {
  readonly runId: string;
  /** Catalog_Entry ids of A and B, in pick order. */
  readonly pair: readonly [CatalogEntryId, CatalogEntryId];
  readonly inputs: readonly [InputRecord, InputRecord];
  readonly secondSamples: readonly [TrimmedSample, TrimmedSample];
  readonly creditLines: readonly CreditLine[];
}

/** The REQUIREMENTS and DESIGN sections of the Attempt's Generation_Text. */
export interface AttemptText {
  readonly requirementsText: string;
  readonly designText: string;
}

/** The Trimmed_Samples (`first`) and Second_Samples (`second`), by slot. */
export interface PairSamples {
  readonly first: ExecutionSamples;
  readonly second: ExecutionSamples;
}

export function samplesOf(facts: Pick<LiveRunFacts, "inputs" | "secondSamples">): PairSamples {
  return {
    first: { A: facts.inputs[0].sample, B: facts.inputs[1].sample },
    second: { A: facts.secondSamples[0], B: facts.secondSamples[1] },
  };
}

/** A caller passed the engine something it cannot use: a bug in the Page, not the creature. */
export class EngineInputError extends Error {
  override readonly name = "EngineInputError";
}

// ---------------------------------------------------------------------------
// Step 1: the Parse_Check (R18.3)

/** Creature_Code that passed the Parse_Check. Only checkCreature makes one. */
export interface CheckedCreature {
  readonly code: string;
  /** `meta` as the Parse_Check read it from the source: the only trusted name and mood. */
  readonly meta: CreatureMeta;
  readonly warnings: readonly ParseWarning[];
}

export type CreatureCheck =
  | { readonly ok: true; readonly creature: CheckedCreature }
  | {
      readonly ok: false;
      readonly errorType: "syntax" | "contract";
      /** One line per issue, for the repair prompt and the Tombstone. */
      readonly errorText: string;
      readonly issues: readonly [ParseIssue, ...ParseIssue[]];
    };

const CHECKED = new WeakSet<CheckedCreature>();

/** Runs the shared Parse_Check. Never throws. */
export function checkCreature(code: string): CreatureCheck {
  const parsed = parseCheck(code);
  if (!parsed.ok) {
    return { ok: false, errorType: parsed.issues[0].errorType, errorText: describeParseFailure(parsed), issues: parsed.issues };
  }
  const creature: CheckedCreature = Object.freeze({ code, meta: Object.freeze({ ...parsed.meta }), warnings: parsed.warnings });
  CHECKED.add(creature);
  return { ok: true, creature };
}

function assertChecked(creature: CheckedCreature): void {
  if (!CHECKED.has(creature)) throw new EngineInputError("Creature_Code must pass checkCreature (the Parse_Check) before any Execution");
}

// ---------------------------------------------------------------------------
// Step 2: the Executions (R21.3-R21.7, OD-11)

/** Which Execution of the Attempt one was. */
export type ExecutionRole =
  | { readonly kind: "base" }
  | { readonly kind: "a-swapped" }
  | { readonly kind: "b-swapped" }
  | { readonly kind: "button"; readonly index: number; readonly action: string };

export interface LoggedExecution {
  readonly role: ExecutionRole;
  readonly execution: FrameExecution;
}

/** The Executions of one Attempt, and exactly what the verdict reads. */
export interface AttemptRun {
  readonly creature: CheckedCreature;
  readonly samples: PairSamples;
  /** What checks 1-5 read; null and [] mark Executions not run after a check 5 failure. */
  readonly input: VerdictInput;
  /** The first Execution's setup state, the state every button is pressed from; null when it faulted. */
  readonly setupState: JsonValue | null;
  /** Every Execution, in the order it ran. */
  readonly log: readonly LoggedExecution[];
}

/** The frame, not the creature, could not run an Execution. */
export interface FrameUnavailable {
  readonly status: "frame-error";
  readonly role: ExecutionRole | { readonly kind: "replay" };
  readonly reason: FrameHostErrorReason;
  readonly message: string;
}

export interface Halted {
  readonly status: "halted";
}

export type RunOutcome = { readonly status: "ran"; readonly run: AttemptRun } | FrameUnavailable | Halted;

export interface EngineOptions {
  /** Checked before every Execution; once aborted, nothing more starts. */
  readonly signal?: AbortSignal;
}

/** Runs every Execution the verdict needs, one at a time, through `driver`. */
export async function runExecutions(driver: ExecutionDriver, creature: CheckedCreature, facts: Pick<LiveRunFacts, "inputs" | "secondSamples">, options: EngineOptions = {}): Promise<RunOutcome> {
  assertChecked(creature);
  const samples = samplesOf(facts);
  const log: LoggedExecution[] = [];
  const stopped = (): boolean => options.signal?.aborted === true;

  const step = async (role: ExecutionRole, run: () => Promise<FrameExecution>): Promise<ExecutionRecord | FrameUnavailable | Halted> => {
    if (stopped()) return HALTED;
    const execution = await run();
    log.push({ role, execution });
    if (execution.status === "frame-error") return { status: "frame-error", role, reason: execution.reason, message: execution.message };
    return execution.record;
  };

  if (stopped()) return HALTED;
  driver.init(creature.code);

  const first = await driver.execute({ mode: "setup" }, samples.first);
  log.push({ role: { kind: "base" }, execution: first });
  if (first.status === "frame-error") return { status: "frame-error", role: { kind: "base" }, reason: first.reason, message: first.message };
  const base = first.record;
  const setupState = first.state;

  const finish = (aSwapped: ExecutionRecord | null, bSwapped: ExecutionRecord | null, buttons: readonly ButtonExecution[]): RunOutcome => ({
    status: "ran",
    run: { creature, samples, input: { samples, base, aSwapped, bSwapped, buttons }, setupState, log },
  });
  if (failsCheck5(base)) return finish(null, null, []);

  const aSwapped = await step({ kind: "a-swapped" }, () => driver.execute({ mode: "setup" }, { A: samples.second.A, B: samples.first.B }));
  if (!isRecord(aSwapped)) return aSwapped;
  if (failsCheck5(aSwapped)) return finish(aSwapped, null, []);

  const bSwapped = await step({ kind: "b-swapped" }, () => driver.execute({ mode: "setup" }, { A: samples.first.A, B: samples.second.B }));
  if (!isRecord(bSwapped)) return bSwapped;
  if (failsCheck5(bSwapped)) return finish(aSwapped, bSwapped, []);

  const buttons: ButtonExecution[] = [];
  const state = setupState;
  if (state !== null) {
    for (const [index, { action }] of buttonsOf(base.view?.value, samples.first).entries()) {
      const pressed = await step({ kind: "button", index, action }, () => driver.execute({ mode: "on", action, state }, samples.first));
      if (!isRecord(pressed)) return pressed;
      buttons.push({ action, execution: pressed });
      if (failsCheck5(pressed)) break;
    }
  }
  return finish(aSwapped, bSwapped, buttons);
}

// ---------------------------------------------------------------------------
// Step 3: the verdict (R21.2, R21.8, R21.9)

export type Judgement =
  | {
      readonly status: "judged";
      readonly verdict: Verdict;
      /** The live Result, when ALIVE: the expected Result to publish (R25.7). */
      readonly expectedResult: Result | null;
      /** The Bundle check 6 replayed, when checks 1-5 passed and it could be built. */
      readonly bundle: Bundle | null;
    }
  | FrameUnavailable
  | Halted;

/**
 * Decides checks 1-6 for an Attempt's Executions. Check 6 builds the Bundle
 * from `facts`, the Parse_Check's `meta`, `text` and the live Result, loads
 * it back from its serialised text and replays it from the Bundle alone.
 */
export async function judgeAttempt(driver: ExecutionDriver, run: AttemptRun, facts: LiveRunFacts, text: AttemptText, options: EngineOptions = {}): Promise<Judgement> {
  const outcome = checkExecutions(run.input);
  if ("alive" in outcome) return { status: "judged", verdict: outcome, expectedResult: null, bundle: null };

  const expectedResult = liveResult(run.input);
  let bundle: Bundle | null = null;
  let replay: ReplayRecord | undefined;
  try {
    bundle = parseBundle(serialiseBundle(buildLiveBundle(facts, run.creature, text, expectedResult)));
  } catch (error: unknown) {
    if (!(error instanceof BundleError)) throw error;
    replay = { kind: "could-not-run", errorText: `the bundle could not be built: ${error.message}` };
  }
  if (bundle !== null) {
    if (options.signal?.aborted === true) return HALTED;
    const replayed = await replayBundleExecutions(driver, bundle, options);
    if (replayed.status === "halted") return HALTED;
    if (replayed.status === "frame-error") return { status: "frame-error", role: { kind: "replay" }, reason: replayed.reason, message: replayed.message };
    replay = replayed.record;
  }
  if (replay === undefined) throw new EngineInputError("check 6 has neither a replay nor a reason it could not run");
  const verdict = decideVerdict(run.input, replay);
  return { status: "judged", verdict, expectedResult: verdict.alive ? expectedResult : null, bundle };
}

/**
 * The Bundle of a live Run (R30.1), as the Page knows it: the Server builds
 * the stored one from its own copies (R25.3); this one exists for check 6.
 * Images are the distinct image Blocks the Result shows, keyed by their URL
 * as the Bundle_Store keys them.
 */
export function buildLiveBundle(facts: LiveRunFacts, creature: CheckedCreature, text: AttemptText, expectedResult: Result): Bundle {
  const sources = [...new Set(expectedResult.flatMap((blocks) => blocks.flatMap((block) => (block.kind === "image" ? [block.src] : []))))];
  return {
    schema: 1,
    runId: facts.runId,
    pair: facts.pair,
    creature: creature.meta,
    creatureCode: creature.code,
    requirementsText: text.requirementsText,
    designText: text.designText,
    inputs: facts.inputs,
    secondSamples: facts.secondSamples,
    images: sources.map((src) => ({ src, bytesKey: src })),
    creditLines: facts.creditLines,
    expectedResult,
  };
}

// ---------------------------------------------------------------------------
// All three steps

export type AttemptEvaluation =
  | { readonly stage: "parse"; readonly failure: Extract<CreatureCheck, { ok: false }> }
  | { readonly stage: "check"; readonly run: AttemptRun; readonly verdict: Verdict; readonly expectedResult: Result | null; readonly bundle: Bundle | null }
  | { readonly stage: "frame-error"; readonly error: FrameUnavailable }
  | { readonly stage: "halted" };

/** Parse_Check, Executions and verdict for one Attempt. */
export async function evaluateAttempt(driver: ExecutionDriver, code: string, facts: LiveRunFacts, text: AttemptText, options: EngineOptions = {}): Promise<AttemptEvaluation> {
  const checked = checkCreature(code);
  if (!checked.ok) return { stage: "parse", failure: checked };
  const ran = await runExecutions(driver, checked.creature, facts, options);
  if (ran.status === "frame-error") return { stage: "frame-error", error: ran };
  if (ran.status === "halted") return { stage: "halted" };
  const judged = await judgeAttempt(driver, ran.run, facts, text, options);
  if (judged.status === "frame-error") return { stage: "frame-error", error: judged };
  if (judged.status === "halted") return { stage: "halted" };
  return { stage: "check", run: ran.run, verdict: judged.verdict, expectedResult: judged.expectedResult, bundle: judged.bundle };
}

// ---------------------------------------------------------------------------
// Helpers

const HALTED: Halted = Object.freeze({ status: "halted" });

function isRecord(value: ExecutionRecord | FrameUnavailable | Halted): value is ExecutionRecord {
  return !("status" in value);
}
