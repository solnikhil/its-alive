// The run session (task 23.1; R22.1-R22.9, R23.1-R23.3, R31.7, R32.3-R32.5,
// R40.3): the Run_Controller's host, driven end to end. The Server's HTTP
// contract is played at the fetch boundary (testing/lab-server.ts), with
// generations in OpenRouter's stream format from the shared stream fixture;
// every Execution, the verdict and the replay run through the real frame
// host, frame runtime and Harness (testing/in-process-frame.ts), and the
// controller, Stream_Splitter, Parse_Check and Verdict_Engine are the real
// ones.

import { afterEach, describe, expect, it } from "vitest";
import { formatGenerationText, type JsonValue, type RunResponse } from "@its-alive/shared";
import type { InProcessFrame } from "../testing/in-process-frame.ts";
import { openInProcessFrame, settle } from "../testing/in-process-frame.ts";
import type { GenerateScript, LabServerOptions } from "../testing/lab-server.ts";
import { LabServer } from "../testing/lab-server.ts";
import { SAMPLE_A, SAMPLE_B, SECOND_A, SECOND_B, fixture } from "../testing/run-facts.ts";
import type { DecodedImage, MediaDependencies } from "./frame-host-media.ts";
import type { CreatureSurface } from "./player.ts";
import { CANNOT_WAKE_UP, PUBLISH_ATTEMPTS, PUBLISH_RETRY_DELAY_MS, createRunSession, type RunSession } from "./session.ts";

const REQUIREMENTS = "WHEN the creature wakes THE SYSTEM SHALL show the latest earthquake beside a poem.";
const DESIGN = "The state holds the magnitude, the place, the poem and the verse.";

function generation(code: string): string {
  return formatGenerationText({ requirements: REQUIREMENTS, design: DESIGN, code });
}

const stream = (code: string): GenerateScript => ({ kind: "stream", text: generation(code) });

function runResponse(overrides: { b?: RunResponse["inputs"][1] } = {}): RunResponse {
  return {
    runId: "run_session_1",
    inputs: [
      {
        record: { entryId: "usgs-earthquakes", source: "live", sample: SAMPLE_A, fetchedAt: "2026-12-01T09:30:00.000Z" },
        secondSample: SECOND_A,
        creditLine: { text: "Earthquake data: U.S. Geological Survey (public domain)." },
      },
      overrides.b ?? {
        record: { entryId: "poetrydb", source: "fossil", sample: SAMPLE_B, fetchedAt: "2026-11-20T08:00:00.000Z", errorText: "timed out after 4 s" },
        secondSample: SECOND_B,
        creditLine: { text: "Poems: PoetryDB." },
      },
    ],
  };
}

const NO_MEDIA: MediaDependencies<DecodedImage> = {
  fetch: () => Promise.reject(new Error("this creature shows no image")),
  decode: () => Promise.reject(new Error("no image")),
  createCanvas: () => {
    throw new Error("no image");
  },
};

interface Lab {
  readonly frame: InProcessFrame;
  readonly server: LabServer;
  readonly session: RunSession;
}

const labs: Lab[] = [];
afterEach(() => {
  for (const lab of labs.splice(0)) {
    lab.session.dispose();
    lab.frame.close();
  }
});

async function lab(options: Partial<LabServerOptions> & Pick<LabServerOptions, "generate">, surface?: (frame: InProcessFrame) => CreatureSurface): Promise<Lab> {
  const frame = await openInProcessFrame();
  const server = new LabServer({ run: runResponse(), ...options });
  const session = createRunSession({
    fetch: server.fetch,
    frame: surface === undefined ? frame.host : surface(frame),
    media: NO_MEDIA,
    clock: { now: () => frame.clock.now, setTimer: frame.clock.setTimer, clearTimer: frame.clock.clearTimer },
  });
  const created = { frame, server, session };
  labs.push(created);
  return created;
}

async function runToEnd(options: Partial<LabServerOptions> & Pick<LabServerOptions, "generate">): Promise<Lab> {
  const created = await lab(options);
  created.session.start({ a: "usgs-earthquakes", b: "poetrydb" });
  await created.session.settled();
  return created;
}

function buttons(frame: InProcessFrame): ReturnType<InProcessFrame["root"]["descendants"]> {
  return frame.root.descendants().filter((element) => element.tagName === "button");
}

describe("an ALIVE Run (R21.2, R26.1, R31.7, R32.3)", () => {
  it("posts the two ids, streams the panels, passes checks 1-6, publishes the Result and draws the creature", async () => {
    const { session, server, frame } = await runToEnd({ generate: [stream(fixture("good"))] });
    const snapshot = session.snapshot();
    expect(snapshot.controller).toMatchObject({ status: "alive", runId: "run_session_1", attempt: 0, publish: "published" });
    expect(server.bodies("/api/run")).toEqual([{ a: "usgs-earthquakes", b: "poetrydb" }]);
    expect(server.bodies("/api/generate")).toEqual([{ runId: "run_session_1", attempt: 0 }]);
    const [published] = server.bodies("/api/publish") as { expectedResult: JsonValue[] }[];
    expect(published).toMatchObject({ runId: "run_session_1", attempt: 0, state: "alive" });
    expect(published?.expectedResult).toHaveLength(3);
    // The three panels hold the three sections, exactly; no panel is active after @@END@@.
    expect(snapshot.panels).toEqual({ requirements: REQUIREMENTS, design: DESIGN, code: fixture("good"), active: null, label: null });
    expect(snapshot.repairs).toEqual([]);
    // Each input's source, as it arrived (R32.5).
    expect(snapshot.inputs.map((input) => [input.slot, input.name, input.source, input.errorText])).toEqual([
      ["A", "USGS Earthquakes", "live", null],
      ["B", "PoetryDB", "fossil", "timed out after 4 s"],
    ]);
    expect(snapshot.frame).toEqual({ status: "ok" });
    expect(snapshot.player).toEqual({ status: "idle" });
    await settle();
    expect(buttons(frame).map((button) => button.textContent)).toEqual(["Next verse", "Aftershock"]);
  });

  it("runs a button press after ALIVE as a new on Execution, with no Server request (R30.7)", async () => {
    const { session, server, frame } = await runToEnd({ generate: [stream(fixture("good"))] });
    await settle();
    const workers = frame.workers.length;
    const requests = server.requests.length;
    buttons(frame)[1]?.click();
    await settle();
    await session.settled();
    await settle();
    expect(frame.workers).toHaveLength(workers + 1);
    expect(server.requests).toHaveLength(requests);
    expect(frame.root.textContent).toContain("Magnitude");
    expect(session.snapshot().player).toEqual({ status: "idle" });
  });

  it("reports a publish the Server refused, with the Server's words", async () => {
    const { session } = await runToEnd({ generate: [stream(fixture("good"))], publish: { refuse: "claim-mismatch", reason: "attempt-not-made" } });
    expect(session.snapshot().controller).toMatchObject({ status: "alive", publish: "refused" });
    expect(session.snapshot().publishText).toBe(
      "The lab's Server answered 409 claim-mismatch (attempt-not-made): The claimed final state contradicts the Server's own records for that Run.",
    );
  });
});

describe("a publish that reaches the Server before its copy of the stream is stored", () => {
  const STORING = { refuse: "no-generation-text", reason: "in-progress" } as const;

  /** Lets the Run go on until the Server has had `count` publishes, then lets that answer be read. */
  async function publishes(created: Lab, count: number): Promise<void> {
    // The Executions take real time in the in-process frame; poll for up to 10 s.
    for (let i = 0; i < 2_000 && created.server.bodies("/api/publish").length < count; i++) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5);
      });
    }
    await settle();
    expect(created.server.bodies("/api/publish")).toHaveLength(count);
  }

  it("sends the same request again after the delay and files it, showing no failure while it waits", async () => {
    const created = await lab({ generate: [stream(fixture("good"))], publish: [STORING, STORING, { accept: true }] });
    created.session.start({ a: "usgs-earthquakes", b: "poetrydb" });
    await publishes(created, 1);
    expect(created.session.snapshot().controller).toMatchObject({ status: "alive", publish: "sending" });
    expect(created.session.snapshot().publishText).toBeNull();
    // Nothing is sent before the delay has passed.
    created.frame.clock.advance(PUBLISH_RETRY_DELAY_MS - 1);
    await settle();
    expect(created.server.bodies("/api/publish")).toHaveLength(1);
    created.frame.clock.advance(1);
    await publishes(created, 2);
    expect(created.session.snapshot()).toMatchObject({ controller: { publish: "sending" }, publishText: null });
    created.frame.clock.advance(PUBLISH_RETRY_DELAY_MS);
    await publishes(created, 3);
    await created.session.settled();
    expect(created.session.snapshot()).toMatchObject({ controller: { status: "alive", publish: "published" }, publishText: null });
    const [first, ...again] = created.server.bodies("/api/publish");
    expect(first).toMatchObject({ runId: "run_session_1", attempt: 0, state: "alive" });
    expect(again).toEqual([first, first]);
  });

  it("reports the refusal after the last of 8 requests when the copy is never stored", async () => {
    expect(PUBLISH_ATTEMPTS).toBe(8);
    const created = await lab({ generate: [stream(fixture("good"))], publish: STORING });
    created.session.start({ a: "usgs-earthquakes", b: "poetrydb" });
    for (let count = 1; count < PUBLISH_ATTEMPTS; count++) {
      await publishes(created, count);
      expect(created.session.snapshot()).toMatchObject({ controller: { publish: "sending" }, publishText: null });
      created.frame.clock.advance(PUBLISH_RETRY_DELAY_MS);
    }
    await publishes(created, PUBLISH_ATTEMPTS);
    await created.session.settled();
    expect(created.session.snapshot().controller).toMatchObject({ status: "alive", publish: "refused" });
    expect(created.session.snapshot().publishText).toBe("The lab's Server answered 409 no-generation-text (in-progress): The Server holds no complete Generation_Text for that Run and Attempt.");
    created.frame.clock.advance(60_000);
    await settle();
    expect(created.server.bodies("/api/publish")).toHaveLength(8);
  });

  it("does not ask again for no-generation-text with another reason", async () => {
    const { session, server } = await runToEnd({ generate: [stream(fixture("good"))], publish: { refuse: "no-generation-text", reason: "failed" } });
    expect(server.bodies("/api/publish")).toHaveLength(1);
    expect(session.snapshot().controller).toMatchObject({ status: "alive", publish: "refused" });
    expect(session.snapshot().publishText).toMatch(/^The lab's Server answered 409 no-generation-text \(failed\): /);
  });

  it("does not ask again for already-published", async () => {
    const { session, server } = await runToEnd({ generate: [stream(fixture("good"))], publish: { refuse: "already-published" } });
    expect(server.bodies("/api/publish")).toHaveLength(1);
    expect(session.snapshot().controller).toMatchObject({ status: "alive", publish: "refused" });
    expect(session.snapshot().publishText).toBe("The lab's Server answered 409 already-published: That Run was already published.");
  });

  it("sends nothing more once the session is disposed during the wait", async () => {
    const created = await lab({ generate: [stream(fixture("good"))], publish: [STORING, { accept: true }] });
    created.session.start({ a: "usgs-earthquakes", b: "poetrydb" });
    await publishes(created, 1);
    created.session.dispose();
    const before = created.session.snapshot();
    expect(before).toMatchObject({ controller: { status: "alive", publish: "sending" }, publishText: null });
    created.frame.clock.advance(60_000);
    await created.session.settled();
    await settle();
    expect(created.server.bodies("/api/publish")).toHaveLength(1);
    expect(created.session.snapshot()).toBe(before);
  });
});

describe("repairs and burials (R22)", () => {
  it("repairs a check failure twice, relabels the panels, then buries at check with the failed check", async () => {
    const { session, server } = await runToEnd({ generate: [stream(fixture("dead-button")), stream(fixture("dead-button")), stream(fixture("dead-button"))] });
    const generates = server.bodies("/api/generate") as { attempt: number; repair?: { kind: string; check: number; errorText: string } }[];
    expect(generates.map((body) => [body.attempt, body.repair?.kind, body.repair?.check])).toEqual([
      [0, undefined, undefined],
      [1, "check", 4],
      [2, "check", 4],
    ]);
    expect(generates[1]?.repair?.errorText).toMatch(/^pressing button 1/);
    const snapshot = session.snapshot();
    expect(snapshot.panels.label).toBe("Repair 2: button does something");
    expect(snapshot.repairs).toEqual([
      { attempt: 1, kind: "check", check: 4, label: "Repair 1: button does something" },
      { attempt: 2, kind: "check", check: 4, label: "Repair 2: button does something" },
    ]);
    expect(snapshot.controller).toMatchObject({ status: "buried", attempt: 2, stage: "check", check: { number: 4, name: "button does something" }, errorType: "check-failed", publish: "published" });
    expect(server.bodies("/api/publish")).toEqual([{ runId: "run_session_1", attempt: 2, state: "buried", stage: "check", errorType: "check-failed", check: 4 }]);
    expect(snapshot.player).toBeNull();
  });

  it("lives on a repair: a broken first Attempt, then a good one", async () => {
    const { session, server } = await runToEnd({ generate: [stream(fixture("throws")), stream(fixture("good"))] });
    expect(session.snapshot().controller).toMatchObject({ status: "alive", attempt: 1 });
    const generates = server.bodies("/api/generate") as { repair?: { kind: string; check: number } }[];
    expect(generates[1]?.repair).toMatchObject({ kind: "check", check: 5 });
    expect(session.snapshot().panels).toMatchObject({ label: "Repair 1: no faults", code: fixture("good") });
    expect(session.snapshot().repairs).toEqual([{ attempt: 1, kind: "check", check: 5, label: "Repair 1: no faults" }]);
  });

  it("repairs a format failure (a missing Marker_Line) as kind format", async () => {
    const broken = generation(fixture("good")).replace(/@@END@@\s*$/, "");
    const { session, server } = await runToEnd({ generate: [{ kind: "stream", text: broken }, stream(fixture("good"))] });
    const generates = server.bodies("/api/generate") as { repair?: { kind: string; errorText: string } }[];
    expect(generates[1]?.repair).toEqual({ kind: "format", errorText: expect.stringMatching(/@@END@@/) as unknown });
    expect(session.snapshot().controller).toMatchObject({ status: "alive", attempt: 1 });
    expect(session.snapshot().repairs).toEqual([{ attempt: 1, kind: "format", check: null, label: "Repair 1: format" }]);
  });

  it("repairs a Parse_Check failure as kind parse", async () => {
    const { server, session } = await runToEnd({ generate: [stream(fixture("net-fetch")), stream(fixture("good"))] });
    const generates = server.bodies("/api/generate") as { repair?: { kind: string; errorText: string } }[];
    expect(generates[1]?.repair).toMatchObject({ kind: "parse", errorText: expect.stringMatching(/forbidden-global/) as unknown });
    expect(session.snapshot().repairs).toEqual([{ attempt: 1, kind: "parse", check: null, label: "Repair 1: parse check" }]);
  });

  it("buries at fetch with no model call when an input is missing (R22.6)", async () => {
    const b = { record: { entryId: "numbers-api", source: "failed" as const, attemptedAt: "2026-12-01T09:30:00.000Z", errorText: "certificate has expired" }, secondSample: null, creditLine: { text: "Numbers: Numbers API." } };
    const { session, server } = await runToEnd({ run: runResponse({ b }), generate: [] });
    expect(server.bodies("/api/generate")).toEqual([]);
    expect(session.snapshot().controller).toMatchObject({ status: "buried", stage: "fetch", errorType: "fetch-failed", errorText: "B (numbers-api): certificate has expired" });
    expect(server.bodies("/api/publish")).toEqual([{ runId: "run_session_1", attempt: 0, state: "buried", stage: "fetch", errorType: "fetch-failed" }]);
    expect(session.snapshot().inputs[1]).toMatchObject({ source: "failed", errorText: "certificate has expired" });
  });

  it("buries at repair with out-of-quota when the quota refuses the repair (R22.8)", async () => {
    const { session } = await runToEnd({ generate: [stream(fixture("dead-button")), { kind: "refuse", code: "quota-exceeded", reason: "visitor-limit" }] });
    expect(session.snapshot().controller).toMatchObject({ status: "buried", attempt: 1, stage: "repair", errorType: "out-of-quota", errorText: expect.stringMatching(/429 quota-exceeded \(visitor-limit\)/) as unknown });
  });

  it("buries at generate on a mid-stream OpenRouter error, with no repair (R22.7)", async () => {
    const { session, server } = await runToEnd({ generate: [{ kind: "stream-error", textBefore: "@@REQUIREMENTS@@\nWHEN", code: 502, message: "Provider returned error" }] });
    expect(session.snapshot().controller).toMatchObject({ status: "buried", stage: "generate", errorType: "provider-error" });
    expect(server.bodies("/api/generate")).toHaveLength(1);
  });

  it("buries at generate with generation-timeout when the Server reports a timed-out model call", async () => {
    const { session } = await runToEnd({ generate: [{ kind: "refuse", code: "generation-failed", reason: "total-timeout" }] });
    expect(session.snapshot().controller).toMatchObject({ status: "buried", stage: "generate", errorType: "generation-timeout" });
  });

  it("buries with lost-connection when a request gets no answer (R40.3)", async () => {
    const { session } = await runToEnd({ generate: [{ kind: "no-answer" }] });
    expect(session.snapshot().controller).toMatchObject({ status: "buried", stage: "generate", errorType: "lost-connection" });
  });

  it("ends with no Run and no publish when the Server refuses to create one", async () => {
    const { session, server } = await runToEnd({ run: { refuse: "write-limit-reached" }, generate: [] });
    expect(session.snapshot().controller).toMatchObject({ status: "buried", runId: null, stage: "fetch", errorType: "out-of-quota", publish: "none" });
    expect(server.bodies("/api/publish")).toEqual([]);
  });
});

describe("the 300 s deadline (R23.2, R23.3)", () => {
  it("buries a Run whose stream never ends at its Stage with ran-out-of-time, and stops the stream", async () => {
    const { session, frame, server } = await lab({ generate: [{ kind: "hang" }] });
    session.start({ a: "usgs-earthquakes", b: "poetrydb" });
    await settle(40);
    expect(session.snapshot().controller).toMatchObject({ status: "active", stage: "generate" });
    frame.clock.advance(300_000);
    await session.settled();
    expect(session.snapshot().controller).toMatchObject({ status: "buried", stage: "generate", errorType: "ran-out-of-time", endedAt: 300_000, publish: "published" });
    expect(server.bodies("/api/publish")).toEqual([{ runId: "run_session_1", attempt: 0, state: "buried", stage: "generate", errorType: "ran-out-of-time" }]);
  });
});

describe("a frame that cannot run the creature (design departure 5)", () => {
  it("ends without a verdict or a publish and says so outside the frame", async () => {
    // A surface that never sends the Creature_Code: the real frame answers frameError no-creature.
    const created = await lab({ generate: [stream(fixture("good"))] }, (frame) => ({
      init: () => undefined,
      execute: (request, samples) => frame.host.execute(request, samples),
      render: (blocks, images, mood) => {
        frame.host.render(blocks, images, mood);
      },
      onAction: (listener) => frame.host.onAction(listener),
    }));
    created.session.start({ a: "usgs-earthquakes", b: "poetrydb" });
    await created.session.settled();
    const snapshot = created.session.snapshot();
    expect(snapshot.frame).toEqual({ status: "unavailable", message: expect.stringMatching(new RegExp(`^${CANNOT_WAKE_UP.replace(/[.']/g, "\\$&")} \\(no-creature: `)) as unknown });
    expect(snapshot.controller).toMatchObject({ status: "active", stage: "run" });
    expect(created.server.bodies("/api/publish")).toEqual([]);
    // The deadline was cleared: nothing happens at 300 s.
    created.frame.clock.advance(300_000);
    await created.session.settled();
    expect(created.session.snapshot().controller).toMatchObject({ status: "active" });
  });
});

describe("the session's own rules", () => {
  it("starts once", async () => {
    const created = await lab({ generate: [stream(fixture("good"))] });
    created.session.start({ a: "usgs-earthquakes", b: "poetrydb" });
    created.session.start({ a: "dog-ceo", b: "cat-facts" });
    await created.session.settled();
    expect(created.server.bodies("/api/run")).toEqual([{ a: "usgs-earthquakes", b: "poetrydb" }]);
  });

  it("tells subscribers about every change and stops after dispose", async () => {
    const created = await lab({ generate: [stream(fixture("good"))] });
    let changes = 0;
    const unsubscribe = created.session.subscribe(() => {
      changes++;
    });
    created.session.start({ a: "usgs-earthquakes", b: "poetrydb" });
    await created.session.settled();
    expect(changes).toBeGreaterThan(5);
    unsubscribe();
    created.session.dispose();
    expect(created.session.snapshot().player).toEqual({ status: "stopped" });
    const after = created.session.snapshot();
    created.session.start({ a: "dog-ceo", b: "cat-facts" });
    await created.session.settled();
    expect(created.session.snapshot()).toBe(after);
    expect(created.server.bodies("/api/run")).toHaveLength(1);
  });
});
