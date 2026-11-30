// The Run_Controller's transitions, one by one, against the design's state
// diagram and Error Handling table (task 21.1).

import { ALIVE_CHECK_NAMES, FAULT_KINDS, OPENROUTER_FAILURE_KINDS, errorTypeForFailure, isErrorTypeOfStage, type Block, type ErrorType, type Result } from "@its-alive/shared";
import { describe, expect, it } from "vitest";
import {
  ControllerInputError,
  INITIAL_STATE,
  RUN_DEADLINE_MS,
  RUN_WIDE_ERROR_TEXT,
  isTerminal,
  reduce,
  reduceAll,
  type ActiveState,
  type BuriedState,
  type ControllerEffect,
  type ControllerEvent,
  type ControllerState,
} from "./controller.ts";

const T0 = 1_780_000_000_000;
const PAIR = { a: "usgs-earthquakes", b: "poetrydb" } as const;
const RUN_ID = "0123456789abcdef0123456789abcdef";

const TITLE: Block = { kind: "title", text: "Seismic Scribe" };
const BUTTON: Block = { kind: "button", label: "Next verse", action: "next" };
const VIEW: readonly Block[] = [TITLE, { kind: "stat", label: "Magnitude", value: 4.2, unit: "M" }, BUTTON];
const RESULT: Result = [VIEW, [TITLE, { kind: "stat", label: "Magnitude", value: 4.3, unit: "M" }, BUTTON]];

const at = (seconds: number): number => T0 + seconds * 1000;

const startEvent: ControllerEvent = { type: "start", at: T0, pair: PAIR };
const created: ControllerEvent = { type: "runCreated", at: at(1), runId: RUN_ID, missing: [] };

/** The events that take a Run to the given Stage of Attempt 0. */
const toGenerate = [startEvent, created];
const toParse = [...toGenerate, { type: "generationStarted", at: at(2), attempt: 0 }, { type: "generated", at: at(20), attempt: 0 }] as const satisfies readonly ControllerEvent[];
const toRun = [...toParse, { type: "parsed", at: at(21), attempt: 0 }] as const satisfies readonly ControllerEvent[];
const toCheck = [...toRun, { type: "executed", at: at(25), attempt: 0 }] as const satisfies readonly ControllerEvent[];

function run(events: readonly ControllerEvent[]): { state: ControllerState; effects: readonly ControllerEffect[] } {
  return reduceAll(INITIAL_STATE, events);
}

function active(state: ControllerState): ActiveState {
  if (state.status !== "active") throw new Error(`expected an active Run, got ${state.status}`);
  return state;
}

function buried(state: ControllerState): BuriedState {
  if (state.status !== "buried") throw new Error(`expected a buried Run, got ${state.status}`);
  return state;
}

const checkFailed = (attempt: 0 | 1 | 2, check: 1 | 2 | 3 | 4 | 5 | 6 = 3, errorType: ErrorType = "check-failed"): ControllerEvent => ({
  type: "checkFailed",
  at: at(30 + attempt),
  attempt,
  check,
  errorType,
  errorText: `check ${String(check)} failed on attempt ${String(attempt)}`,
});

describe("starting and fetching (R22.6)", () => {
  it("starts in fetch at Attempt 0, asks for the Run and arms the 300 s deadline", () => {
    const { state, effects } = reduce(INITIAL_STATE, startEvent);
    expect(state).toEqual({ status: "active", stage: "fetch", attempt: 0, runId: null, pair: PAIR, startedAt: T0, deadlineAt: T0 + RUN_DEADLINE_MS });
    expect(effects).toEqual([{ type: "createRun", pair: PAIR }, { type: "armDeadline", at: T0 + 300_000 }]);
    expect(RUN_DEADLINE_MS).toBe(300_000);
  });

  it("ignores everything but start while idle", () => {
    for (const event of [created, { type: "tick", at: at(400) }, { type: "connectionLost", at: T0 }] as const) {
      expect(reduce(INITIAL_STATE, event)).toEqual({ state: INITIAL_STATE, effects: [] });
    }
  });

  it("moves to generate and asks for Attempt 0 when both inputs are present", () => {
    const { state, effects } = run(toGenerate);
    expect(active(state)).toMatchObject({ stage: "generate", attempt: 0, runId: RUN_ID });
    expect(effects.at(-1)).toEqual({ type: "generate", request: { runId: RUN_ID, attempt: 0 } });
  });

  it("buries at fetch with the real error and makes no model call when an input is missing", () => {
    const missing = [{ slot: "B", entryId: "quotable", errorText: "fetch failed: certificate has expired (CERT_HAS_EXPIRED)" }] as const;
    const { state, effects } = run([startEvent, { type: "runCreated", at: at(2), runId: RUN_ID, missing }]);
    expect(buried(state)).toMatchObject({
      stage: "fetch",
      errorType: "fetch-failed",
      errorText: "B (quotable): fetch failed: certificate has expired (CERT_HAS_EXPIRED)",
      check: null,
      runId: RUN_ID,
      endedAt: at(2),
      publish: "sending",
    });
    expect(effects.filter((effect) => effect.type === "generate")).toEqual([]);
    expect(effects.slice(-2)).toEqual([
      { type: "halt" },
      { type: "publish", request: { runId: RUN_ID, attempt: 0, state: "buried", stage: "fetch", errorType: "fetch-failed" } },
    ]);
  });

  it("names both sides when both inputs are missing", () => {
    const missing = [
      { slot: "A", entryId: "numbers-api", errorText: "HTTP 404 Not Found" },
      { slot: "B", entryId: "quotable", errorText: "timed out after 4 s" },
    ] as const;
    const { state } = run([startEvent, { type: "runCreated", at: at(2), runId: RUN_ID, missing }]);
    expect(buried(state).errorText).toBe("A (numbers-api): HTTP 404 Not Found\nB (quotable): timed out after 4 s");
  });

  it("buries at fetch with nothing to publish when the Server refused to create the Run", () => {
    const { state, effects } = run([startEvent, { type: "runRefused", at: at(1), errorType: "out-of-quota", errorText: "The lab has used up today's storage writes" }]);
    expect(buried(state)).toMatchObject({ stage: "fetch", errorType: "out-of-quota", runId: null, publish: "none" });
    expect(effects.slice(2)).toEqual([{ type: "halt" }]);
  });
});

describe("generating (R22.7)", () => {
  it("stays in generate while the stream runs and moves to parse when it completes", () => {
    const started = run([...toGenerate, { type: "generationStarted", at: at(2), attempt: 0 }]);
    expect(active(started.state).stage).toBe("generate");
    expect(started.effects).toHaveLength(3);
    const { state, effects } = run(toParse);
    expect(active(state).stage).toBe("parse");
    expect(effects.at(-1)).toEqual({ type: "parse", runId: RUN_ID, attempt: 0 });
  });

  it.each(["generation-timeout", "provider-error", "provider-credit-limit"] as const)("buries at generate with no repair on %s", (errorType) => {
    const { state, effects } = run([...toGenerate, { type: "generationStarted", at: at(2), attempt: 0 }, { type: "generationFailed", at: at(47), attempt: 0, errorType, errorText: "the model fell silent" }]);
    expect(buried(state)).toMatchObject({ stage: "generate", errorType, attempt: 0 });
    expect(effects.filter((effect) => effect.type === "generate")).toHaveLength(1);
    expect(effects.at(-1)).toEqual({ type: "publish", request: { runId: RUN_ID, attempt: 0, state: "buried", stage: "generate", errorType } });
  });

  it("buries at generate when the quota refuses the first generation", () => {
    const { state } = run([...toGenerate, { type: "generationRefused", at: at(2), attempt: 0, errorType: "out-of-quota", errorText: "Today's model-call quota is used up" }]);
    expect(buried(state)).toMatchObject({ stage: "generate", errorType: "out-of-quota" });
  });

  it("maps every OpenRouter failure onto a cause a generate burial may carry", () => {
    for (const kind of OPENROUTER_FAILURE_KINDS) expect(isErrorTypeOfStage("generate", errorTypeForFailure(kind))).toBe(true);
    for (const kind of OPENROUTER_FAILURE_KINDS) expect(isErrorTypeOfStage("repair", errorTypeForFailure(kind))).toBe(true);
  });
});

describe("parse and repair (R22.1, R22.4, R22.5)", () => {
  it("moves to run and asks for the Executions when the Parse_Check passes", () => {
    const { state, effects } = run(toRun);
    expect(active(state).stage).toBe("run");
    expect(effects.at(-1)).toEqual({ type: "execute", runId: RUN_ID, attempt: 0 });
  });

  it("asks for a format repair on Attempt 0 and a parse repair on Attempt 1, then buries on Attempt 2", () => {
    const first = run([...toParse, { type: "parseFailed", at: at(21), attempt: 0, errorType: "format", errorText: "@@CODE@@ is missing" }]);
    expect(active(first.state)).toMatchObject({ stage: "repair", attempt: 1 });
    expect(first.effects.at(-1)).toEqual({ type: "generate", request: { runId: RUN_ID, attempt: 1, repair: { kind: "format", errorText: "@@CODE@@ is missing" } } });

    const second = reduceAll(first.state, [
      { type: "generationStarted", at: at(22), attempt: 1 },
      { type: "generated", at: at(40), attempt: 1 },
      { type: "parseFailed", at: at(41), attempt: 1, errorType: "syntax", errorText: "Unexpected token (3:4)" },
    ]);
    expect(active(second.state)).toMatchObject({ stage: "repair", attempt: 2 });
    expect(second.effects.at(-1)).toEqual({ type: "generate", request: { runId: RUN_ID, attempt: 2, repair: { kind: "parse", errorText: "Unexpected token (3:4)" } } });

    const third = reduceAll(second.state, [
      { type: "generationStarted", at: at(42), attempt: 2 },
      { type: "generated", at: at(60), attempt: 2 },
      { type: "parseFailed", at: at(61), attempt: 2, errorType: "contract", errorText: "meta.mood must be one of ..." },
    ]);
    expect(buried(third.state)).toMatchObject({ stage: "parse", attempt: 2, errorType: "contract", check: null, errorText: "meta.mood must be one of ..." });
    expect(third.effects.at(-1)).toEqual({ type: "publish", request: { runId: RUN_ID, attempt: 2, state: "buried", stage: "parse", errorType: "contract" } });
  });

  it("cuts the repair request's error text to 2,000 characters but keeps the full text for the Tombstone", () => {
    const long = "x".repeat(5_000);
    const repaired = run([...toParse, { type: "parseFailed", at: at(21), attempt: 0, errorType: "syntax", errorText: long }]);
    const effect = repaired.effects.at(-1);
    expect(effect?.type === "generate" && "repair" in effect.request ? effect.request.repair.errorText : null).toBe("x".repeat(2_000));
  });

  it("re-enters the same parse and checks for a repair Attempt (R22.4)", () => {
    const { state, effects } = run([
      ...toCheck,
      checkFailed(0),
      { type: "generationStarted", at: at(32), attempt: 1 },
      { type: "generated", at: at(50), attempt: 1 },
      { type: "parsed", at: at(51), attempt: 1 },
      { type: "executed", at: at(55), attempt: 1 },
    ]);
    expect(active(state)).toMatchObject({ stage: "check", attempt: 1 });
    expect(effects.filter((effect) => effect.type !== "generate" && effect.type !== "createRun" && effect.type !== "armDeadline").map((effect) => [effect.type, "attempt" in effect ? effect.attempt : null])).toEqual([
      ["parse", 0],
      ["execute", 0],
      ["check", 0],
      ["parse", 1],
      ["execute", 1],
      ["check", 1],
    ]);
  });

  it("buries at repair with out of quota when the Quota_Guard refuses a repair (R22.8)", () => {
    const { state, effects } = run([...toCheck, checkFailed(0), { type: "generationRefused", at: at(32), attempt: 1, errorType: "out-of-quota", errorText: "Today's model-call quota is used up" }]);
    expect(buried(state)).toMatchObject({ stage: "repair", attempt: 1, errorType: "out-of-quota" });
    expect(effects.at(-1)).toEqual({ type: "publish", request: { runId: RUN_ID, attempt: 1, state: "buried", stage: "repair", errorType: "out-of-quota" } });
  });

  it("buries at repair when the repair's model call fails before its stream starts", () => {
    const { state } = run([...toCheck, checkFailed(0), { type: "generationRefused", at: at(32), attempt: 1, errorType: "provider-error", errorText: "provider-unavailable" }]);
    expect(buried(state)).toMatchObject({ stage: "repair", errorType: "provider-error" });
  });

  it("buries at generate when a repair's stream fails, with no further repair (R22.7)", () => {
    const { state, effects } = run([
      ...toCheck,
      checkFailed(0),
      { type: "generationStarted", at: at(32), attempt: 1 },
      { type: "generationFailed", at: at(62), attempt: 1, errorType: "generation-timeout", errorText: "no token for 10 s" },
    ]);
    expect(buried(state)).toMatchObject({ stage: "generate", attempt: 1, errorType: "generation-timeout" });
    expect(effects.filter((effect) => effect.type === "generate")).toHaveLength(2);
  });

  it("treats a stream outcome in repair as the stream having started", () => {
    const { state } = run([...toCheck, checkFailed(0), { type: "generated", at: at(50), attempt: 1 }]);
    expect(active(state)).toMatchObject({ stage: "parse", attempt: 1 });
  });
});

describe("run, check and ALIVE (R21.2, R22.1, R22.5)", () => {
  it("moves from run to check when the Executions finish", () => {
    const { state, effects } = run(toCheck);
    expect(active(state).stage).toBe("check");
    expect(effects.at(-1)).toEqual({ type: "check", runId: RUN_ID, attempt: 0 });
  });

  it("is ALIVE when checks 1-6 pass, and publishes the expected Result", () => {
    const { state, effects } = run([...toCheck, { type: "checked", at: at(40), attempt: 0, expectedResult: RESULT }]);
    expect(state).toMatchObject({ status: "alive", runId: RUN_ID, attempt: 0, endedAt: at(40), expectedResult: RESULT, publish: "sending" });
    expect(effects.slice(-2)).toEqual([{ type: "halt" }, { type: "publish", request: { runId: RUN_ID, attempt: 0, state: "alive", expectedResult: RESULT } }]);
  });

  it("asks for a check repair naming the failed check, and buries at check on Attempt 2", () => {
    const first = run([...toCheck, checkFailed(0, 4)]);
    expect(first.effects.at(-1)).toEqual({ type: "generate", request: { runId: RUN_ID, attempt: 1, repair: { kind: "check", check: 4, errorText: "check 4 failed on attempt 0" } } });
    const toAttempt = (attempt: 1 | 2): readonly ControllerEvent[] => [
      { type: "generationStarted", at: at(32 + attempt), attempt },
      { type: "generated", at: at(33 + attempt), attempt },
      { type: "parsed", at: at(34 + attempt), attempt },
      { type: "executed", at: at(35 + attempt), attempt },
    ];
    const last = reduceAll(first.state, [...toAttempt(1), checkFailed(1, 2, "invalid-blocks"), ...toAttempt(2), checkFailed(2, 5, "forbidden-api")]);
    expect(buried(last.state)).toMatchObject({ stage: "check", attempt: 2, errorType: "forbidden-api", check: { number: 5, name: ALIVE_CHECK_NAMES[5] } });
    expect(last.effects.at(-1)).toEqual({ type: "publish", request: { runId: RUN_ID, attempt: 2, state: "buried", stage: "check", check: 5, errorType: "forbidden-api" } });
  });

  it("takes a fault reported while the Executions run as a check failure", () => {
    const { state } = run([...toRun, checkFailed(0, 5, "thrown")]);
    expect(active(state)).toMatchObject({ stage: "repair", attempt: 1 });
  });

  it("accepts every fault kind as a check burial cause", () => {
    for (const kind of FAULT_KINDS) expect(isErrorTypeOfStage("check", kind)).toBe(true);
  });

  it("refuses a checked event before the Executions finished", () => {
    const { state } = run([...toRun, { type: "checked", at: at(30), attempt: 0, expectedResult: RESULT }]);
    expect(active(state).stage).toBe("run");
  });
});

describe("the 300 s deadline and lost connections (R23.2, R40.3)", () => {
  it("buries at the current Stage with ran out of time when the deadline tick arrives", () => {
    for (const [events, stage] of [
      [[startEvent], "fetch"],
      [toGenerate, "generate"],
      [toParse, "parse"],
      [toRun, "run"],
      [toCheck, "check"],
      [[...toCheck, checkFailed(0)], "repair"],
    ] as const) {
      const before = run(events);
      expect(reduce(before.state, { type: "tick", at: T0 + 299_999 }).state).toBe(before.state);
      const { state, effects } = reduce(before.state, { type: "tick", at: T0 + 300_000 });
      expect(buried(state)).toMatchObject({ stage, errorType: "ran-out-of-time", errorText: RUN_WIDE_ERROR_TEXT["ran-out-of-time"], endedAt: T0 + 300_000, check: null });
      expect(effects[0]).toEqual({ type: "halt" });
    }
  });

  it("buries for the deadline before reading a late event, dated at the deadline", () => {
    const { state } = run([...toCheck, { type: "checked", at: T0 + 400_000, attempt: 0, expectedResult: RESULT }]);
    expect(buried(state)).toMatchObject({ stage: "check", errorType: "ran-out-of-time", endedAt: T0 + 300_000 });
  });

  it("buries at the current Stage with lost connection to the lab", () => {
    const { state, effects } = run([...toRun, { type: "connectionLost", at: at(22) }]);
    expect(buried(state)).toMatchObject({ stage: "run", errorType: "lost-connection", errorText: RUN_WIDE_ERROR_TEXT["lost-connection"] });
    expect(effects.at(-1)).toEqual({ type: "publish", request: { runId: RUN_ID, attempt: 0, state: "buried", stage: "run", errorType: "lost-connection" } });
  });

  it("has nothing to publish when the connection is lost before the Run exists", () => {
    const { state, effects } = run([startEvent, { type: "connectionLost", at: at(1) }]);
    expect(buried(state)).toMatchObject({ stage: "fetch", runId: null, publish: "none" });
    expect(effects.slice(2)).toEqual([{ type: "halt" }]);
  });
});

describe("after a terminal state (R23.1, R23.3)", () => {
  const alive = run([...toCheck, { type: "checked", at: at(40), attempt: 0, expectedResult: RESULT }]).state;
  const dead = run([...toGenerate, { type: "generationFailed", at: at(3), attempt: 0, errorType: "provider-error", errorText: "boom" }]).state;

  it("makes no transition and no effect for any later event", () => {
    const later: readonly ControllerEvent[] = [
      startEvent,
      created,
      { type: "generated", at: at(41), attempt: 0 },
      checkFailed(0),
      { type: "checked", at: at(42), attempt: 0, expectedResult: RESULT },
      { type: "tick", at: T0 + 10 * RUN_DEADLINE_MS },
      { type: "connectionLost", at: at(43) },
    ];
    for (const state of [alive, dead]) {
      for (const event of later) expect(reduce(state, event)).toEqual({ state, effects: [] });
      expect(isTerminal(state)).toBe(true);
    }
  });

  it("records the publish outcome once, with no effect", () => {
    const settled = reduce(alive, { type: "publishSettled", at: at(41), outcome: "published" });
    expect(settled.effects).toEqual([]);
    expect(settled.state).toEqual({ ...alive, publish: "published" });
    expect(reduce(settled.state, { type: "publishSettled", at: at(42), outcome: "failed" }).state).toBe(settled.state);
  });
});

describe("stale and malformed events", () => {
  it("ignores events for another Attempt or another Stage", () => {
    const repairing = run([...toCheck, checkFailed(0)]).state;
    for (const event of [
      { type: "generated", at: at(40), attempt: 0 },
      checkFailed(0),
      { type: "parsed", at: at(40), attempt: 1 },
      { type: "executed", at: at(40), attempt: 1 },
      created,
    ] as const satisfies readonly ControllerEvent[]) {
      expect(reduce(repairing, event)).toEqual({ state: repairing, effects: [] });
    }
  });

  it("throws for a cause the Stage cannot have, instead of burying a Creature for the host's mistake", () => {
    const generating = run(toGenerate).state;
    expect(() => reduce(generating, { type: "generationFailed", at: at(3), attempt: 0, errorType: "syntax", errorText: "?" })).toThrow(ControllerInputError);
    const checking = run(toCheck).state;
    expect(() => reduce(checking, checkFailed(0, 3, "format"))).toThrow(ControllerInputError);
  });
});
