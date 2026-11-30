// Feature: its-alive, Property 12: Every Run reaches exactly one terminal state within its limit
// **Validates: Requirements 23.1, 23.4, 23.3**
//
// For all sequences of stage outcomes (success, failure, timeout) the
// Run_Controller can receive, the Controller reaches exactly one terminal
// state (ALIVE or Buried) within 300 seconds and makes no transition after
// reaching it.
//
// How the sequences are made. A Run is started, then driven by a list of
// moves drawn by fast-check:
//
// - an outcome (success, failure or timeout) of whatever the current Stage is
//   waiting for, turned into the event a real host would send for it: e.g. a
//   failure in check is a `checkFailed` naming a check and a cause the check
//   Stage can have, a timeout in generate is a `generationFailed` with
//   "generation-timeout", a timeout in run is a check 5 "execution-timeout".
//   At fetch, generate and repair, where a failure ends the Run before any
//   creature exists, three draws in four are read as success so that many
//   Runs reach the later Stages and Attempt 2;
// - a clock advance of up to two minutes, so many Runs hit the deadline at
//   every Stage;
// - a noise event: any well-formed event of any type, for any Attempt, at the
//   current time. These model late answers to superseded work, duplicate
//   reports and lost connections;
//
// and finally the `tick` the host owes the `armDeadline` effect, at the
// deadline. Every event is fed to the real reducer.
//
// What is asserted, for every sequence:
//
// 1. Exactly one step moves the Run from active to ALIVE or Buried, and
//    after the deadline tick the Run is terminal (R23.1, R23.4).
// 2. The terminal state is dated no later than 300 s after the start, and a
//    Run that was still active when an event at or past the deadline arrived
//    is Buried with "ran out of time" (R23.2).
// 3. After the terminal step no event changes anything but the publish
//    status and no event produces any effect; the terminal step itself emits
//    `halt` and, when a Run_Id exists, exactly one `publish` (R23.3).
// 4. At most three generations (Attempts 0, 1, 2) are ever asked for, each
//    for the next Attempt, and none after the terminal step.
//
// The generators are checked not to pass vacuously: across the run, Runs end
// ALIVE, Buried at every Stage, Buried by the deadline and by a lost
// connection, and reach Attempt 2.

import {
  ALIVE_CHECK_NUMBERS,
  ATTEMPTS,
  RUN_WIDE_ERROR_TYPES,
  STAGE_ERROR_TYPES,
  STAGES,
  type AliveCheckNumber,
  type Attempt,
  type Block,
  type ErrorType,
  type Result,
  type Stage,
} from "@its-alive/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  INITIAL_STATE,
  RUN_DEADLINE_MS,
  isTerminal,
  reduce,
  type ActiveState,
  type ControllerEffect,
  type ControllerEvent,
  type ControllerState,
  type ParseErrorType,
} from "./controller.ts";

const T0 = 1_780_000_000_000;
const RUN_ID = "fedcba9876543210fedcba9876543210";
const PAIR = { a: "open-meteo", b: "dog-ceo" } as const;
const BLOCKS: readonly Block[] = [
  { kind: "title", text: "Weather Hound" },
  { kind: "text", text: "Sunny" },
  { kind: "button", label: "Sniff", action: "sniff" },
];
const RESULT: Result = [BLOCKS, BLOCKS];

type Outcome = "success" | "failure" | "timeout";

type Move =
  | { readonly kind: "outcome"; readonly outcome: Outcome; readonly pick: number; readonly afterMs: number }
  | { readonly kind: "advance"; readonly ms: number }
  | { readonly kind: "noise"; readonly event: (at: number) => ControllerEvent };

const without = (list: readonly ErrorType[], drop: readonly ErrorType[]): readonly ErrorType[] => list.filter((type) => !drop.includes(type));
const CHECK_CAUSES = without(STAGE_ERROR_TYPES.check, RUN_WIDE_ERROR_TYPES);
const GENERATE_CAUSES = without(STAGE_ERROR_TYPES.generate, ["out-of-quota"]);
const REFUSAL_CAUSES = STAGE_ERROR_TYPES.repair;
const PARSE_CAUSES: readonly ParseErrorType[] = ["format", "syntax", "contract"];

function pickFrom<T>(list: readonly T[], pick: number): T {
  const item = list[pick % list.length];
  if (item === undefined) throw new Error("empty list");
  return item;
}

/** The event a host sends for `outcome` of what the current Stage waits for. */
function outcomeEvent(state: ActiveState, drawn: Outcome, pick: number, at: number): ControllerEvent {
  const attempt = state.attempt;
  const check = pickFrom<AliveCheckNumber>(ALIVE_CHECK_NUMBERS, pick);
  // A failure before the creature exists ends the Run at once, so it is made
  // rarer there; otherwise few Runs would reach the later Stages and Attempts.
  const early = state.stage === "fetch" || state.stage === "generate" || state.stage === "repair";
  const outcome: Outcome = early && pick % 4 !== 0 ? "success" : drawn;
  switch (state.stage) {
    case "fetch":
      if (outcome === "success") return { type: "runCreated", at, runId: RUN_ID, missing: [] };
      if (pick % 3 === 0) return { type: "runRefused", at, errorType: "out-of-quota", errorText: "writes used up" };
      return {
        type: "runCreated",
        at,
        runId: RUN_ID,
        missing: [{ slot: Math.floor(pick / 4) % 2 === 0 ? "A" : "B", entryId: "quotable", errorText: outcome === "timeout" ? "timed out after 4 s" : "HTTP 521 Web Server Is Down" }],
      };
    case "generate":
      if (outcome === "success") return pick % 4 === 0 ? { type: "generationStarted", at, attempt } : { type: "generated", at, attempt };
      if (outcome === "timeout") return { type: "generationFailed", at, attempt, errorType: "generation-timeout", errorText: "no token for 10 s" };
      return pick % 3 === 0
        ? { type: "generationRefused", at, attempt, errorType: "out-of-quota", errorText: "quota" }
        : { type: "generationFailed", at, attempt, errorType: pickFrom(GENERATE_CAUSES, pick), errorText: "provider failed" };
    case "parse":
      if (outcome === "success") return { type: "parsed", at, attempt };
      return { type: "parseFailed", at, attempt, errorType: pickFrom(PARSE_CAUSES, pick), errorText: "Unexpected token (1:1)" };
    case "run":
      if (outcome === "success") return { type: "executed", at, attempt };
      if (outcome === "timeout") return { type: "checkFailed", at, attempt, check: 5, errorType: "execution-timeout", errorText: "took 10000 ms" };
      return { type: "checkFailed", at, attempt, check: 5, errorType: "thrown", errorText: "TypeError: x is undefined" };
    case "check":
      if (outcome === "success") return { type: "checked", at, attempt, expectedResult: RESULT };
      if (outcome === "timeout") return { type: "checkFailed", at, attempt, check: 6, errorType: "execution-timeout", errorText: "the replay took 10000 ms" };
      return { type: "checkFailed", at, attempt, check, errorType: pickFrom(CHECK_CAUSES, pick), errorText: `check ${String(check)} failed` };
    case "repair":
      if (outcome === "success") return { type: "generationStarted", at, attempt };
      return { type: "generationRefused", at, attempt, errorType: outcome === "timeout" ? "generation-timeout" : pickFrom(REFUSAL_CAUSES, pick), errorText: "refused" };
  }
}

const attemptArb: fc.Arbitrary<Attempt> = fc.constantFrom(...ATTEMPTS);
const textArb = fc.string({ maxLength: 12 });

/** Any well-formed event, for any Attempt: stale answers, duplicates, lost connections. */
const noiseArb: fc.Arbitrary<(at: number) => ControllerEvent> = fc.oneof(
  fc.record({ attempt: attemptArb }).map(({ attempt }) => (at: number): ControllerEvent => ({ type: "generated", at, attempt })),
  fc.record({ attempt: attemptArb }).map(({ attempt }) => (at: number): ControllerEvent => ({ type: "generationStarted", at, attempt })),
  fc.record({ attempt: attemptArb, errorType: fc.constantFrom(...GENERATE_CAUSES), errorText: textArb }).map(
    (e) => (at: number): ControllerEvent => ({ type: "generationFailed", at, ...e }),
  ),
  fc.record({ attempt: attemptArb, errorType: fc.constantFrom(...REFUSAL_CAUSES), errorText: textArb }).map(
    (e) => (at: number): ControllerEvent => ({ type: "generationRefused", at, ...e }),
  ),
  fc.record({ attempt: attemptArb }).map(({ attempt }) => (at: number): ControllerEvent => ({ type: "parsed", at, attempt })),
  fc.record({ attempt: attemptArb, errorType: fc.constantFrom(...PARSE_CAUSES), errorText: textArb }).map(
    (e) => (at: number): ControllerEvent => ({ type: "parseFailed", at, ...e }),
  ),
  fc.record({ attempt: attemptArb }).map(({ attempt }) => (at: number): ControllerEvent => ({ type: "executed", at, attempt })),
  fc.record({ attempt: attemptArb }).map(({ attempt }) => (at: number): ControllerEvent => ({ type: "checked", at, attempt, expectedResult: RESULT })),
  fc.record({ attempt: attemptArb, check: fc.constantFrom(...ALIVE_CHECK_NUMBERS), errorType: fc.constantFrom(...CHECK_CAUSES), errorText: textArb }).map(
    (e) => (at: number): ControllerEvent => ({ type: "checkFailed", at, ...e }),
  ),
  fc.constant((at: number): ControllerEvent => ({ type: "runCreated", at, runId: RUN_ID, missing: [] })),
  fc.constant((at: number): ControllerEvent => ({ type: "tick", at })),
  fc.constant((at: number): ControllerEvent => ({ type: "connectionLost", at })),
  fc.constant((at: number): ControllerEvent => ({ type: "start", at, pair: PAIR })),
  fc.constantFrom("published", "refused", "failed").map((outcome) => (at: number): ControllerEvent => ({ type: "publishSettled", at, outcome })),
);

const moveArb: fc.Arbitrary<Move> = fc.oneof(
  { weight: 10, arbitrary: fc.record({ kind: fc.constant("outcome" as const), outcome: fc.constantFrom<Outcome>("success", "success", "failure", "timeout"), pick: fc.nat(1000), afterMs: fc.nat(8_000) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("advance" as const), ms: fc.nat(120_000) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("noise" as const), event: noiseArb }) },
);

interface Step {
  readonly before: ControllerState;
  readonly event: ControllerEvent;
  readonly after: ControllerState;
  readonly effects: readonly ControllerEffect[];
}

function drive(moves: readonly Move[]): Step[] {
  const steps: Step[] = [];
  // Held in an object so the type checker does not narrow it across the closure.
  const run: { state: ControllerState } = { state: INITIAL_STATE };
  let now = T0;
  const feed = (event: ControllerEvent): void => {
    const { state: after, effects } = reduce(run.state, event);
    steps.push({ before: run.state, event, after, effects });
    run.state = after;
  };
  feed({ type: "start", at: now, pair: PAIR });
  for (const move of moves) {
    if (move.kind === "advance") {
      now += move.ms;
      continue;
    }
    if (move.kind === "noise") {
      feed(move.event(now));
      continue;
    }
    now += move.afterMs;
    // Outcomes only exist while something is being waited for; once terminal, they arrive as stale noise.
    feed(run.state.status === "active" ? outcomeEvent(run.state, move.outcome, move.pick, now) : { type: "tick", at: now });
  }
  // The tick the host owes the armDeadline effect.
  feed({ type: "tick", at: Math.max(now, T0 + RUN_DEADLINE_MS) });
  return steps;
}

/** What a terminal Run reached, for the coverage check. */
function label(state: ControllerState): string {
  if (state.status === "alive") return "alive";
  if (state.status !== "buried") return state.status;
  if (state.errorType === "ran-out-of-time" || state.errorType === "lost-connection") return state.errorType;
  return `buried at ${state.stage}`;
}

describe("Property 12: Every Run reaches exactly one terminal state within its limit", () => {
  it("ends every Run exactly once, within 300 s, and is inert afterwards", () => {
    const seen = new Map<string, number>();
    let reachedLastAttempt = 0;

    fc.assert(
      fc.property(fc.array(moveArb, { maxLength: 60, size: "max" }), (moves) => {
        const steps = drive(moves);
        const terminalSteps = steps.filter((step) => !isTerminal(step.before) && isTerminal(step.after));
        // 1. Exactly one terminal transition, and the Run ends terminal.
        expect(terminalSteps).toHaveLength(1);
        const last = steps.at(-1);
        if (last === undefined || !isTerminal(last.after)) throw new Error("the Run did not end");
        const [ending] = terminalSteps;
        if (ending === undefined || !isTerminal(ending.after)) throw new Error("unreachable");
        const final = ending.after;

        // 2. Within 300 s; an event at or past the deadline buries for the deadline.
        expect(final.endedAt - final.startedAt).toBeLessThanOrEqual(RUN_DEADLINE_MS);
        expect(final.endedAt).toBeLessThanOrEqual(ending.event.at);
        if (ending.event.at >= final.deadlineAt) expect(final).toMatchObject({ status: "buried", errorType: "ran-out-of-time" });

        // 3. The terminal step halts and publishes once; nothing changes or happens afterwards.
        const publishes = ending.effects.filter((effect) => effect.type === "publish");
        expect(ending.effects[0]).toEqual({ type: "halt" });
        expect(publishes).toHaveLength(final.runId === null ? 0 : 1);
        expect(ending.effects).toHaveLength(1 + publishes.length);
        for (const step of steps.slice(steps.indexOf(ending) + 1)) {
          expect(step.effects).toEqual([]);
          expect({ ...step.after, publish: null }).toEqual({ ...final, publish: null });
        }
        const publish = publishes[0];
        if (publish?.type === "publish") {
          expect(publish.request.runId).toBe(final.runId);
          expect(publish.request.attempt).toBe(final.attempt);
          expect(publish.request.state).toBe(final.status);
        }

        // 4. At most three generations, one per Attempt in order, all before the end.
        const generations = steps.flatMap((step) => step.effects.flatMap((effect) => (effect.type === "generate" ? [effect.request.attempt] : [])));
        expect(generations).toEqual(ATTEMPTS.slice(0, generations.length));
        const allEffects = steps.flatMap((step) => step.effects);
        expect(allEffects.filter((effect) => effect.type === "publish")).toHaveLength(publishes.length);
        expect(allEffects.filter((effect) => effect.type === "halt")).toHaveLength(1);

        seen.set(label(final), (seen.get(label(final)) ?? 0) + 1);
        if (final.attempt === 2) reachedLastAttempt += 1;
      }),
      { numRuns: 1_000 },
    );

    // The generators reach every way a Run can end.
    const expected = ["alive", "ran-out-of-time", "lost-connection", ...STAGES.filter((stage: Stage) => stage !== "run").map((stage) => `buried at ${stage}`)];
    for (const outcome of expected) expect(seen.get(outcome) ?? 0, outcome).toBeGreaterThanOrEqual(10);
    expect(reachedLastAttempt).toBeGreaterThan(0);
  });
});
