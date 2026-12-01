// Executions in the frame runtime (task 19.1; R16.1, R16.2, R16.5, R16.7,
// R17.5, R18.2): the real runtime and the real Harness, with the vm worker
// standing in for the Creature_Worker thread and a manual clock for the
// watchdog. The test plays the Page on the other end of the Port.

import { afterEach, describe, expect, it } from "vitest";
import { HARNESS_SOURCE } from "../harness.ts";
import type { FrameRig } from "./frame-rig.ts";
import { PagePort, SAMPLES, fixture, is, startRig } from "./frame-rig.ts";

let rig: FrameRig | undefined;
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  rig?.close();
  rig = undefined;
});

function connected(): { rig: FrameRig; page: PagePort } {
  rig = startRig();
  return { rig, page: rig.connect() };
}

/** Answers every fetch with the matching sample, as the Page does after logging it. */
function answerFetches(page: PagePort, samples: Record<"A" | "B", unknown> = SAMPLES): () => void {
  let answered = 0;
  let stopped = false;
  const tick = (): void => {
    if (stopped) return;
    const fetches = page.messages.filter(is("fetch"));
    for (const request of fetches.slice(answered)) {
      page.send({ type: "fetchResult", execId: request.execId, requestId: request.requestId, slot: request.slot, sample: samples[request.slot] });
    }
    answered = fetches.length;
    setImmediate(tick);
  };
  tick();
  const stop = (): void => {
    stopped = true;
  };
  stops.push(stop);
  return stop;
}

describe("a setup Execution of a good creature", () => {
  it("starts one worker from Harness + Creature_Code, relays alive.fetch, reports the result and terminates the worker", async () => {
    const { rig, page } = connected();
    const code = fixture("good");
    const stop = answerFetches(page);
    page.send({ type: "init", creatureCode: code });
    page.send({ type: "exec", execId: 7, mode: "setup" });
    const result = await page.waitFor(is("result"));
    stop();

    expect(rig.workers).toHaveLength(1);
    const worker = rig.workers[0];
    expect(worker?.source).toBe(HARNESS_SOURCE + code);
    expect(worker?.terminated()).toBe(true);
    expect(page.messages.filter(is("fetch")).map((m) => [m.execId, m.slot])).toEqual([
      [7, "A"],
      [7, "B"],
    ]);
    expect(result.execId).toBe(7);
    expect(result.mode).toBe("setup");
    expect(Array.isArray(result.blocks)).toBe(true);
    expect((result.blocks as { kind: string }[])[0]).toMatchObject({ kind: "title", text: "Ozymandias, shaken" });
    expect(result.state).toMatchObject({ mag: 4.2, place: "10 km N of Ridgecrest", verse: 0 });
    expect(rig.clock.pending()).toEqual([]);
    expect(page.malformed).toEqual([]);
  });

  it("sends the worker the Harness run request with the fixed seed and clock, then only fetch answers", async () => {
    const { rig, page } = connected();
    const stop = answerFetches(page);
    page.send({ type: "init", creatureCode: fixture("good") });
    page.send({ type: "exec", execId: 0, mode: "setup" });
    await page.waitFor(is("result"));
    stop();
    const received = rig.workers[0]?.received ?? [];
    expect(received[0]).toEqual({ type: "run", mode: "setup", seed: 0x2f6b_4a1d, frozenNow: Date.UTC(2026, 9, 31) });
    expect(received.slice(1).map((m) => (m as { type: string }).type)).toEqual(["fetchResult", "fetchResult"]);
  });

  it("starts a fresh worker for every Execution and never reuses one (R16.1, R16.7)", async () => {
    const { rig, page } = connected();
    const stop = answerFetches(page);
    page.send({ type: "init", creatureCode: fixture("good") });
    page.send({ type: "exec", execId: 1, mode: "setup" });
    const setup = await page.waitFor(is("result"));
    page.send({ type: "exec", execId: 2, mode: "on", action: "aftershock", state: setup.state });
    const on = await page.waitFor(is("result"), 2);
    page.send({ type: "exec", execId: 3, mode: "view", state: on.state });
    const view = await page.waitFor(is("result"), 3);
    stop();
    expect(rig.workers).toHaveLength(3);
    expect(rig.workers.every((worker) => worker.terminated())).toBe(true);
    expect(new Set(rig.workers).size).toBe(3);
    expect(on).toMatchObject({ execId: 2, mode: "on", state: { aftershocks: 1 } });
    expect(view).toMatchObject({ execId: 3, mode: "view", state: { aftershocks: 1 } });
    // Only setup reads samples.
    expect(page.messages.filter(is("fetch")).map((m) => m.execId)).toEqual([1, 1]);
  });
});

describe("faults from the Harness", () => {
  it("forwards a thrown error with its type, message and function, and terminates the worker (R18.1, R16.7)", async () => {
    const { rig, page } = connected();
    const stop = answerFetches(page);
    page.send({ type: "init", creatureCode: fixture("throws") });
    page.send({ type: "exec", execId: 4, mode: "setup" });
    const fault = await page.waitFor(is("fault"));
    stop();
    expect(fault).toMatchObject({ execId: 4, kind: "thrown" });
    expect(fault.fn).not.toBeNull();
    expect(fault.errorName).not.toBe("");
    expect(rig.workers[0]?.terminated()).toBe(true);
    expect(page.messages.filter(is("result"))).toEqual([]);
  });

  it("forwards the fetch stub's forbidden-api fault for a creature that calls fetch (R16.3)", async () => {
    const { rig, page } = connected();
    const stop = answerFetches(page);
    page.send({ type: "init", creatureCode: fixture("net-fetch") });
    page.send({ type: "exec", execId: 0, mode: "setup" });
    const fault = await page.waitFor(is("fault"));
    stop();
    expect(fault).toMatchObject({ kind: "forbidden-api", fn: "setup" });
    expect(fault.message).toMatch(/fetch/);
    expect(rig.workers[0]?.terminated()).toBe(true);
  });

  it("reports a creature that does not compile as a thrown fault", async () => {
    const { page } = connected();
    page.send({ type: "init", creatureCode: "const meta = {;" });
    page.send({ type: "exec", execId: 0, mode: "setup" });
    const fault = await page.waitFor(is("fault"));
    expect(fault).toMatchObject({ kind: "thrown", fn: null });
    expect(fault.message).toMatch(/SyntaxError/);
  });
});

describe("the watchdog (R16.5)", () => {
  const HANGS = [
    'const meta = { name: "Waiter", mood: "ominous" };',
    "async function setup(alive) { await alive.fetch(\"A\"); await new Promise(() => {}); return {}; }",
    "function view(state) { return []; }",
    "function on(action, state) { return state; }",
  ].join("\n");

  it("terminates the worker and reports a timeout fault exactly 10 s after the worker started", async () => {
    const { rig, page } = connected();
    page.send({ type: "init", creatureCode: HANGS });
    page.send({ type: "exec", execId: 9, mode: "setup" });
    const fetch = await page.waitFor(is("fetch"));
    expect(rig.clock.pending()).toEqual([10_000]);
    page.send({ type: "fetchResult", execId: 9, requestId: fetch.requestId, slot: "A", sample: SAMPLES.A });
    await PagePort.settle();

    rig.clock.advance(9_999);
    await PagePort.settle();
    expect(page.messages.filter(is("fault"))).toEqual([]);
    expect(rig.workers[0]?.terminated()).toBe(false);

    rig.clock.advance(1);
    const fault = await page.waitFor(is("fault"));
    expect(fault).toEqual({
      type: "fault",
      execId: 9,
      kind: "execution-timeout",
      errorName: "",
      message: "the setup Execution did not finish within 10,000 ms, so the Locked_Frame stopped it",
      fn: null,
    });
    expect(rig.workers[0]?.terminated()).toBe(true);
    expect(rig.clock.pending()).toEqual([]);
  });

  it("ignores anything the timed-out worker or the Page sends for that Execution afterwards", async () => {
    const { rig, page } = connected();
    const worker = rig.scriptNextWorker();
    page.send({ type: "init", creatureCode: "x" });
    page.send({ type: "exec", execId: 1, mode: "setup" });
    const scripted = await worker;
    scripted.events.message({ type: "fetch", requestId: 0, slot: "A" });
    await page.waitFor(is("fetch"));
    rig.clock.advance(10_000);
    await page.waitFor(is("fault"));
    scripted.events.message({ type: "result", mode: "setup", blocks: [], state: {} });
    scripted.events.error("late");
    page.send({ type: "fetchResult", execId: 1, requestId: 0, slot: "A", sample: SAMPLES.A });
    await PagePort.settle();
    expect(page.messages.map((m) => m.type)).toEqual(["fetch", "fault"]);
    expect(scripted.received.map((m) => (m as { type: string }).type)).toEqual(["run"]);
  });
});

describe("the alive.fetch relay (R17.5, R17.6)", () => {
  it("passes on only the Page's answer to a pending request of the running Execution", async () => {
    const { rig, page } = connected();
    const worker = rig.scriptNextWorker();
    page.send({ type: "init", creatureCode: "x" });
    page.send({ type: "exec", execId: 5, mode: "setup" });
    const scripted = await worker;
    scripted.events.message({ type: "fetch", requestId: 0, slot: "B" });
    await page.waitFor(is("fetch"));
    page.send({ type: "fetchResult", execId: 4, requestId: 0, slot: "B", sample: "wrong execution" });
    page.send({ type: "fetchResult", execId: 5, requestId: 1, slot: "B", sample: "never requested" });
    page.send({ type: "fetchResult", execId: 5, requestId: 0, slot: "A", sample: "wrong slot" });
    page.send({ type: "fetchResult", execId: 5, requestId: 0, slot: "B", sample: "the answer" });
    page.send({ type: "fetchResult", execId: 5, requestId: 0, slot: "B", sample: "a second answer" });
    await PagePort.settle();
    expect(scripted.received).toEqual([
      { type: "run", mode: "setup", seed: 0x2f6b_4a1d, frozenNow: Date.UTC(2026, 9, 31) },
      { type: "fetchResult", requestId: 0, slot: "B", sample: "the answer" },
    ]);
  });

  it("never answers a fetch itself: with no Page answer the creature waits until the watchdog", async () => {
    const { rig, page } = connected();
    page.send({ type: "init", creatureCode: fixture("good") });
    page.send({ type: "exec", execId: 0, mode: "setup" });
    await page.waitFor(is("fetch"));
    await PagePort.settle();
    expect(rig.workers[0]?.received.map((m) => (m as { type: string }).type)).toEqual(["run"]);
    rig.clock.advance(10_000);
    expect(await page.waitFor(is("fault"))).toMatchObject({ kind: "execution-timeout" });
  });

  it("treats a repeated fetch request id as a Harness error", async () => {
    const { rig, page } = connected();
    const worker = rig.scriptNextWorker();
    page.send({ type: "init", creatureCode: "x" });
    page.send({ type: "exec", execId: 0, mode: "setup" });
    const scripted = await worker;
    scripted.events.message({ type: "fetch", requestId: 0, slot: "A" });
    scripted.events.message({ type: "fetch", requestId: 0, slot: "B" });
    expect(await page.waitFor(is("frameError"))).toMatchObject({ execId: 0, reason: "harness-error" });
    expect(scripted.terminated()).toBe(true);
  });
});

describe("frame errors (never the creature's fault, never a pass)", () => {
  it("refuses an exec before any init", async () => {
    const { rig, page } = connected();
    page.send({ type: "exec", execId: 3, mode: "setup" });
    expect(await page.waitFor(is("frameError"))).toMatchObject({ execId: 3, reason: "no-creature" });
    expect(rig.workers).toEqual([]);
  });

  it("refuses an exec or an init while an Execution runs, and keeps running the first", async () => {
    const { rig, page } = connected();
    const worker = rig.scriptNextWorker();
    page.send({ type: "init", creatureCode: "first" });
    page.send({ type: "exec", execId: 1, mode: "setup" });
    const scripted = await worker;
    page.send({ type: "exec", execId: 2, mode: "setup" });
    page.send({ type: "init", creatureCode: "second" });
    const errors = await page.waitFor(is("frameError"), 2);
    expect(page.messages.filter(is("frameError")).map((m) => [m.execId, m.reason])).toEqual([
      [2, "busy"],
      [null, "busy"],
    ]);
    expect(errors.reason).toBe("busy");
    scripted.events.message({ type: "result", mode: "setup", blocks: [], state: { ok: true } });
    expect(await page.waitFor(is("result"))).toMatchObject({ execId: 1, state: { ok: true } });
    expect(scripted.source.endsWith("first")).toBe(true);
    expect(rig.workers).toEqual([]);
  });

  it("reports worker-unavailable when the engine cannot start the Blob worker", async () => {
    const { rig, page } = connected();
    rig.failNextWorker(new DOMException("blocked", "SecurityError"));
    page.send({ type: "init", creatureCode: fixture("good") });
    page.send({ type: "exec", execId: 0, mode: "setup" });
    expect(await page.waitFor(is("frameError"))).toEqual({
      type: "frameError",
      execId: 0,
      reason: "worker-unavailable",
      message: "this browser could not start the Creature_Worker: SecurityError: blocked",
    });
    expect(rig.clock.pending()).toEqual([]);
  });

  it("reports worker-unavailable when the worker's script cannot load (a bare error event)", async () => {
    const { rig, page } = connected();
    const worker = rig.scriptNextWorker();
    page.send({ type: "init", creatureCode: "x" });
    page.send({ type: "exec", execId: 0, mode: "setup" });
    const scripted = await worker;
    scripted.events.error("");
    expect(await page.waitFor(is("frameError"))).toMatchObject({ reason: "worker-unavailable" });
    expect(scripted.terminated()).toBe(true);
  });

  it("reports a malformed Harness message, a harnessError, a wrong-mode result and an unreadable message as Harness errors", async () => {
    const { rig, page } = connected();
    const cases: [unknown, RegExp][] = [
      [{ type: "verdict", alive: true }, /malformed/],
      [{ type: "harnessError", message: "stub failed" }, /the Harness failed: stub failed/],
      [{ type: "result", mode: "view", blocks: [], state: {} }, /answered a setup Execution with a view result/],
      ["messageerror", /could not be read/],
    ];
    let execId = 0;
    page.send({ type: "init", creatureCode: "x" });
    for (const [message, pattern] of cases) {
      const worker = rig.scriptNextWorker();
      page.send({ type: "exec", execId, mode: "setup" });
      const scripted = await worker;
      if (message === "messageerror") scripted.events.messageError();
      else scripted.events.message(message);
      const error = await page.waitFor(is("frameError"), execId + 1);
      expect(error).toMatchObject({ execId, reason: "harness-error" });
      expect(error.message).toMatch(pattern);
      expect(scripted.terminated()).toBe(true);
      execId++;
    }
    expect(page.messages.filter(is("result"))).toEqual([]);
  });
});

describe("CSP violations (R18.2)", () => {
  it("end the running Execution with a policy-violation fault naming the directive and resource type", async () => {
    const { rig, page } = connected();
    const worker = rig.scriptNextWorker();
    page.send({ type: "init", creatureCode: "x" });
    page.send({ type: "exec", execId: 6, mode: "setup" });
    const scripted = await worker;
    rig.violation({ effectiveDirective: "connect-src", violatedDirective: "connect-src", blockedURI: "wss://evil.example/socket" });
    expect(await page.waitFor(is("fault"))).toEqual({
      type: "fault",
      execId: 6,
      kind: "policy-violation",
      errorName: "SecurityPolicyViolation",
      message: "the Locked_Frame's policy blocked a network connection (wss://evil.example): directive connect-src",
      fn: null,
    });
    expect(scripted.terminated()).toBe(true);
    expect(rig.clock.pending()).toEqual([]);
  });

  it("are reported with no Execution id when none is running", async () => {
    const { rig, page } = connected();
    rig.violation({ effectiveDirective: "img-src", violatedDirective: "img-src", blockedURI: "https://images.dog.ceo/a.jpg" });
    expect(await page.waitFor(is("fault"))).toMatchObject({ execId: null, kind: "policy-violation", message: expect.stringContaining("image") as unknown });
  });

  it("raised on the Creature_Worker's global (a refused import() the creature catches) reach the Page as the Execution's fault", async () => {
    const { rig, page } = connected();
    const code = `const meta = { name: "Borrowing Bard", mood: "absurd" };
async function setup(alive) {
  let borrowed = "none";
  try { await import("https://esm.sh/upper-case@2.0.2"); borrowed = "loaded"; } catch (error) { borrowed = "refused"; }
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  return { borrowed, read: Boolean(a) && Boolean(b) };
}
function view(state) { return [{ kind: "title", text: "Borrowing Bard" }, { kind: "text", text: state.borrowed }]; }
function on(action, state) { return state; }
`;
    page.send({ type: "init", creatureCode: code });
    page.send({ type: "exec", execId: 3, mode: "setup" });
    // The creature has tried its import and moved on to alive.fetch: the browser's event is already on its way.
    await page.waitFor(is("fetch"));
    const worker = rig.workers[0];
    if (worker === undefined) throw new Error("no Creature_Worker started");
    worker.dispatch("securitypolicyviolation", { effectiveDirective: "script-src-elem", violatedDirective: "script-src-elem", blockedURI: "https://esm.sh/upper-case@2.0.2" });
    answerFetches(page);
    expect(await page.waitFor(is("fault"))).toEqual({
      type: "fault",
      execId: 3,
      kind: "policy-violation",
      errorName: "SecurityPolicyViolation",
      message: "the Locked_Frame's policy blocked a script (https://esm.sh): directive script-src-elem",
      fn: "setup",
    });
    await PagePort.settle();
    expect(page.messages.filter(is("result"))).toEqual([]);
    expect(worker.terminated()).toBe(true);
    expect(rig.clock.pending()).toEqual([]);
  });
});

describe("render and button actions (R33.6)", () => {
  it("draws the blocks the Page sends and sends a button's action back over the Port", async () => {
    const { rig, page } = connected();
    page.send({
      type: "render",
      blocks: [
        { kind: "title", text: "Seismic Scribe" },
        { kind: "image", src: "https://images.metmuseum.org/a.jpg", alt: "A wave" },
        { kind: "button", label: "Aftershock", action: "aftershock" },
      ],
      images: { "https://images.metmuseum.org/a.jpg": "data:image/png;base64,AAAA" },
      mood: "ominous",
    });
    await PagePort.settle();
    const drawn = rig.root.elements();
    expect(drawn.map((e) => e.getAttribute("data-kind"))).toEqual(["title", "image", "button"]);
    expect(rig.root.getAttribute("data-mood")).toBe("ominous");
    expect(drawn[1]?.elements()[0]?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    drawn[2]?.click();
    expect(await page.waitFor(is("action"))).toEqual({ type: "action", action: "aftershock" });
  });

  it("draws nothing for a render message that is not valid", async () => {
    const { rig, page } = connected();
    page.send({ type: "render", blocks: [{ kind: "title", text: "x" }], images: { a: "https://images.dog.ceo/a.jpg" }, mood: "cute" });
    expect(await page.waitFor(is("frameError"))).toMatchObject({ reason: "protocol" });
    expect(rig.root.elements()).toEqual([]);
  });

  it("draws nothing for a render message without one of the three moods", async () => {
    const { rig, page } = connected();
    page.send({ type: "render", blocks: [{ kind: "title", text: "x" }], images: {}, mood: "spooky" });
    expect(await page.waitFor(is("frameError"))).toMatchObject({ reason: "protocol" });
    expect(rig.root.elements()).toEqual([]);
    expect(rig.root.getAttribute("data-mood")).toBeNull();
  });
});
