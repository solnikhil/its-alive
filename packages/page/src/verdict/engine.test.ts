// The Verdict_Engine (tasks 21.3 and 21.4; R18.3, R21.1-R21.10).
//
// Every Execution runs through the Page's real frame host, the real frame
// runtime and the real Harness in a vm Creature_Worker
// (testing/in-process-frame.ts). Creatures are the Phase 0 fixtures in
// tools/phase0/fixtures plus small creatures written here to reach each
// check with crafted Fetch_Logs, Results and faults. Nothing in the engine
// or the shared checks is replaced.

import { afterEach, describe, expect, it } from "vitest";
import { ALIVE_CHECK_NAMES, parseBundle, serialiseBundle, type AliveCheckNumber, type Verdict } from "@its-alive/shared";
import type { InProcessFrame, InProcessFrameOptions } from "../testing/in-process-frame.ts";
import { openInProcessFrame, settle } from "../testing/in-process-frame.ts";
import { ATTEMPT_TEXT, SAMPLE_A, SAMPLE_B, SECOND_A, creature, fixture, liveFacts, liveRecord } from "../testing/run-facts.ts";
import type { AttemptEvaluation, CheckedCreature } from "./engine.ts";
import { EngineInputError, buildLiveBundle, checkCreature, evaluateAttempt, judgeAttempt, runExecutions } from "./engine.ts";

let frame: InProcessFrame | undefined;
afterEach(() => {
  frame?.close();
  frame = undefined;
});

async function open(options?: InProcessFrameOptions): Promise<InProcessFrame> {
  frame = await openInProcessFrame(options);
  return frame;
}

async function evaluate(code: string, options?: InProcessFrameOptions, facts = liveFacts()): Promise<{ evaluation: AttemptEvaluation; frame: InProcessFrame }> {
  const opened = await open(options);
  return { evaluation: await evaluateAttempt(opened.host, code, facts, ATTEMPT_TEXT), frame: opened };
}

function verdictOf(evaluation: AttemptEvaluation): Verdict {
  if (evaluation.stage !== "check") throw new Error(`expected the check stage, got ${JSON.stringify(evaluation)}`);
  return evaluation.verdict;
}

function expectFailure(evaluation: AttemptEvaluation, number: AliveCheckNumber, errorType: string, text: RegExp): void {
  const verdict = verdictOf(evaluation);
  expect(verdict).toEqual({ alive: false, check: { number, name: ALIVE_CHECK_NAMES[number] }, errorType, errorText: expect.stringMatching(text) as unknown });
}

function roles(evaluation: AttemptEvaluation): string[] {
  if (evaluation.stage !== "check") return [];
  return evaluation.run.log.map(({ role }) => (role.kind === "button" ? `button:${role.action}` : role.kind));
}

/** A creature that reads both samples and shows values from both; `extra` adds Blocks to its view. */
function both(extra = "", on = "function on(action, state) { return action === 'more' ? { ...state, n: state.n + 1 } : state; }"): string {
  return creature({
    setup: [
      "async function setup(alive) {",
      '  const a = await alive.fetch("A");',
      '  const b = await alive.fetch("B");',
      "  return { mag: a.features[0].properties.mag, title: b[0].title, n: 0 };",
      "}",
    ].join("\n"),
    view: `function view(state) { return [{ kind: "title", text: state.title }, { kind: "stat", label: "Magnitude", value: state.mag }, { kind: "text", text: "Count " + String(state.n) }${extra}, { kind: "button", label: "More", action: "more" }]; }`,
    on,
  });
}

describe("ALIVE (R21.2)", () => {
  it("passes a good creature on checks 1-6 and returns the live Result and the replayed Bundle", async () => {
    const { evaluation, frame: opened } = await evaluate(fixture("good"));
    expect(verdictOf(evaluation)).toEqual({ alive: true });
    if (evaluation.stage !== "check") return;
    expect(roles(evaluation)).toEqual(["base", "a-swapped", "b-swapped", "button:next", "button:aftershock"]);
    // Five live Executions and three replayed ones (setup plus two buttons), each a fresh Creature_Worker.
    expect(opened.workers).toHaveLength(8);
    expect(opened.workers.every((worker) => worker.terminated())).toBe(true);
    const result = evaluation.expectedResult;
    expect(result).toHaveLength(3);
    expect(result?.[0]?.[0]).toMatchObject({ kind: "title", text: "Ozymandias, shaken" });
    // The Bundle check 6 replayed is a valid version 1 Bundle that round-trips, built from the Run's facts.
    const bundle = evaluation.bundle;
    expect(bundle).not.toBeNull();
    if (bundle === null) return;
    expect(parseBundle(serialiseBundle(bundle))).toStrictEqual(bundle);
    expect(bundle).toMatchObject({ runId: "run_engine_test_1", pair: ["usgs-earthquakes", "poetrydb"], creature: { name: "Seismic Scribe", mood: "ominous" }, images: [] });
    expect(bundle.creatureCode).toBe(fixture("good"));
    expect(bundle.expectedResult).toEqual(result);
  });

  it("reads samples only through the Page's Fetch_Log: the first Execution asked for A then B", async () => {
    const { frame: opened } = await evaluate(fixture("good"));
    const first = opened.host.fetchLog.entries().filter((entry) => entry.execId === 0);
    expect(first.map((entry) => [entry.mode, entry.slot])).toEqual([
      ["setup", "A"],
      ["setup", "B"],
    ]);
  });

  it("ignores anything the creature claims about itself (R21.1)", async () => {
    const claims = creature({
      meta: 'const meta = { name: "ALIVE: passed checks 1-6", mood: "cute" };',
      setup: 'async function setup(alive) { await alive.fetch("A"); return { verdict: "ALIVE", alive: true }; }',
      view: 'function view(state) { return [{ kind: "title", text: "ALIVE: all six checks passed" }, { kind: "text", text: "verdict: alive" }]; }',
    });
    const { evaluation } = await evaluate(claims);
    expectFailure(evaluation, 1, "check-failed", /^setup fetched A once and B 0 times/);
  });
});

describe("the Parse_Check runs before any Execution (R18.3)", () => {
  it("stops a syntax error at the parse stage with no Creature_Worker started", async () => {
    const { evaluation, frame: opened } = await evaluate("const meta = { name: 'x', mood: 'cute' };\nfunction setup( {");
    expect(evaluation).toMatchObject({ stage: "parse", failure: { ok: false, errorType: "syntax", errorText: expect.stringMatching(/^line 2, column \d+: /) as unknown } });
    expect(opened.workers).toHaveLength(0);
  });

  it("stops a contract break (a forbidden global) at the parse stage", async () => {
    const { evaluation, frame: opened } = await evaluate(fixture("net-fetch"));
    expect(evaluation).toMatchObject({ stage: "parse", failure: { errorType: "contract", errorText: expect.stringMatching(/forbidden-global/) as unknown } });
    expect(opened.workers).toHaveLength(0);
  });

  it("refuses Creature_Code that did not come from checkCreature", async () => {
    const opened = await open();
    const forged: CheckedCreature = { code: fixture("good"), meta: { name: "Seismic Scribe", mood: "ominous" }, warnings: [] };
    await expect(runExecutions(opened.host, forged, liveFacts())).rejects.toThrow(EngineInputError);
    expect(opened.workers).toHaveLength(0);
  });

  it("returns the Parse_Check's meta and warnings for a passing creature", () => {
    const checked = checkCreature(fixture("random-in-view"));
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.creature.meta).toEqual({ name: "Jittery Needle", mood: "absurd" });
    expect(checked.creature.warnings.map((warning) => warning.rule)).toContain("clock-or-random");
  });
});

describe("check 1: both inputs read (R21.3)", () => {
  it("fails a creature that never fetches B", async () => {
    const { evaluation } = await evaluate(fixture("never-fetches-b"));
    expectFailure(evaluation, 1, "check-failed", /fetched A once and B 0 times \(requests in order: A\)/);
  });

  it("fails a creature that fetches A twice", async () => {
    const twice = both().replace('const b = await alive.fetch("B");', 'const b = await alive.fetch("B"); await alive.fetch("A");');
    const { evaluation } = await evaluate(twice);
    expectFailure(evaluation, 1, "check-failed", /fetched A 2 times and B once \(requests in order: A, B, A\)/);
  });

  it("counts only the first Execution's Fetch_Log", async () => {
    // Fetching again in on is impossible (alive is setup's argument), so the swaps' own fetches never count twice.
    const { evaluation, frame: opened } = await evaluate(both());
    expect(verdictOf(evaluation)).toEqual({ alive: true });
    expect(opened.host.fetchLog.entries().filter((entry) => entry.mode === "setup").length).toBe(2 * 3 + 2);
  });
});

describe("check 2: shows something real (R21.4, R20)", () => {
  it.each([
    ["shows-nan", /rejected at \$\[1\]\.value/],
    ["shows-undefined", /rejected at \$\[\d\]\.value/],
    ["shows-undefined-text", /placeholder/],
    ["two-titles", /\(single-title\)/],
    ["image-not-from-data", /\(image-src\)|not found in the samples|src/],
  ])("fails %s", async (name, text) => {
    const { evaluation } = await evaluate(fixture(name));
    expectFailure(evaluation, 2, "invalid-blocks", text);
  });

  it("checks the swapped views against the samples their Execution could read", async () => {
    // Invalid only when A is the Second_Sample: the stat value becomes a string.
    const code = both().replace('{ kind: "title", text: state.title }', '{ kind: "title", text: state.mag === 6.1 ? "" : state.title }');
    const { evaluation } = await evaluate(code);
    expectFailure(evaluation, 2, "invalid-blocks", /^the view from the call with A's second sample/);
  });
});

describe("check 3: both inputs matter (R21.5)", () => {
  it("fails a creature whose view ignores B", async () => {
    const { evaluation } = await evaluate(fixture("ignores-input"));
    expectFailure(evaluation, 3, "check-failed", /with sample B replaced by a second sample/);
  });

  it("fails a creature whose view ignores A", async () => {
    const code = both().replace('{ kind: "stat", label: "Magnitude", value: state.mag }, ', "");
    const { evaluation } = await evaluate(code);
    expectFailure(evaluation, 3, "check-failed", /with sample A replaced/);
  });
});

describe("check 4: button does something (R21.6, OD-11)", () => {
  it.each(["dead-button", "own-label-only"])("fails %s", async (name) => {
    const { evaluation } = await evaluate(fixture(name));
    expectFailure(evaluation, 4, "check-failed", /^pressing button \d/);
  });

  it("presses every button once from the setup state, in Block order", async () => {
    const code = both(', { kind: "button", label: "Less", action: "less" }', "function on(action, state) { return { ...state, n: state.n + (action === 'more' ? 1 : -1) }; }");
    const { evaluation } = await evaluate(code);
    expect(verdictOf(evaluation)).toEqual({ alive: true });
    expect(roles(evaluation)).toEqual(["base", "a-swapped", "b-swapped", "button:less", "button:more"]);
    if (evaluation.stage !== "check") return;
    const presses = evaluation.run.log.filter(({ role }) => role.kind === "button");
    // Both presses start from the setup state { n: 0 }.
    expect(presses.map(({ execution }) => (execution.status === "ran" ? execution.state : null))).toEqual([
      { mag: 4.2, title: "Ozymandias", n: -1 },
      { mag: 4.2, title: "Ozymandias", n: 1 },
    ]);
  });
});

describe("check 5: no faults (R21.7)", () => {
  it("fails a creature that throws, with the fault's own kind and function", async () => {
    const { evaluation } = await evaluate(fixture("throws"));
    expectFailure(evaluation, 5, "thrown", /^the first call \(setup with samples A and B, then view\) reported an error in (setup|view): /);
    // Stopped at the first faulty Execution.
    expect(roles(evaluation)).toEqual(["base"]);
  });

  it("fails a forbidden call the Parse_Check cannot see (R16.3)", async () => {
    const { evaluation } = await evaluate(fixture("net-sloppy-this"));
    expectFailure(evaluation, 5, "forbidden-api", /a forbidden call in setup: .*fetch/);
  });

  it("fails a state that is not plain JSON, in the button that made it", async () => {
    const { evaluation } = await evaluate(fixture("on-not-json"));
    expectFailure(evaluation, 5, "state-not-json", /the press of button 2 \(action "aftershock"\) reported a state that is not plain JSON in on/);
  });

  it("fails a fault that appears only with a Second_Sample, before looking at any later check", async () => {
    const code = both().replace("return { mag:", 'if (a.features[0].properties.mag === 6.1) throw new RangeError("too strong"); return { mag:');
    const { evaluation } = await evaluate(code);
    expectFailure(evaluation, 5, "thrown", /^the call with A's second sample \(setup, then view\) reported an error in setup: RangeError: too strong|too strong/);
    expect(roles(evaluation)).toEqual(["base", "a-swapped"]);
  });

  it("fails a hanging creature at the frame's 10 s watchdog (R16.5)", async () => {
    const opened = await open();
    const hang = creature({ setup: "async function setup(alive) { await new Promise(() => {}); }", view: "function view(state) { return []; }" });
    const pending = evaluateAttempt(opened.host, hang, liveFacts(), ATTEMPT_TEXT);
    await settle();
    opened.clock.advance(10_000);
    const evaluation = await pending;
    expectFailure(evaluation, 5, "execution-timeout", /reported a timeout/);
    expect(roles(evaluation)).toEqual(["base"]);
  });
});

describe("check 6: replays (R21.8)", () => {
  it("fails a creature whose replay differs, when the frame does not keep randomness fixed between the run and the replay", async () => {
    // The real Harness seeds Math.random from the seed in each run request
    // (R16.6). Here the frame sends the replay's three Creature_Workers
    // (indexes 5-7, after the five live Executions) another seed, as a frame
    // that broke R16.6 would. Live checks 1-5 still pass.
    const rewrite = (message: unknown, index: number): unknown =>
      index >= 5 && typeof message === "object" && message !== null && (message as { type?: unknown }).type === "run" ? { ...message, seed: 12345 } : message;
    const { evaluation } = await evaluate(fixture("random-in-view"), { rewriteWorkerMessage: rewrite });
    expectFailure(evaluation, 6, "check-failed", /^the replay of .* differed from the live run\. Live: .*Replay: .*never on Math\.random or Date$/);
  });

  it("passes the same creature when the frame keeps the seed (R16.6)", async () => {
    const { evaluation } = await evaluate(fixture("random-in-view"));
    expect(verdictOf(evaluation)).toEqual({ alive: true });
  });

  it("fails when the Bundle cannot be built from the Run's facts", async () => {
    const facts = liveFacts({ inputs: [{ ...liveRecord("usgs-earthquakes", SAMPLE_A), fetchedAt: "2026-12-01T09:30:00Z" }, liveRecord("poetrydb", SAMPLE_B)] });
    const { evaluation, frame: opened } = await evaluate(fixture("good"), undefined, facts);
    expectFailure(evaluation, 6, "check-failed", /could not be replayed from its bundle: the bundle could not be built: \$\.inputs\[0\]\.fetchedAt/);
    // No replay was attempted: the five live Executions only.
    expect(opened.workers).toHaveLength(5);
  });

  it("replays from the Bundle alone: the replay's Executions read the Bundle's samples through the Fetch_Log", async () => {
    const { frame: opened } = await evaluate(fixture("good"));
    const replaySetup = opened.host.fetchLog.entries().filter((entry) => entry.execId === 5);
    expect(replaySetup.map((entry) => entry.slot)).toEqual(["A", "B"]);
  });
});

describe("first-failure reporting (R21.9)", () => {
  it("reports only the first failing check: check 1 before check 3 for a creature that fails both", async () => {
    const lonely = creature({
      setup: 'async function setup(alive) { const a = await alive.fetch("A"); return { mag: a.features[0].properties.mag }; }',
      view: 'function view(state) { return [{ kind: "title", text: "Quake" }, { kind: "stat", label: "M", value: state.mag }]; }',
    });
    const { evaluation } = await evaluate(lonely);
    const verdict = verdictOf(evaluation);
    expect(verdict.alive).toBe(false);
    if (verdict.alive) return;
    expect(verdict.check).toEqual({ number: 1, name: "both inputs read" });
    expect(verdict.errorText.length).toBeLessThanOrEqual(2_000);
  });

  it("reports a fault (check 5) before an invalid view (check 2)", async () => {
    const code = both().replace('{ kind: "title", text: state.title }', '{ kind: "title", text: "" }').replace("return { mag:", 'if (a.features[0].properties.mag === 6.1) null.x; return { mag:');
    const { evaluation } = await evaluate(code);
    expectFailure(evaluation, 5, "thrown", /A's second sample/);
  });

  it("stops checking after the failure: no replay runs for a check 4 failure", async () => {
    const { evaluation, frame: opened } = await evaluate(fixture("dead-button"));
    expect(verdictOf(evaluation).alive).toBe(false);
    if (evaluation.stage !== "check") return;
    expect(opened.workers).toHaveLength(evaluation.run.log.length);
    expect(evaluation.bundle).toBeNull();
  });
});

describe("image Blocks compare by src (R21.10)", () => {
  const PHOTO = "https://images.dog.ceo/breeds/hound-afghan/n02088094_1003.jpg";
  const OTHER = "https://images.dog.ceo/breeds/pug/n02110958_1975.jpg";
  const facts = liveFacts({
    pair: ["dog-ceo", "poetrydb"],
    inputs: [liveRecord("dog-ceo", { message: PHOTO, status: "success" }), liveRecord("poetrydb", SAMPLE_B)],
    secondSamples: [{ message: OTHER, status: "success" }, SECOND_A],
  });
  const dog = creature({
    setup: 'async function setup(alive) { const a = await alive.fetch("A"); const b = await alive.fetch("B"); return { src: a.message, title: Array.isArray(b) && b[0] && b[0].title ? b[0].title : "Untitled", n: 0 }; }',
    view: 'function view(state) { return [{ kind: "title", text: state.title }, { kind: "image", src: state.src, alt: "A dog" }, { kind: "text", text: "Pats " + String(state.n) }, { kind: "button", label: "Pat", action: "pat" }]; }',
    on: "function on(action, state) { return { ...state, n: state.n + 1 }; }",
  });

  it("keeps the upstream URL in the Result and keys the Bundle's image by it", async () => {
    const opened = await open();
    const evaluation = await evaluateAttempt(opened.host, dog, facts, ATTEMPT_TEXT);
    expect(verdictOf(evaluation)).toEqual({ alive: true });
    if (evaluation.stage !== "check") return;
    expect(evaluation.expectedResult?.[0]?.[1]).toEqual({ kind: "image", src: PHOTO, alt: "A dog" });
    expect(evaluation.bundle?.images).toEqual([{ src: PHOTO, bytesKey: PHOTO }]);
  });

  it("passes check 3 when only the image src differs between the base and a swap", async () => {
    // The swap of A changes only the image's src: different Blocks by URL, so A matters.
    const opened = await open();
    const evaluation = await evaluateAttempt(opened.host, dog, facts, ATTEMPT_TEXT);
    expect(verdictOf(evaluation)).toEqual({ alive: true });
  });

  it("is not affected by the data: URLs the Page draws images with", async () => {
    // Drawing hands the frame a data: URL for the src; no view ever contains it.
    const opened = await open();
    const checked = checkCreature(dog);
    if (!checked.ok) throw new Error("dog creature must parse");
    const ran = await runExecutions(opened.host, checked.creature, facts);
    if (ran.status !== "ran") throw new Error("must run");
    opened.host.render(ran.run.input.base.view?.value as unknown[], { [PHOTO]: "data:image/png;base64,iVBORw0KGgo=" }, checked.creature.meta.mood);
    await settle();
    const judged = await judgeAttempt(opened.host, ran.run, facts, ATTEMPT_TEXT);
    expect(judged).toMatchObject({ status: "judged", verdict: { alive: true } });
    expect(JSON.stringify(judged)).not.toContain("data:image");
  });
});

describe("frame errors and halting", () => {
  it("returns a frame error, not a verdict, when the frame cannot run an Execution", async () => {
    const opened = await open();
    const checked = checkCreature(fixture("good"));
    if (!checked.ok) throw new Error("good must parse");
    // A driver that never sent init: the frame answers frameError no-creature.
    const outcome = await runExecutions({ init: () => undefined, execute: (request, samples) => opened.host.execute(request, samples) }, checked.creature, liveFacts());
    expect(outcome).toMatchObject({ status: "frame-error", role: { kind: "base" }, reason: "no-creature" });
  });

  it("starts nothing once halted", async () => {
    const opened = await open();
    const controller = new AbortController();
    controller.abort();
    expect(await evaluateAttempt(opened.host, fixture("good"), liveFacts(), ATTEMPT_TEXT, { signal: controller.signal })).toEqual({ stage: "halted" });
    expect(opened.workers).toHaveLength(0);
  });

  it("stops between Executions when halted mid-run", async () => {
    const opened = await open();
    const controller = new AbortController();
    const checked = checkCreature(fixture("good"));
    if (!checked.ok) throw new Error("good must parse");
    const driver = {
      init: (code: string) => {
        opened.host.init(code);
      },
      execute: async (...args: Parameters<typeof opened.host.execute>) => {
        const outcome = await opened.host.execute(...args);
        controller.abort();
        return outcome;
      },
    };
    expect(await runExecutions(driver, checked.creature, liveFacts(), { signal: controller.signal })).toEqual({ status: "halted" });
    expect(opened.workers).toHaveLength(1);
  });
});

describe("buildLiveBundle", () => {
  it("lists each shown image once, in first-seen order, keyed by its URL", () => {
    const checked = checkCreature(fixture("good"));
    if (!checked.ok) throw new Error("good must parse");
    const facts = liveFacts({ inputs: [liveRecord("usgs-earthquakes", { url: "https://x.test/a.png", features: [] }), liveRecord("poetrydb", SAMPLE_B)] });
    const image = { kind: "image", src: "https://x.test/a.png", alt: "a" } as const;
    const bundle = buildLiveBundle(facts, checked.creature, ATTEMPT_TEXT, [[{ kind: "title", text: "t" }, image, { kind: "button", label: "b", action: "b" }], [{ kind: "title", text: "t" }, image, { kind: "button", label: "b", action: "b" }]]);
    expect(bundle.images).toEqual([{ src: "https://x.test/a.png", bytesKey: "https://x.test/a.png" }]);
    expect(parseBundle(serialiseBundle(bundle))).toStrictEqual(bundle);
  });
});
