// Feature: its-alive, Property 10: Replay reproduces the expected Result
// **Validates: Requirements 30.4, 21.8, 16.6**
//
// For all Bundles, replaying the Bundle in the real Locked_Frame produces a
// Result equal to the Bundle's expected Result, every time, with no network
// (task 22.6; design.md "Correctness Properties", Property 10).
//
// The Bundles. fast-check draws creatures from the deterministic template
// family in packages/page/src/testing/creature-templates.ts: parameterised
// names (with accents and astral characters), moods, sample values and key
// order, extra Block mixes (stat, meter, list, quote, image), shake and
// glow, one to three buttons, and use of Math.random and Date, which the
// Harness pins (R16.6). Each creature is first run live in Node through the
// real Verdict_Engine over the real frame runtime and Harness
// (testing/in-process-frame.ts); it must be ALIVE, and its Bundle is built
// and serialised with the real shared bundle code. So the expected Result
// comes from another JavaScript engine (Node's V8), as a Gallery Bundle
// made in one visitor's browser is replayed in another's.
//
// The replays. Each Bundle's text is loaded by the shared loader in the
// browser and replayed twice through the real Page frame host and the real
// Locked_Frame under the real Frame_Policy (tests/e2e/host, replayBundle in
// packages/page/src/run/replay.ts). Both replays must be "replayed" with
// the Bundle's expected Result, and equal to each other. Every request of
// the browser context is recorded and any request to another origin is
// aborted (support/lab.ts spyOnNetwork); after the frame is connected, the
// replays must issue no request at all.
//
// Fixed examples run first: the three fixed templates of the Node
// determinism test (packages/page/src/run/replay.test.ts) and, in a second
// test, the Phase 0 "good" fixture creature. Seed_Creatures (task 37) join
// the fixed examples when they exist.
//
// Runs: 100 generated Bundles per engine (chromium, webkit, firefox), each
// replayed twice. This suite needs real browsers and has not run in the
// agent sandbox (no browser can launch there); see docs/handoff.md.

import { expect, test } from "@playwright/test";
import fc from "fast-check";
import { serialiseBundle, type Bundle } from "@its-alive/shared";
import { TEMPLATE_EXAMPLES, TEMPLATE_TEXT, templateCreature, templateFacts, templateParams } from "../../packages/page/src/testing/creature-templates.ts";
import type { InProcessFrame } from "../../packages/page/src/testing/in-process-frame.ts";
import { openInProcessFrame } from "../../packages/page/src/testing/in-process-frame.ts";
import { ATTEMPT_TEXT, liveFacts } from "../../packages/page/src/testing/run-facts.ts";
import { evaluateAttempt, type AttemptText, type LiveRunFacts } from "../../packages/page/src/verdict/engine.ts";
import type { NetworkSpy } from "./support/lab.ts";
import { call, fixture, openLab, spyOnNetwork } from "./support/lab.ts";

const RUNS_PER_ENGINE = 100;

let spy: NetworkSpy;
let oracle: InProcessFrame;

test.beforeEach(async ({ context, page, baseURL }) => {
  if (baseURL === undefined) throw new Error("playwright.config.ts sets baseURL");
  spy = await spyOnNetwork(context, page, new URL(baseURL).origin);
  await openLab(page);
  oracle = await openInProcessFrame();
  spy.mark();
});

test.afterEach(() => {
  oracle.close();
  expect(spy.blockedForeign).toEqual([]);
  expect(spy.websockets).toEqual([]);
});

/** Runs the creature live in Node through the real Verdict_Engine; it must be ALIVE. Returns its Bundle. */
async function liveBundle(code: string, facts: LiveRunFacts, text: AttemptText): Promise<Bundle> {
  const evaluation = await evaluateAttempt(oracle.host, code, facts, text);
  if (evaluation.stage !== "check" || !evaluation.verdict.alive || evaluation.bundle === null) {
    throw new Error(`the template creature must be ALIVE in Node first: ${JSON.stringify(evaluation).slice(0, 2_000)}`);
  }
  return evaluation.bundle;
}

/** Replays the Bundle twice in the browser and checks both against the expected Result and each other, with no request made. */
async function replaysTwice(page: Parameters<typeof call>[0], bundle: Bundle): Promise<void> {
  const text = serialiseBundle(bundle);
  const first = await call(page, "replay", text);
  const second = await call(page, "replay", text);
  // "failed-to-replay" carries the first difference or fault; "frame-error" means this engine could not run it.
  expect(first).toMatchObject({ status: "replayed", result: bundle.expectedResult, view: bundle.expectedResult[0] });
  expect(second).toEqual(first);
  expect(spy.since()).toEqual([]);
  expect(spy.leaksSince()).toEqual([]);
}

test("Property 10: generated Bundles replay to their expected Result, twice, with no network", async ({ page }) => {
  test.setTimeout(20 * 60_000);
  let runs = 0;
  await fc.assert(
    fc.asyncProperty(templateParams, async (params) => {
      runs += 1;
      const bundle = await liveBundle(templateCreature(params), templateFacts(params), TEMPLATE_TEXT);
      await replaysTwice(page, bundle);
    }),
    { numRuns: RUNS_PER_ENGINE, examples: TEMPLATE_EXAMPLES.map((params) => [params] as [typeof params]) },
  );
  expect(runs).toBeGreaterThanOrEqual(RUNS_PER_ENGINE);
});

test("Property 10, fixed example: the Phase 0 good creature's Bundle replays twice with no network", async ({ page }) => {
  const bundle = await liveBundle(fixture("good"), liveFacts(), ATTEMPT_TEXT);
  await replaysTwice(page, bundle);
});
