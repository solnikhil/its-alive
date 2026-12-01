// Replay from a Bundle (task 22.5; R30.2-R30.5, R30.7) and the Node replay
// determinism test that accompanies Property 10 (task 22.6).
//
// Bundles are made the way the product makes them: a creature runs live
// through the Verdict_Engine, and its Bundle is serialised with the shared
// bundle code. Every replay runs through the real frame host, frame runtime
// and Harness in Node (testing/in-process-frame.ts).

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { serialiseBundle, type Bundle } from "@its-alive/shared";
import { TEMPLATE_EXAMPLES, TEMPLATE_TEXT, templateCreature, templateFacts, templateParams } from "../testing/creature-templates.ts";
import type { InProcessFrame } from "../testing/in-process-frame.ts";
import { openInProcessFrame, settle } from "../testing/in-process-frame.ts";
import { ATTEMPT_TEXT, fixture, liveFacts } from "../testing/run-facts.ts";
import { evaluateAttempt, type LiveRunFacts } from "../verdict/engine.ts";
import type { DecodedImage, MediaDependencies, ScalingCanvas } from "./frame-host-media.ts";
import { startCreaturePlayer } from "./player.ts";
import { FailedToReplayBadge } from "./replay-badge.tsx";
import { FAILED_TO_REPLAY, bundleImageRequestPath, bundleRequestPath, loadBundle, loadBundleImages, replayBundle, replayStoredCreature } from "./replay.ts";

const frames: InProcessFrame[] = [];
afterEach(() => {
  for (const frame of frames.splice(0)) frame.close();
});

async function open(): Promise<InProcessFrame> {
  const frame = await openInProcessFrame();
  frames.push(frame);
  return frame;
}

/** The Bundle of a creature that passed checks 1-6 live, as the Server would store it. */
async function aliveBundle(code: string, facts: LiveRunFacts = liveFacts(), text = ATTEMPT_TEXT): Promise<Bundle> {
  const frame = await open();
  const evaluation = await evaluateAttempt(frame.host, code, facts, text);
  if (evaluation.stage !== "check" || !evaluation.verdict.alive || evaluation.bundle === null) throw new Error(`the creature must be ALIVE: ${JSON.stringify(evaluation)}`);
  return evaluation.bundle;
}

function response(body: BodyInit | null, init: ResponseInit = {}): Response {
  return new Response(body, init);
}

describe("the Server contract (R30.3)", () => {
  it("names one Bundle request and one request per stored image, percent-encoded", () => {
    expect(bundleRequestPath("run_A-1")).toBe("/api/bundle?runId=run_A-1");
    expect(bundleImageRequestPath("run_1", "https://images.dog.ceo/a b.jpg?x=1&y=2")).toBe(
      "/api/bundle/image?runId=run_1&key=https%3A%2F%2Fimages.dog.ceo%2Fa%20b.jpg%3Fx%3D1%26y%3D2",
    );
  });
});

describe("loadBundle", () => {
  it("makes one same-origin GET and loads the Bundle with the shared loader", async () => {
    const bundle = await aliveBundle(fixture("good"));
    const requests: { path: string; init: RequestInit }[] = [];
    const load = await loadBundle("run_engine_test_1", (path, init) => {
      requests.push({ path, init });
      return Promise.resolve(response(serialiseBundle(bundle), { headers: { "Content-Type": "application/json" } }));
    });
    expect(load).toEqual({ ok: true, bundle });
    expect(requests).toEqual([{ path: "/api/bundle?runId=run_engine_test_1", init: { method: "GET", credentials: "same-origin", cache: "no-store" } }]);
  });

  it("reports an error status, a network failure, a malformed Bundle and an unknown schema version without throwing", async () => {
    const bundle = await aliveBundle(fixture("good"));
    expect(await loadBundle("r1", () => Promise.resolve(response("{}", { status: 404 })))).toEqual({ ok: false, reason: "http", detail: "the Server answered 404 for /api/bundle?runId=r1" });
    expect(await loadBundle("r1", () => Promise.reject(new TypeError("Failed to fetch")))).toEqual({ ok: false, reason: "network", detail: "Failed to fetch" });
    expect(await loadBundle("r1", () => Promise.resolve(response("not json")))).toEqual({ ok: false, reason: "format", detail: "$ is not JSON text" });
    const later = serialiseBundle(bundle).replace('"schema":1', '"schema":2');
    expect(await loadBundle("r1", () => Promise.resolve(response(later)))).toMatchObject({ ok: false, reason: "schema", detail: expect.stringMatching(/version 2 is not supported/) as unknown });
  });
});

// ---------------------------------------------------------------------------
// Images

class Bitmap implements DecodedImage {
  readonly width = 800;
  readonly height = 600;
  close(): void {
    // nothing to free in a test bitmap
  }
}

function canvas(): ScalingCanvas<Bitmap> {
  return { width: 0, height: 0, getContext: () => ({ drawImage: () => undefined }), toDataURL: () => "data:image/png;base64,iVBORw0KGgo=" };
}

/** Media dependencies over a request log; every request is answered by `answer`. */
function media(log: string[], answer: (path: string) => Response): MediaDependencies<Bitmap> {
  return {
    fetch: (path) => {
      log.push(path);
      return Promise.resolve(answer(path));
    },
    decode: () => Promise.resolve(new Bitmap()),
    createCanvas: canvas,
  };
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("loadBundleImages (R30.3, R12.5)", () => {
  it("asks the Bundle_Store once per stored image, by its bytesKey, and keys the data: URL by the Block src", async () => {
    const params = TEMPLATE_EXAMPLES[1];
    if (params === undefined) throw new Error("template 1 is missing");
    const bundle = await aliveBundle(templateCreature(params), templateFacts(params), TEMPLATE_TEXT);
    expect(bundle.images).toEqual([{ src: "https://images.example.org/photo/7.png", bytesKey: "https://images.example.org/photo/7.png" }]);
    const log: string[] = [];
    const images = await loadBundleImages(bundle, media(log, () => response(PNG_BYTES, { headers: { "Content-Type": "image/png" } })));
    expect(log).toEqual(["/api/bundle/image?runId=tpl_random_2&key=https%3A%2F%2Fimages.example.org%2Fphoto%2F7.png"]);
    expect(images).toEqual({ images: { "https://images.example.org/photo/7.png": "data:image/png;base64,iVBORw0KGgo=" }, failures: [] });
  });
});

// ---------------------------------------------------------------------------
// Replaying

describe("replayBundle (R30.4, R30.5)", () => {
  it("replays a good creature's Bundle to its expected Result from the Bundle alone", async () => {
    const bundle = await aliveBundle(fixture("good"));
    const frame = await open();
    const replayed = await replayBundle(frame.host, bundle);
    expect(replayed).toMatchObject({ status: "replayed", result: bundle.expectedResult, view: bundle.expectedResult[0] });
    // One setup and one on per button, reading only the Bundle's samples through the Fetch_Log.
    expect(frame.workers).toHaveLength(3);
    expect(frame.host.fetchLog.entries().map((entry) => [entry.execId, entry.slot])).toEqual([
      [0, "A"],
      [0, "B"],
    ]);
  });

  it("is failed-to-replay when the code shows something else, naming the first difference", async () => {
    const bundle = await aliveBundle(fixture("good"));
    const frame = await open();
    const replayed = await replayBundle(frame.host, { ...bundle, creatureCode: bundle.creatureCode.replace('", shaken"', '", stirred"') });
    expect(replayed).toMatchObject({ status: "failed-to-replay", failure: { check: { number: 6, name: "replays" }, errorText: expect.stringMatching(/differed from the live run/) as unknown } });
  });

  it("is failed-to-replay on a fault, and stops at it", async () => {
    const bundle = await aliveBundle(fixture("good"));
    const frame = await open();
    const replayed = await replayBundle(frame.host, { ...bundle, creatureCode: fixture("throws") });
    expect(replayed).toMatchObject({ status: "failed-to-replay", failure: { check: { number: 6 }, errorType: "thrown" } });
    expect(frame.workers).toHaveLength(1);
  });

  it("is failed-to-replay when the replay needs more than 10 s", async () => {
    const bundle = await aliveBundle(fixture("good"));
    const frame = await open();
    const hang = bundle.creatureCode.replace("async function setup(alive) {", "async function setup(alive) {\n  await new Promise(() => {});");
    const pending = replayBundle(frame.host, { ...bundle, creatureCode: hang });
    await settle();
    frame.clock.advance(10_000);
    expect(await pending).toMatchObject({ status: "failed-to-replay", failure: { errorType: "execution-timeout" } });
  });

  it("returns a frame error, never a pass, when the frame cannot run the replay", async () => {
    const bundle = await aliveBundle(fixture("good"));
    const frame = await open();
    const replayed = await replayBundle({ init: () => undefined, execute: (request, samples) => frame.host.execute(request, samples) }, bundle);
    expect(replayed).toMatchObject({ status: "frame-error", reason: "no-creature" });
  });
});

describe("replay determinism in Node (companion to Property 10)", () => {
  it("every generated template creature is ALIVE in Node and replays to its expected Result (the generator Property 10 draws from)", async () => {
    const frame = await open();
    await fc.assert(
      fc.asyncProperty(templateParams, async (params) => {
        const evaluation = await evaluateAttempt(frame.host, templateCreature(params), templateFacts(params), TEMPLATE_TEXT);
        expect(evaluation).toMatchObject({ stage: "check", verdict: { alive: true } });
        if (evaluation.stage !== "check" || evaluation.bundle === null) return;
        const text = serialiseBundle(evaluation.bundle);
        const load = await loadBundle(params.runId, () => Promise.resolve(response(text)));
        if (!load.ok) throw new Error(load.detail);
        expect(await replayBundle(frame.host, load.bundle)).toMatchObject({ status: "replayed", result: evaluation.bundle.expectedResult });
      }),
      { numRuns: 100 },
    );
  }, 120_000);

  it.each(TEMPLATE_EXAMPLES.map((params) => [params.runId, params] as const))("%s replays to its expected Result twice, in two fresh frames", async (_id, params) => {
    const bundle = await aliveBundle(templateCreature(params), templateFacts(params), TEMPLATE_TEXT);
    const text = serialiseBundle(bundle);
    const outcomes = [];
    for (let i = 0; i < 2; i++) {
      const frame = await open();
      const load = await loadBundle(bundle.runId, () => Promise.resolve(response(text)));
      if (!load.ok) throw new Error(load.detail);
      outcomes.push(await replayBundle(frame.host, load.bundle));
    }
    const [first, second] = outcomes;
    expect(first).toMatchObject({ status: "replayed", result: bundle.expectedResult });
    expect(second).toEqual(first);
  });
});

// ---------------------------------------------------------------------------
// The whole stored replay

/** A Server that answers the Bundle and its image bytes, and records every request. */
function store(bundle: Bundle | null, log: string[]): { fetch: (path: string) => Promise<Response>; media: MediaDependencies<Bitmap> } {
  const answer = (path: string): Response => {
    if (bundle === null) return response("{}", { status: 404 });
    if (path === bundleRequestPath(bundle.runId)) return response(serialiseBundle(bundle), { headers: { "Content-Type": "application/json" } });
    if (bundle.images.some((image) => path === bundleImageRequestPath(bundle.runId, image.bytesKey))) return response(PNG_BYTES, { headers: { "Content-Type": "image/png" } });
    return response("{}", { status: 404 });
  };
  return {
    fetch: (path) => {
      log.push(path);
      return Promise.resolve(answer(path));
    },
    media: media(log, answer),
  };
}

function buttons(frame: InProcessFrame): ReturnType<InProcessFrame["root"]["descendants"]> {
  return frame.root.descendants().filter((element) => element.tagName === "button");
}

describe("replayStoredCreature (R30.2, R30.3, R30.7)", () => {
  it("loads only the Bundle and its image bytes, draws the creature, and runs each button press in a new Execution", async () => {
    const params = TEMPLATE_EXAMPLES[1];
    if (params === undefined) throw new Error("template 1 is missing");
    const bundle = await aliveBundle(templateCreature(params), templateFacts(params), TEMPLATE_TEXT);
    const log: string[] = [];
    const server = store(bundle, log);
    const frame = await open();
    const replay = await replayStoredCreature(bundle.runId, { fetch: server.fetch, media: server.media, surface: frame.host });
    expect(replay.status).toBe("replayed");
    if (replay.status !== "replayed") return;
    expect(log).toEqual([bundleRequestPath(bundle.runId), bundleImageRequestPath(bundle.runId, "https://images.example.org/photo/7.png")]);
    await settle();
    // The frame drew the first view: the image from its data: URL, three buttons.
    expect(frame.root.descendants().find((element) => element.tagName === "img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(buttons(frame)).toHaveLength(3);
    const before = frame.workers.length;

    buttons(frame)[1]?.click();
    await settle();
    await replay.player.idle();
    await settle();
    expect(frame.workers).toHaveLength(before + 1);
    expect(replay.player.presses()).toBe(1);
    expect(replay.player.status()).toEqual({ status: "idle" });
    expect(frame.root.textContent).toContain("pressed 2");
    // A second press runs from the new state, again in a new Execution.
    buttons(frame)[0]?.click();
    await settle();
    await replay.player.idle();
    await settle();
    expect(frame.root.textContent).toContain("pressed 3");
    expect(frame.workers).toHaveLength(before + 2);
    // Still only the Bundle and image requests: presses make none (R30.3).
    expect(log).toHaveLength(2);
    replay.player.stop();
  });

  it("is failed-to-replay for a Bundle whose replay does not match, and draws nothing", async () => {
    const bundle = await aliveBundle(fixture("good"));
    const log: string[] = [];
    const server = store({ ...bundle, creatureCode: fixture("own-label-only") }, log);
    const frame = await open();
    const replay = await replayStoredCreature(bundle.runId, { fetch: server.fetch, media: server.media, surface: frame.host });
    expect(replay).toMatchObject({ status: "failed-to-replay", failure: { check: { number: 6 } } });
    await settle();
    expect(frame.root.descendants()).toEqual([]);
  });

  it("is unavailable, with nothing run, when the Bundle cannot be loaded", async () => {
    const log: string[] = [];
    const server = store(null, log);
    const frame = await open();
    const replay = await replayStoredCreature("missing_run", { fetch: server.fetch, media: server.media, surface: frame.host });
    expect(replay).toEqual({ status: "unavailable", load: { ok: false, reason: "http", detail: "the Server answered 404 for /api/bundle?runId=missing_run" } });
    expect(log).toEqual(["/api/bundle?runId=missing_run"]);
    expect(frame.workers).toHaveLength(0);
  });
});

describe("the creature player (R30.7)", () => {
  it("ignores actions that are not a button of the drawn view, and actions while an Execution runs", async () => {
    const bundle = await aliveBundle(fixture("good"));
    const log: string[] = [];
    const server = store(bundle, log);
    const frame = await open();
    const replay = await replayStoredCreature(bundle.runId, { fetch: server.fetch, media: server.media, surface: frame.host });
    if (replay.status !== "replayed") throw new Error("must replay");
    const before = frame.workers.length;
    // A forged action from the frame names no drawn button: nothing runs.
    frame.host.render([{ kind: "button", label: "Forged", action: "self-destruct" }], {}, "absurd");
    await settle();
    buttons(frame)[0]?.click();
    await settle();
    expect(frame.workers).toHaveLength(before);
    expect(replay.player.presses()).toBe(0);
  });

  it("reports a fault on a press as failed and stops playing", async () => {
    // A live Run of the good creature gives the view and setup state; the
    // player is then given code whose "next" throws, as a creature that
    // breaks only after its verdict would.
    const frame = await open();
    const evaluation = await evaluateAttempt(frame.host, fixture("good"), liveFacts(), ATTEMPT_TEXT);
    if (evaluation.stage !== "check" || evaluation.expectedResult === null || evaluation.run.setupState === null) throw new Error("good must be ALIVE");
    const [view] = evaluation.expectedResult;
    if (view === undefined) throw new Error("no first view");
    const broken = fixture("good").replace('if (action === "next") return', 'if (action === "next") throw new Error("snapped"); if (action === "never") return');
    const changes: string[] = [];
    const player = startCreaturePlayer(frame.host, {
      creatureCode: broken,
      samples: evaluation.run.samples.first,
      view,
      state: evaluation.run.setupState,
      images: {},
      mood: evaluation.run.creature.meta.mood,
      onChange: (status) => changes.push(status.status),
    });
    await settle();
    buttons(frame)[0]?.click();
    await settle();
    await player.idle();
    expect(player.status()).toMatchObject({ status: "failed", errorText: expect.stringMatching(/^pressing "next" reported thrown in on: .*snapped/) as unknown });
    expect(changes).toEqual(["running", "failed"]);
    // Play has ended: further presses run nothing.
    const workers = frame.workers.length;
    buttons(frame)[1]?.click();
    await settle();
    expect(frame.workers).toHaveLength(workers);
    player.stop();
  });

  it("refuses to start on a view the Block_Checker rejects", async () => {
    const frame = await open();
    expect(() => startCreaturePlayer(frame.host, { creatureCode: "x", samples: { A: null, B: null }, view: [], state: {}, images: {}, mood: "cute" })).toThrow(/Block_Checker/);
  });
});

describe("FailedToReplayBadge (R30.5)", () => {
  it("shows a gravestone and the words outside the frame, with the reason as text", () => {
    const html = renderToStaticMarkup(createElement(FailedToReplayBadge, { reason: "<img src=x onerror=alert(1)> differed" }));
    expect(html).toBe(
      '<p class="replay-failed" role="status"><span class="replay-failed__gravestone" aria-hidden="true">🪦</span> <strong>failed to replay</strong><span class="replay-failed__reason">&lt;img src=x onerror=alert(1)&gt; differed</span></p>',
    );
    expect(FAILED_TO_REPLAY).toBe("failed to replay");
  });
});
