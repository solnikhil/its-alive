// Verdict_Engine core (R21): the pure function that decides whether a
// Creature is ALIVE from records the host gathered itself. The host is the
// Page's Run_Controller in the product and the Phase 0 CLI in tools/phase0;
// both import this module, so the gate measured in Phase 0 is the gate the
// product applies.
//
// What goes in (R21.1). Only host-observed data: which samples each
// Execution asked for (the Fetch_Log, recorded by the host before it answers
// `alive.fetch`, R17.5), the faults the Harness and Locked_Frame reported,
// the elapsed time the host measured, and the value `view` returned. Nothing
// a Creature says about itself is read: a returned view is only ever passed
// to the Block_Checker and compared, never searched for a verdict, score or
// claim. `meta` is not an input at all.
//
// The Executions (R21.3–R21.7, OD-11):
//
// - `base`: `setup` with samples A and B, then `view`. Its view is the first
//   Block list of the Result.
// - `aSwapped`: `setup` with A's Second_Sample and B, then `view` (check 3).
// - `bSwapped`: `setup` with A and B's Second_Sample, then `view` (check 3).
// - `buttons`: one per button Block of the base view, in Block order:
//   `on(action, setupState)` then `view`. These views are the rest of the
//   Result. Every button starts from the base setup state, as the contract
//   says ("Pressing each button once, from the setup state").
// - check 6 (replays) is supplied by the caller as a `ReplayRecord`: the same
//   base and button Executions re-run from the built Bundle with no network.
//   This module compares them; building and replaying the Bundle is the
//   caller's job (task 22). Phase 0 calls `checkExecutions` (checks 1–5) only.
//
// Evaluation order. R21.9 says to stop at the first failure. The checks are
// numbered 1–6, but they are evaluated in the order 5, 1, 2, 3, 4, 6, and a
// failure is always reported under its own number and name:
//
// - Check 5 (faults, timeouts) goes first because a fault usually destroys
//   the data the other checks read. A `setup` that throws before
//   `alive.fetch("B")` would otherwise be reported as check 1 "B was never
//   fetched", and a timeout as check 2 "no view". The fault is the real cause
//   and the one the repair prompt must name. Executions are scanned in the
//   order base, aSwapped, bSwapped, buttons; the first fault of the first
//   faulty Execution is reported.
// - Checks 1–4 then run in number order on fault-free data.
// - Check 6 runs last because it is the most expensive for the caller to
//   produce and only means something once checks 1–5 hold.
//
// Choices made here (recorded in docs/kiro-log.md):
//
// - Check 1 counts only the base Execution's Fetch_Log (R21.3). "Exactly one
//   request for A and exactly one for B" means any duplicate fails: two
//   fetches of A, or A once and B twice, fail check 1 even though both inputs
//   were read. Order does not matter.
// - Check 2 runs the Block_Checker on every view the lab looked at, not only
//   the Result's views: the two swapped views are checked too, each against
//   the samples that Execution could read (R20.7). An invalid swapped view
//   would otherwise make check 3 pass trivially ("undefined differs from the
//   base view"). The contract tells the model "Valid blocks" for every call.
//   The title and Result_Block rules are part of `checkBlocks` (R20.2, R20.3).
// - "What is shown" for checks 3, 4 and 6 is every field of a Block: `kind`,
//   its own fields and `shake`/`glow`, because the Renderer draws all of them
//   (R33.4). A button's `action` counts as part of the Block: it is not
//   drawn, but it decides what the button does, and two lists differing only
//   in an action are different creatures for replay. Key order inside a
//   Block does not count; Block order does. Numbers compare by value, so
//   0 and -0 are the same.
// - Image Blocks compare by `src`, the upstream URL copied from a sample
//   (R21.10). The Page substitutes the scaled `data:` URL only inside the
//   Locked_Frame (R12.5), so it never appears in a view; comparing the view's
//   own `src` field is comparing by URL.
// - Check 4 (OD-11): pressing a button passes only when the view after it
//   cannot be explained as "the base view with that one button changed,
//   moved or removed". Precisely: let `rest` be the base view without the
//   pressed button. The check fails when the new view equals `rest`, or when
//   deleting one button Block from the new view gives `rest`. So relabelling
//   or moving the pressed button alone fails; changing, adding, removing or
//   reordering any other Block passes, including another button.
// - Check 5: an Execution fails when it reported any fault or when its
//   elapsed time is 10,000 ms or more (R21.7; the Locked_Frame's watchdog
//   terminates it at 10 s, R16.5).
//
// Host errors. A record that contradicts itself (an Execution with no view
// and no fault, a button list that does not match the base view's buttons,
// a negative elapsed time, or a missing Execution the verdict needs) is a bug
// in the host, not the Creature. It throws `VerdictInputError` instead of
// burying a Creature for the host's mistake. A host may stop early after a
// failure: pass `null` for Executions it did not run and an empty `buttons`
// list. The verdict only throws when it reaches a check that needs the
// missing record, which cannot happen after a failure earlier in the order.
//
// Output. `{ alive: true }`, or `{ alive: false, check, errorType, errorText }`.
// `errorText` is one plain paragraph for the repair prompt (R22.2) and the
// visitor's Tombstone (R22.9), at most 2,000 characters (R18.5). `errorType`
// is from the fixed list the browser may publish (R25.4, R26.3): the fault's
// kind for a check 5 failure, "invalid-blocks" for check 2, otherwise
// "check-failed".

import { checkBlocks, createBlockCheckContext, type BlockCheckContext } from "./block-checker.ts";
import {
  ALIVE_CHECK_NAMES,
  HARNESS_LIMITS,
  type AliveCheckNumber,
  type CreatureFunction,
  type ErrorType,
  type SampleSlot,
} from "./creature-contract.ts";
import type { Block, ButtonBlock, Result } from "./types.ts";

// ---------------------------------------------------------------------------
// Input types (host-side records)

/**
 * The fault kinds an Execution can report (R16.3–R16.5, R18.1, R18.2, R19.5–R19.7).
 * A superset of the Harness's HARNESS_FAULT_KINDS, so every Harness fault
 * maps onto a record without loss; "contract" is a runtime contract break,
 * such as `setup` not being a function.
 */
export const FAULT_KINDS = [
  "thrown",
  "unhandled-rejection",
  "forbidden-api",
  "policy-violation",
  "execution-timeout",
  "state-not-json",
  "contract",
] as const satisfies readonly ErrorType[];
export type FaultKind = (typeof FAULT_KINDS)[number];

/** One fault the Harness or the Locked_Frame reported for an Execution. */
export interface ExecutionFault {
  readonly kind: FaultKind;
  /** The reported message, already capped at 2,000 characters by the Harness (R18.5). */
  readonly message: string;
  /** The Creature function that was running, or null when none was (e.g. a policy violation). */
  readonly fn: CreatureFunction | null;
}

/** What the host observed about one Execution. */
export interface ExecutionRecord {
  /** Every `alive.fetch` request, in the order the host received them (R17.5). */
  readonly fetchLog: readonly SampleSlot[];
  /** Every fault reported, in order. */
  readonly faults: readonly ExecutionFault[];
  /** Milliseconds from starting the Creature_Worker to the Execution's end, measured by the host. */
  readonly elapsedMs: number;
  /**
   * The value `view` returned, wrapped so that a returned `undefined` is
   * representable; null when the Execution ended without a view, which
   * requires at least one fault.
   */
  readonly view: { readonly value: unknown } | null;
}

/** The Execution for one button of the base view: `on(action, setupState)` then `view`. */
export interface ButtonExecution {
  /** The button's action, as found in the base view. */
  readonly action: string;
  readonly execution: ExecutionRecord;
}

/** The samples each Execution could read. `first` is the Run's Trimmed_Samples; `second` the Second_Samples. */
export interface VerdictSamples {
  readonly first: Readonly<Record<SampleSlot, unknown>>;
  readonly second: Readonly<Record<SampleSlot, unknown>>;
}

/** Everything checks 1–5 need. `null` marks an Execution the host skipped after a failure. */
export interface VerdictInput {
  readonly samples: VerdictSamples;
  readonly base: ExecutionRecord;
  readonly aSwapped: ExecutionRecord | null;
  readonly bSwapped: ExecutionRecord | null;
  /** One per button Block of the base view, in Block order. May be empty when the base view is invalid. */
  readonly buttons: readonly ButtonExecution[];
}

/**
 * Check 6's input, supplied by the caller: either the replayed base and
 * button Executions, run from the built Bundle with no network, or the reason
 * the Bundle could not be built or replayed at all.
 */
export type ReplayRecord =
  | { readonly kind: "ran"; readonly base: ExecutionRecord; readonly buttons: readonly ButtonExecution[] }
  | { readonly kind: "could-not-run"; readonly errorText: string };

// ---------------------------------------------------------------------------
// Output types

export interface VerdictFailure {
  readonly alive: false;
  readonly check: { readonly number: AliveCheckNumber; readonly name: string };
  readonly errorType: ErrorType;
  /** Repair-prompt ready, at most 2,000 characters. */
  readonly errorText: string;
}

/** The outcome of checks 1–5: all passed, or the first failure. */
export type ChecksOutcome = { readonly passed: true } | VerdictFailure;

export type Verdict = { readonly alive: true } | VerdictFailure;

/** A record the host built inconsistently. Not the Creature's fault. */
export class VerdictInputError extends Error {
  override readonly name = "VerdictInputError";
}

// ---------------------------------------------------------------------------
// Entry points

/**
 * Runs checks 5, 1, 2, 3 and 4 (in that order) and returns the first
 * failure, or `{ passed: true }`. This is the Phase 0 gate and the first half
 * of `decideVerdict`.
 */
export function checkExecutions(input: VerdictInput): ChecksOutcome {
  return (
    checkNoFaults(input) ??
    checkBothInputsRead(input.base) ??
    checkShowsSomethingReal(input) ??
    checkBothInputsMatter(input) ??
    checkButtonsDoSomething(input) ??
    PASSED
  );
}

/**
 * Decides the verdict from checks 1–6 (R21.2). Call `checkExecutions` first,
 * build and replay the Bundle only when it passes, then call this with the
 * replay; the checks are cheap and re-run here so the verdict never depends
 * on the caller passing an earlier outcome along.
 */
export function decideVerdict(input: VerdictInput, replay: ReplayRecord): Verdict {
  const outcome = checkExecutions(input);
  if ("alive" in outcome) return outcome;
  return checkReplays(input, replay) ?? ALIVE;
}

const PASSED: ChecksOutcome = Object.freeze({ passed: true });
const ALIVE: Verdict = Object.freeze({ alive: true });

// ---------------------------------------------------------------------------
// Check 5: no faults (R21.7)

/** Check 5 over every Execution provided, in the order base, aSwapped, bSwapped, buttons. */
export function checkNoFaults(input: VerdictInput): VerdictFailure | undefined {
  for (const { label, record } of labelledExecutions(input)) {
    const failure = faultFailure(5, label, record);
    if (failure !== undefined) return failure;
  }
  return undefined;
}

function faultFailure(number: 5 | 6, label: string, record: ExecutionRecord): VerdictFailure | undefined {
  if (!Number.isFinite(record.elapsedMs) || record.elapsedMs < 0) {
    throw new VerdictInputError(`${label} has an invalid elapsed time`);
  }
  const fault = record.faults[0];
  if (fault !== undefined) {
    const where = fault.fn === null ? "" : ` in ${fault.fn}`;
    const more = record.faults.length > 1 ? ` (${String(record.faults.length - 1)} more fault(s) followed)` : "";
    return failure(number, fault.kind, `${label} reported ${FAULT_PHRASES[fault.kind]}${where}: ${fault.message}${more}`);
  }
  if (record.elapsedMs >= HARNESS_LIMITS.executionTimeoutMs) {
    return failure(
      number,
      "execution-timeout",
      `${label} took ${String(Math.round(record.elapsedMs))} ms; every call must finish within ${String(HARNESS_LIMITS.executionTimeoutMs)} ms`,
    );
  }
  if (record.view === null) throw new VerdictInputError(`${label} ended without a view and without a fault`);
  return undefined;
}

const FAULT_PHRASES: Readonly<Record<FaultKind, string>> = {
  thrown: "an error",
  "unhandled-rejection": "an unhandled promise rejection",
  "forbidden-api": "a forbidden call",
  "policy-violation": "a frame policy violation",
  "execution-timeout": "a timeout",
  "state-not-json": "a state that is not plain JSON",
  contract: "a broken creature contract",
};

// ---------------------------------------------------------------------------
// Check 1: both inputs read (R21.3)

/** Check 1 on the base Execution's Fetch_Log: exactly one request for A and one for B. */
export function checkBothInputsRead(base: ExecutionRecord): VerdictFailure | undefined {
  const a = base.fetchLog.filter((slot) => slot === "A").length;
  const b = base.fetchLog.filter((slot) => slot === "B").length;
  if (a === 1 && b === 1) return undefined;
  const order = base.fetchLog.length === 0 ? "no requests" : `requests in order: ${base.fetchLog.join(", ")}`;
  return failure(
    1,
    "check-failed",
    `setup fetched A ${times(a)} and B ${times(b)} (${order}); it must call alive.fetch("A") and alive.fetch("B") exactly once each`,
  );
}

function times(n: number): string {
  return n === 1 ? "once" : `${String(n)} times`;
}

// ---------------------------------------------------------------------------
// Check 2: shows something real (R21.4, R20)

/** Check 2: every view the lab looked at passes the Block_Checker against the samples its Execution could read. */
export function checkShowsSomethingReal(input: VerdictInput): VerdictFailure | undefined {
  const contexts = sampleContexts(input.samples);
  // The button list can be matched to the base view only once the base view
  // is known to be valid, so the base view is checked first on its own.
  const baseFailure = blockFailure(BASE_LABEL, viewOf(BASE_LABEL, input.base), contexts.first);
  if (baseFailure !== undefined) return baseFailure;
  const views: { label: string; record: ExecutionRecord; context: BlockCheckContext }[] = [
    { label: A_SWAPPED_LABEL, record: required(input.aSwapped, A_SWAPPED_LABEL), context: contexts.aSwapped },
    { label: B_SWAPPED_LABEL, record: required(input.bSwapped, B_SWAPPED_LABEL), context: contexts.bSwapped },
  ];
  for (const [i, button] of alignButtons(validView(input.base), input.buttons).entries()) {
    views.push({ label: buttonLabel(i, button.block), record: button.execution, context: contexts.first });
  }
  for (const { label, record, context } of views) {
    const found = blockFailure(label, viewOf(label, record), context);
    if (found !== undefined) return found;
  }
  return undefined;
}

function blockFailure(label: string, view: unknown, context: BlockCheckContext): VerdictFailure | undefined {
  const result = checkBlocks(view, context);
  if (result.ok) return undefined;
  return failure(2, "invalid-blocks", `the view from ${label} was rejected at ${result.path} (${result.rule}): ${result.message}`);
}

// ---------------------------------------------------------------------------
// Check 3: both inputs matter (R21.5)

/** Check 3: the view changes when A's sample is swapped, and when B's is. Assumes check 2 passed. */
export function checkBothInputsMatter(input: VerdictInput): VerdictFailure | undefined {
  const base = validView(input.base);
  for (const [slot, record, label] of [
    ["A", input.aSwapped, A_SWAPPED_LABEL],
    ["B", input.bSwapped, B_SWAPPED_LABEL],
  ] as const) {
    if (sameBlocks(base, validView(required(record, label)))) {
      return failure(
        3,
        "check-failed",
        `with sample ${slot} replaced by a second sample of the same API (same shape, other values), the first view did not change: ${showView(base)}. The view must depend on values read from ${slot}`,
      );
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Check 4: button does something (R21.6, OD-11)

/** Check 4: every button of the base view changes at least one other Block. Assumes check 2 passed. */
export function checkButtonsDoSomething(input: VerdictInput): VerdictFailure | undefined {
  const base = validView(input.base);
  for (const [i, button] of alignButtons(base, input.buttons).entries()) {
    const rest = base.filter((_, index) => index !== button.index);
    if (onlyTheButtonChanged(rest, validView(button.execution))) {
      return failure(
        4,
        "check-failed",
        `pressing ${buttonName(i, button.block)} from the setup state changed nothing but that button; the view after it was: ${showView(validView(button.execution))}. Every button's action must change at least one other block`,
      );
    }
  }
  return undefined;
}

/** True when `after` equals `rest`, or equals it once one button Block is deleted from `after`. */
function onlyTheButtonChanged(rest: readonly Block[], after: readonly Block[]): boolean {
  if (sameBlocks(rest, after)) return true;
  if (after.length !== rest.length + 1) return false;
  return after.some(
    (block, j) => block.kind === "button" && sameBlocks(rest, after.filter((_, index) => index !== j)),
  );
}

// ---------------------------------------------------------------------------
// Check 6: replays (R21.8)

/**
 * Check 6: the replayed Result equals the live Result, Block list by Block
 * list, with no replay fault. Assumes checks 1–5 passed.
 */
export function checkReplays(input: VerdictInput, replay: ReplayRecord): VerdictFailure | undefined {
  return compareReplay(liveResult(input), input.samples.first, replay);
}

/**
 * Compares a replay with an expected Result (R21.8, R30.4): every replayed
 * Execution fault-free and within 10 s, the same number of Block lists, and
 * each list accepted by the Block_Checker against `samples` (the Bundle's
 * Trimmed_Samples) and equal to the expected one (images by `src`, R21.10).
 * Check 6 compares with the live Result; the Gallery with the Bundle's
 * expected Result (`packages/page/src/run/replay.ts`). The failure is
 * reported as check 6, "replays".
 */
export function compareReplay(expected: Result, samples: Readonly<Record<SampleSlot, unknown>>, replay: ReplayRecord): VerdictFailure | undefined {
  if (replay.kind === "could-not-run") {
    return failure(6, "check-failed", `the creature could not be replayed from its bundle: ${replay.errorText}`);
  }
  const context = createBlockCheckContext([samples.A, samples.B]);
  const live = expected;
  const replayed: { label: string; record: ExecutionRecord }[] = [{ label: `the replay of ${BASE_LABEL}`, record: replay.base }];
  for (const [i, button] of replay.buttons.entries()) {
    replayed.push({ label: `the replay of the press of button ${String(i + 1)} (action ${quote(button.action)})`, record: button.execution });
  }
  for (const { label, record } of replayed) {
    const fault = faultFailure(6, label, record);
    if (fault !== undefined) return fault;
  }
  if (replayed.length !== live.length) {
    return failure(
      6,
      "check-failed",
      `the replay showed ${String(replayed.length)} block list(s) but the live run showed ${String(live.length)}`,
    );
  }
  for (const [i, { label, record }] of replayed.entries()) {
    const value = viewOf(label, record);
    const liveView = live[i];
    if (liveView === undefined) throw new VerdictInputError("live Result is shorter than its own length");
    if (!checkBlocks(value, context).ok || !sameBlocks(liveView, value as readonly Block[])) {
      return failure(
        6,
        "check-failed",
        `${label} differed from the live run. Live: ${showView(liveView)}. Replay: ${showValue(value)}. Output must depend only on the samples and the state, never on Math.random or Date`,
      );
    }
  }
  return undefined;
}

/** The live Result (R21, OD-11): the base view, then each button's view in Block order. Assumes check 2 passed. */
export function liveResult(input: VerdictInput): readonly (readonly Block[])[] {
  return [validView(input.base), ...input.buttons.map((button) => validView(button.execution))];
}

// ---------------------------------------------------------------------------
// Block comparison (R21.10)

/**
 * True when two valid Block lists show the same thing: same length, and the
 * same Block at each position with every field equal. Key order inside a
 * Block is ignored; image Blocks compare by their `src` URL and `alt`.
 */
export function sameBlocks(a: readonly Block[], b: readonly Block[]): boolean {
  return a.length === b.length && a.every((block, i) => {
    const other = b[i];
    return other !== undefined && blockKey(block) === blockKey(other);
  });
}

/** A canonical text for a valid Block: its fields sorted by name. Valid Blocks hold only strings, numbers and string arrays. */
function blockKey(block: Block): string {
  const fields = block as unknown as Readonly<Record<string, unknown>>;
  return JSON.stringify(Object.keys(fields).sort().map((key) => [key, fields[key]]));
}

// ---------------------------------------------------------------------------
// Helpers

const BASE_LABEL = "the first call (setup with samples A and B, then view)";
const A_SWAPPED_LABEL = "the call with A's second sample (setup, then view)";
const B_SWAPPED_LABEL = "the call with B's second sample (setup, then view)";

function buttonName(i: number, block: ButtonBlock): string {
  return `button ${String(i + 1)} (${quote(block.label)}, action ${quote(block.action)})`;
}

function buttonLabel(i: number, block: ButtonBlock): string {
  return `the press of ${buttonName(i, block)} (on, then view)`;
}

function labelledExecutions(input: VerdictInput): { label: string; record: ExecutionRecord }[] {
  const out = [{ label: BASE_LABEL, record: input.base }];
  if (input.aSwapped !== null) out.push({ label: A_SWAPPED_LABEL, record: input.aSwapped });
  if (input.bSwapped !== null) out.push({ label: B_SWAPPED_LABEL, record: input.bSwapped });
  for (const [i, button] of input.buttons.entries()) {
    out.push({ label: `the press of button ${String(i + 1)} (action ${quote(button.action)})`, record: button.execution });
  }
  return out;
}

interface AlignedButton {
  readonly index: number;
  readonly block: ButtonBlock;
  readonly execution: ExecutionRecord;
}

/** Pairs each button Block of the base view with its Execution; throws when the host's list does not match. */
function alignButtons(base: readonly Block[], buttons: readonly ButtonExecution[]): AlignedButton[] {
  const blocks = base.flatMap((block, index) => (block.kind === "button" ? [{ index, block }] : []));
  if (blocks.length !== buttons.length) {
    throw new VerdictInputError(
      `the host supplied ${String(buttons.length)} button execution(s) for a base view with ${String(blocks.length)} button(s)`,
    );
  }
  return blocks.map(({ index, block }, i) => {
    const button = buttons[i];
    if (button?.action !== block.action) {
      throw new VerdictInputError(`button execution ${String(i + 1)} does not match the action of button ${String(i + 1)}`);
    }
    return { index, block, execution: button.execution };
  });
}

function sampleContexts(samples: VerdictSamples): Record<"first" | "aSwapped" | "bSwapped", BlockCheckContext> {
  return {
    first: createBlockCheckContext([samples.first.A, samples.first.B]),
    aSwapped: createBlockCheckContext([samples.second.A, samples.first.B]),
    bSwapped: createBlockCheckContext([samples.first.A, samples.second.B]),
  };
}

function required(record: ExecutionRecord | null, label: string): ExecutionRecord {
  if (record === null) throw new VerdictInputError(`${label} was not run but the verdict needs it`);
  return record;
}

function viewOf(label: string, record: ExecutionRecord): unknown {
  if (record.view === null) throw new VerdictInputError(`${label} has no view`);
  return record.view.value;
}

/** The view of an Execution already accepted by check 2. */
function validView(record: ExecutionRecord): readonly Block[] {
  return viewOf("an execution", record) as readonly Block[];
}

const MAX_VIEW_CHARS = 600;

function showView(blocks: readonly Block[]): string {
  return cut(JSON.stringify(blocks), MAX_VIEW_CHARS);
}

/** Shows any value for a message; total for values that JSON cannot serialise. */
function showValue(value: unknown): string {
  try {
    const text = JSON.stringify(value) as string | undefined;
    return text === undefined ? typeof value : cut(text, MAX_VIEW_CHARS);
  } catch {
    return "a value that cannot be shown as JSON";
  }
}

function quote(text: string): string {
  return JSON.stringify(cut(text, 60));
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function failure(number: AliveCheckNumber, errorType: ErrorType, text: string): VerdictFailure {
  return {
    alive: false,
    check: { number, name: ALIVE_CHECK_NAMES[number] },
    errorType,
    errorText: cut(text, HARNESS_LIMITS.maxErrorMessageChars - 1),
  };
}
