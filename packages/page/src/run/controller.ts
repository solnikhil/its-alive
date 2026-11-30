// The Run_Controller (task 21.1; R22.1, R22.4-R22.8, R23.1-R23.3, R40.3;
// design.md "Run_Controller state machine").
//
// A pure reducer: `reduce(state, event)` returns the next state and the
// effects the host must carry out, as data. The host (the run screen, task
// 21.3 onward) owns every side effect: it sends the requests, streams the
// generation, runs the Parse_Check and the Executions, decides the verdict,
// and reports each outcome back as an event. Nothing here touches the
// network, the clock or the frame, so every transition is testable and
// Property 12 can drive arbitrary event sequences.
//
// Stages and transitions (the design's state diagram):
//
//   start            -> fetch      effects createRun, armDeadline
//   fetch            -> generate   runCreated with both inputs: generate(0)
//   fetch            -> buried     runCreated with an input missing (R22.6, no
//                                  model call), or the Server refused the Run
//   generate         -> parse      generated: the stream completed; effect parse
//   generate         -> buried     generationFailed / generationRefused (R22.7,
//                                  no repair), quota refused at Attempt 0
//   parse            -> run        parsed; effect execute
//   parse            -> repair     parseFailed on Attempt 0 or 1 (R22.1)
//   parse            -> buried     parseFailed on Attempt 2 (R22.5)
//   run              -> check      executed; effect check
//   check            -> alive      checked: checks 1-6 passed (R21.2)
//   run|check        -> repair     checkFailed on Attempt 0 or 1 (R22.1)
//   run|check        -> buried     checkFailed on Attempt 2 (R22.5)
//   repair           -> generate   generationStarted: the quota let the repair
//                                  through and its stream began
//   repair           -> buried     generationRefused: quota (R22.8, "out of
//                                  quota") or a model call that failed before
//                                  its stream started
//   any active stage -> buried     the 300 s deadline (R23.2, "ran out of
//                                  time") or a lost connection (R40.3)
//
// Entering repair moves to the next Attempt and asks for its generation in
// the same step: the repair Stage is the wait for the Quota_Guard's answer.
// A repair runs the same parse and checks as Attempt 0 (R22.4), because it
// re-enters the same Stages.
//
// Termination (R23.1-R23.4, Property 12). The Run's deadline is fixed when
// it starts, 300 s later. Every event carries the host's clock, and an
// event at or after the deadline buries the Run at its current Stage before
// anything else is considered; the `armDeadline` effect asks the host to
// deliver a `tick` at the deadline, so the burial happens even when no
// other event arrives. A burial for the deadline is dated at the deadline.
// Once ALIVE or Buried, the state never changes again except to record the
// publish outcome, and no effect is emitted except the one `publish` (and
// the `halt` that stops in-flight work) at the terminal transition (R23.3).
//
// Robustness. Events that do not fit the current Stage or name another
// Attempt are stale (an answer to work that was superseded) and are ignored
// with no effects. An event that fits but carries a cause its Stage cannot
// have (outside STAGE_ERROR_TYPES) is a host bug and throws
// `ControllerInputError`, as the Verdict_Engine does for host errors.

import {
  ALIVE_CHECK_NAMES,
  HARNESS_LIMITS,
  errorTypeNamesCheck,
  isErrorTypeOfStage,
  type AliveCheckNumber,
  type Attempt,
  type CatalogEntryId,
  type ErrorType,
  type GenerateRequestBody,
  type PublishRequest,
  type RepairFailure,
  type Result,
  type SampleSlot,
  type Stage,
} from "@its-alive/shared";

/** A Run that has not reached ALIVE or Buried this long after it started is buried (R23.2). */
export const RUN_DEADLINE_MS = 300_000;

/** The last Attempt: a failure on it buries the Run instead of repairing (R22.5). */
export const LAST_ATTEMPT: Attempt = 2;

/** The visitor's two picks, A then B. */
export interface RunPair {
  readonly a: CatalogEntryId;
  readonly b: CatalogEntryId;
}

/** A side of the Pair the Fetcher returned no Input_Record for, with the real error (R10.7, R22.6). */
export interface MissingInput {
  readonly slot: SampleSlot;
  readonly entryId: CatalogEntryId;
  readonly errorText: string;
}

// ---------------------------------------------------------------------------
// Events: what the host observed

/** The failure kinds a Parse_Check or Stream_Splitter reports (R14.4, R18.4, R19.5). */
export type ParseErrorType = Extract<ErrorType, "format" | "syntax" | "contract">;

export type ControllerEvent =
  /** The visitor started a Run with this Pair. */
  | { readonly type: "start"; readonly at: number; readonly pair: RunPair }
  /** `/api/run` answered with a Run_Id; `missing` lists the sides with no Input_Record. */
  | { readonly type: "runCreated"; readonly at: number; readonly runId: string; readonly missing: readonly MissingInput[] }
  /** `/api/run` refused (e.g. today's writes are used up, R27.5): no Run exists. */
  | { readonly type: "runRefused"; readonly at: number; readonly errorType: Extract<ErrorType, "fetch-failed" | "out-of-quota">; readonly errorText: string }
  /** `/api/generate` answered 200 for this Attempt: its stream has begun. */
  | { readonly type: "generationStarted"; readonly at: number; readonly attempt: Attempt }
  /**
   * `/api/generate` refused this Attempt before any stream: the quota
   * (`out-of-quota`, R28.4, R22.8) or a model call that failed first.
   */
  | { readonly type: "generationRefused"; readonly at: number; readonly attempt: Attempt; readonly errorType: ErrorType; readonly errorText: string }
  /** The Attempt's stream ended with [DONE] and no failure. */
  | { readonly type: "generated"; readonly at: number; readonly attempt: Attempt }
  /** The Attempt's stream ended with a timeout or an OpenRouter error (R13.5, R13.6, R13.9). */
  | { readonly type: "generationFailed"; readonly at: number; readonly attempt: Attempt; readonly errorType: ErrorType; readonly errorText: string }
  /** The Generation_Text split into three sections and the Creature_Code passed the Parse_Check. */
  | { readonly type: "parsed"; readonly at: number; readonly attempt: Attempt }
  /** A format, syntax or contract failure (R14.4, R18.4, R19.5). */
  | { readonly type: "parseFailed"; readonly at: number; readonly attempt: Attempt; readonly errorType: ParseErrorType; readonly errorText: string }
  /** Every Execution the verdict needs has finished. */
  | { readonly type: "executed"; readonly at: number; readonly attempt: Attempt }
  /** Checks 1-6 passed; the Result is what the Bundle replays against (R21.2, R25.7). */
  | { readonly type: "checked"; readonly at: number; readonly attempt: Attempt; readonly expectedResult: Result }
  /** The first failing ALIVE check (R21.9). */
  | {
      readonly type: "checkFailed";
      readonly at: number;
      readonly attempt: Attempt;
      readonly check: AliveCheckNumber;
      readonly errorType: ErrorType;
      readonly errorText: string;
    }
  /** The host's clock, delivered at least at the time an `armDeadline` effect named. */
  | { readonly type: "tick"; readonly at: number }
  /** The Page lost the Server (R40.3). */
  | { readonly type: "connectionLost"; readonly at: number }
  /** How the one publish request ended. */
  | { readonly type: "publishSettled"; readonly at: number; readonly outcome: PublishOutcome };

// ---------------------------------------------------------------------------
// Effects: what the host must do

export type ControllerEffect =
  /** POST /api/run with the Pair. */
  | { readonly type: "createRun"; readonly pair: RunPair }
  /** Deliver a `tick` event no later than `at` (the Run's deadline). */
  | { readonly type: "armDeadline"; readonly at: number }
  /** POST /api/generate with this body and stream the answer. */
  | { readonly type: "generate"; readonly request: GenerateRequestBody }
  /** Split the Attempt's Generation_Text and run the Parse_Check on its Creature_Code. */
  | { readonly type: "parse"; readonly runId: string; readonly attempt: Attempt }
  /** Run the Attempt's Executions in the Locked_Frame. */
  | { readonly type: "execute"; readonly runId: string; readonly attempt: Attempt }
  /** Decide checks 1-6 for the Attempt (the replay included). */
  | { readonly type: "check"; readonly runId: string; readonly attempt: Attempt }
  /** Stop everything in flight for this Run: requests, streams, Executions (R23.3). */
  | { readonly type: "halt" }
  /** POST /api/publish with this body (R26.1, R26.2). */
  | { readonly type: "publish"; readonly request: PublishRequest };

// ---------------------------------------------------------------------------
// State

/** `none`: the Run never got a Run_Id, so there is nothing to publish. */
export type PublishStatus = "none" | "sending" | PublishOutcome;
export type PublishOutcome = "published" | "refused" | "failed";

interface RunClock {
  readonly pair: RunPair;
  /** Host time of the `start` event. */
  readonly startedAt: number;
  /** `startedAt + RUN_DEADLINE_MS`. */
  readonly deadlineAt: number;
}

export interface IdleState {
  readonly status: "idle";
}

export interface ActiveState extends RunClock {
  readonly status: "active";
  readonly stage: Stage;
  readonly attempt: Attempt;
  /** Null until `/api/run` answers. */
  readonly runId: string | null;
}

export interface AliveState extends RunClock {
  readonly status: "alive";
  readonly runId: string;
  readonly attempt: Attempt;
  readonly endedAt: number;
  /** Used only to compare replays, never shown (R25.7). */
  readonly expectedResult: Result;
  readonly publish: PublishStatus;
}

export interface BuriedState extends RunClock {
  readonly status: "buried";
  readonly runId: string | null;
  readonly attempt: Attempt;
  readonly endedAt: number;
  /** The Stage the Run died at. */
  readonly stage: Stage;
  /** The failed ALIVE check, when the burial names one. */
  readonly check: { readonly number: AliveCheckNumber; readonly name: string } | null;
  readonly errorType: ErrorType;
  /** The full error text the visitor's Tombstone shows (R22.9); never published (R26.3). */
  readonly errorText: string;
  readonly publish: PublishStatus;
}

export type ControllerState = IdleState | ActiveState | AliveState | BuriedState;
export type TerminalState = AliveState | BuriedState;

export interface Transition {
  readonly state: ControllerState;
  readonly effects: readonly ControllerEffect[];
}

/** An event the host built inconsistently (a cause its Stage cannot have). Not the Creature's fault. */
export class ControllerInputError extends Error {
  override readonly name = "ControllerInputError";
}

export const INITIAL_STATE: IdleState = Object.freeze({ status: "idle" });

export function isTerminal(state: ControllerState): state is TerminalState {
  return state.status === "alive" || state.status === "buried";
}

/** The error text the Page shows for the run-wide causes. */
export const RUN_WIDE_ERROR_TEXT = {
  "ran-out-of-time": `The run did not reach ALIVE or Buried within ${String(RUN_DEADLINE_MS / 1000)} seconds.`,
  "lost-connection": "The Page lost its connection to the lab's Server.",
} as const;

// ---------------------------------------------------------------------------
// The reducer

const NOTHING: readonly ControllerEffect[] = Object.freeze([]);

function stay(state: ControllerState): Transition {
  return { state, effects: NOTHING };
}

export function reduce(state: ControllerState, event: ControllerEvent): Transition {
  if (state.status === "idle") return event.type === "start" ? start(event.pair, event.at) : stay(state);
  if (isTerminal(state)) return settlePublish(state, event);
  // R23.2: the deadline is checked before the event's own meaning.
  if (event.at >= state.deadlineAt) {
    return bury(state, { stage: state.stage, errorType: "ran-out-of-time", errorText: RUN_WIDE_ERROR_TEXT["ran-out-of-time"], at: state.deadlineAt });
  }
  return advance(state, event);
}

/** Folds `events` over `state`, collecting every effect in order. */
export function reduceAll(state: ControllerState, events: readonly ControllerEvent[]): Transition {
  let current = state;
  const effects: ControllerEffect[] = [];
  for (const event of events) {
    const next = reduce(current, event);
    current = next.state;
    effects.push(...next.effects);
  }
  return { state: current, effects };
}

function start(pair: RunPair, at: number): Transition {
  const deadlineAt = at + RUN_DEADLINE_MS;
  const state: ActiveState = { status: "active", stage: "fetch", attempt: 0, runId: null, pair, startedAt: at, deadlineAt };
  return { state, effects: [{ type: "createRun", pair }, { type: "armDeadline", at: deadlineAt }] };
}

function settlePublish(state: TerminalState, event: ControllerEvent): Transition {
  if (event.type !== "publishSettled" || state.publish !== "sending") return stay(state);
  return stay({ ...state, publish: event.outcome });
}

function advance(state: ActiveState, event: ControllerEvent): Transition {
  if (event.type === "connectionLost") {
    return bury(state, { stage: state.stage, errorType: "lost-connection", errorText: RUN_WIDE_ERROR_TEXT["lost-connection"], at: event.at });
  }
  switch (state.stage) {
    case "fetch":
      return fromFetch(state, event);
    case "generate":
      return fromGenerate(state, event);
    case "parse":
      return fromParse(state, event);
    case "run":
    case "check":
      return fromRunOrCheck(state, event);
    case "repair":
      return fromRepair(state, event);
  }
}

function fromFetch(state: ActiveState, event: ControllerEvent): Transition {
  if (event.type === "runRefused") return bury(state, { stage: "fetch", errorType: event.errorType, errorText: event.errorText, at: event.at });
  if (event.type !== "runCreated") return stay(state);
  const created: ActiveState = { ...state, runId: event.runId };
  if (event.missing.length > 0) {
    // R22.6: no Input_Record for A or B means no model call.
    const errorText = event.missing.map((side) => `${side.slot} (${side.entryId}): ${side.errorText}`).join("\n");
    return bury(created, { stage: "fetch", errorType: "fetch-failed", errorText, at: event.at });
  }
  return { state: { ...created, stage: "generate" }, effects: [{ type: "generate", request: { runId: event.runId, attempt: 0 } }] };
}

function fromGenerate(state: ActiveState, event: ControllerEvent): Transition {
  if (!sameAttempt(state, event)) return stay(state);
  switch (event.type) {
    case "generated":
      return { state: { ...state, stage: "parse" }, effects: [{ type: "parse", runId: runIdOf(state), attempt: state.attempt }] };
    case "generationFailed":
    case "generationRefused":
      // R22.7: a timeout or an OpenRouter error buries with no repair; so does
      // a quota refusal of the first generation (R28.4).
      return bury(state, { stage: "generate", errorType: event.errorType, errorText: event.errorText, at: event.at });
    default:
      return stay(state);
  }
}

function fromParse(state: ActiveState, event: ControllerEvent): Transition {
  if (!sameAttempt(state, event)) return stay(state);
  if (event.type === "parsed") {
    return { state: { ...state, stage: "run" }, effects: [{ type: "execute", runId: runIdOf(state), attempt: state.attempt }] };
  }
  if (event.type !== "parseFailed") return stay(state);
  const repair: RepairFailure = { kind: event.errorType === "format" ? "format" : "parse", errorText: repairText(event.errorText) };
  return repairOrBury(state, repair, { stage: "parse", errorType: event.errorType, errorText: event.errorText, at: event.at });
}

function fromRunOrCheck(state: ActiveState, event: ControllerEvent): Transition {
  if (!sameAttempt(state, event)) return stay(state);
  if (event.type === "executed" && state.stage === "run") {
    return { state: { ...state, stage: "check" }, effects: [{ type: "check", runId: runIdOf(state), attempt: state.attempt }] };
  }
  if (event.type === "checked" && state.stage === "check") return live(state, event.expectedResult, event.at);
  if (event.type !== "checkFailed") return stay(state);
  // A fault reported while the Executions run is a check 5 failure (design.md Error Handling).
  const repair: RepairFailure = { kind: "check", check: event.check, errorText: repairText(event.errorText) };
  return repairOrBury(state, repair, { stage: "check", check: event.check, errorType: event.errorType, errorText: event.errorText, at: event.at });
}

function fromRepair(state: ActiveState, event: ControllerEvent): Transition {
  if (!sameAttempt(state, event)) return stay(state);
  switch (event.type) {
    case "generationStarted":
      return stay({ ...state, stage: "generate" });
    case "generationRefused":
      // R22.8: a quota refusal buries at repair, "out of quota".
      return bury(state, { stage: "repair", errorType: event.errorType, errorText: event.errorText, at: event.at });
    // A stream outcome means the stream began even if its start was not
    // reported; it is handled exactly as in the generate Stage.
    case "generated":
    case "generationFailed":
      return fromGenerate({ ...state, stage: "generate" }, event);
    default:
      return stay(state);
  }
}

// ---------------------------------------------------------------------------
// Terminal transitions

interface Burial {
  readonly stage: Stage;
  readonly check?: AliveCheckNumber;
  readonly errorType: ErrorType;
  readonly errorText: string;
  readonly at: number;
}

/** R22.1, R22.5: a failure on Attempt 0 or 1 asks for the next Attempt; on Attempt 2 it buries. */
function repairOrBury(state: ActiveState, repair: RepairFailure, burial: Burial): Transition {
  assertCause(burial);
  if (state.attempt === LAST_ATTEMPT) return bury(state, burial);
  const attempt: 1 | 2 = state.attempt === 0 ? 1 : 2;
  const runId = runIdOf(state);
  return { state: { ...state, stage: "repair", attempt }, effects: [{ type: "generate", request: { runId, attempt, repair } }] };
}

function bury(state: ActiveState, burial: Burial): Transition {
  assertCause(burial);
  const named = errorTypeNamesCheck(burial.stage, burial.errorType);
  const check = named && burial.check !== undefined ? { number: burial.check, name: ALIVE_CHECK_NAMES[burial.check] } : null;
  const buried: BuriedState = {
    status: "buried",
    pair: state.pair,
    startedAt: state.startedAt,
    deadlineAt: state.deadlineAt,
    runId: state.runId,
    attempt: state.attempt,
    endedAt: burial.at,
    stage: burial.stage,
    check,
    errorType: burial.errorType,
    errorText: burial.errorText,
    publish: state.runId === null ? "none" : "sending",
  };
  if (state.runId === null) return { state: buried, effects: [{ type: "halt" }] };
  const request: PublishRequest = {
    runId: state.runId,
    attempt: state.attempt,
    state: "buried",
    stage: burial.stage,
    errorType: burial.errorType,
    ...(check === null ? {} : { check: check.number }),
  };
  return { state: buried, effects: [{ type: "halt" }, { type: "publish", request }] };
}

function live(state: ActiveState, expectedResult: Result, at: number): Transition {
  const runId = runIdOf(state);
  const alive: AliveState = {
    status: "alive",
    pair: state.pair,
    startedAt: state.startedAt,
    deadlineAt: state.deadlineAt,
    runId,
    attempt: state.attempt,
    endedAt: at,
    expectedResult,
    publish: "sending",
  };
  const request: PublishRequest = { runId, attempt: state.attempt, state: "alive", expectedResult };
  return { state: alive, effects: [{ type: "halt" }, { type: "publish", request }] };
}

// ---------------------------------------------------------------------------
// Helpers

function sameAttempt(state: ActiveState, event: ControllerEvent): boolean {
  return !("attempt" in event) || event.attempt === state.attempt;
}

/** Every Stage after fetch has a Run_Id: it is set by the event that leaves fetch. */
function runIdOf(state: ActiveState): string {
  if (state.runId === null) throw new ControllerInputError(`stage ${state.stage} reached without a Run_Id`);
  return state.runId;
}

function assertCause(burial: Burial): void {
  if (!isErrorTypeOfStage(burial.stage, burial.errorType)) {
    throw new ControllerInputError(`error type ${burial.errorType} cannot end a Run at stage ${burial.stage}`);
  }
  if (errorTypeNamesCheck(burial.stage, burial.errorType) && burial.check === undefined) {
    throw new ControllerInputError(`error type ${burial.errorType} at stage ${burial.stage} must name the failed check`);
  }
}

/** The error text a repair request carries: the 2,000 characters the repair prompt uses (R22.2). */
function repairText(text: string): string {
  return text.length > HARNESS_LIMITS.maxErrorMessageChars ? text.slice(0, HARNESS_LIMITS.maxErrorMessageChars) : text;
}
