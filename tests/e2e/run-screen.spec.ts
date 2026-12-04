// The run screen in a real browser (tasks 23.1 and 23.2, with the Deck and
// Panels of tasks 25 and 26): the
// shipped Page at `/`, the real Worker behind `/api/*` (wrangler dev
// --local, playwright.config.ts) and the real Locked_Frame under the real
// Frame_Policy. Both Runs are driven by the gate's own driver
// (tools/lib/gate-driver.ts, which picks the two cards through the Deck) and
// read by the gate's own reader
// (tools/lib/gate.ts readObservation), so this spec checks the gate script's
// browser half against the screen. A third test checks the cabinet's 16:9
// screen at 1,280 x 800 with no page scroll and the CRT's one document per
// tab. The Page shows one scene at a time: the driver presses PRESS START
// and waits for the result screen, and the specs go back to LEVEL 2 through
// the level markers (showLevel) to read the documents, so the layout test
// plays a Run first.
//
// What is real and what is played:
//
// - POST /api/run goes to the local Worker, which fetches USGS Earthquakes
//   and PoetryDB (live, or their Fossils when the upstream does not answer)
//   and stores the Input_Records.
// - POST /api/generate is answered in the page by a Playwright route with
//   OpenRouter's SSE format (the shared stream fixture), carrying the
//   Phase 0 fixtures `good` and `dead-button`. No model is called and no
//   quota is used; MODEL_ID is "" until checkpoint 7 anyway.
// - Every Execution, check and replay runs in the browser's Locked_Frame.
// - POST /api/publish goes to the local Worker. It refuses both claims with
//   409 `claim-mismatch` (`attempt-not-made`): the Server never saw the
//   played streams, so it holds no copy of the Attempt the claim names, and
//   it never publishes a creature from text the browser sent (R25.3). The
//   screen must report that refusal in the Server's words.
//
// Before running: `npm run db:migrate:local` and a `.dev.vars` with IP_SALT
// (docs/handoff.md), because /api/run computes the Visitor_Key and writes to
// the local D1.

import { expect, test, type Page, type Route } from "@playwright/test";
import { formatGenerationText } from "@its-alive/shared";
import { constructOpenRouterStream } from "@its-alive/shared/testing/openrouter-stream";
import { readObservation } from "../../tools/lib/gate.ts";
import { runPairOnScreen, showLevel } from "../../tools/lib/gate-driver.ts";
import type { NetworkSpy } from "./support/lab.ts";
import { fixture, spyOnNetwork } from "./support/lab.ts";

const PAIR = { a: "usgs-earthquakes", b: "poetrydb" } as const;
const REQUIREMENTS = "WHEN the creature wakes THE SYSTEM SHALL show the latest earthquake beside a poem.";
const DESIGN = "The state holds the magnitude, the place, the poem and the verse.";
const RUN_WAIT_MS = 90_000;

let spy: NetworkSpy;

test.beforeEach(async ({ context, page, baseURL }) => {
  if (baseURL === undefined) throw new Error("playwright.config.ts sets baseURL");
  spy = await spyOnNetwork(context, page, new URL(baseURL).origin);
});

test.afterEach(() => {
  expect(spy.blockedForeign).toEqual([]);
  expect(spy.websockets).toEqual([]);
});

/** Answers every POST /api/generate with the next creature, as OpenRouter's SSE; returns the request bodies. */
async function playGenerations(page: Page, creatures: readonly string[]): Promise<unknown[]> {
  const bodies: unknown[] = [];
  await page.route("**/api/generate", async (route: Route) => {
    const code = creatures[bodies.length];
    bodies.push(route.request().postDataJSON());
    if (code === undefined) {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "the spec played no more generations" } }) });
      return;
    }
    const text = formatGenerationText({ requirements: REQUIREMENTS, design: DESIGN, code });
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-store" }, body: constructOpenRouterStream({ text }).join("") });
  });
  return bodies;
}

test("the cabinet's screen is 16:9 inside the viewport with no page scroll, and the CRT shows one document per tab", async ({ page, baseURL }) => {
  test.setTimeout(RUN_WAIT_MS + 30_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  // The documents are LEVEL 2's: play a Run, then go back to its lab notes.
  await playGenerations(page, [fixture("good")]);
  await runPairOnScreen(page, `${baseURL ?? ""}/`, PAIR, { waitMs: RUN_WAIT_MS });
  const screen = await page.locator("main").boundingBox();
  if (screen === null) throw new Error("the screen is not drawn");
  expect(Math.abs(screen.width / screen.height - 16 / 9)).toBeLessThan(0.01);
  expect(screen.x).toBeGreaterThanOrEqual(0);
  expect(screen.y + screen.height).toBeLessThanOrEqual(800);
  const scroll = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
  expect(scroll).toEqual([1280, 800]);

  await showLevel(page, "table");
  for (const section of ["requirements", "design", "code"] as const) {
    await page.getByRole("tab", { name: section.toUpperCase() }).click();
    await expect(page.getByTestId(`panel-${section}-text`)).toBeVisible();
    for (const other of ["requirements", "design", "code"].filter((name) => name !== section)) await expect(page.getByTestId(`panel-${other}-text`)).toBeHidden();
  }
});

test("a Run that lives: ALIVE on the first Attempt, the creature drawn, the publish refused for the unseen stream", async ({ page, baseURL }) => {
  test.setTimeout(RUN_WAIT_MS + 30_000);
  const generations = await playGenerations(page, [fixture("good")]);
  const raw = await runPairOnScreen(page, `${baseURL ?? ""}/`, PAIR, { waitMs: RUN_WAIT_MS });
  const observation = readObservation(raw);

  expect(observation).toMatchObject({ kind: "alive", attempt: 0, repairs: [], generateRequests: 1, publish: "refused" });
  if (observation.kind !== "alive") throw new Error("unreachable");
  expect(observation.publishText).toContain("claim-mismatch (attempt-not-made)");
  expect(generations).toEqual([{ runId: expect.stringMatching(/.+/) as unknown, attempt: 0 }]);

  // The Run ends on the result screen: STAGE CLEAR, with the ALIVE badge.
  await expect(page.locator("main")).toHaveAttribute("data-level", "result");
  await expect(page.getByTestId("screen-result").getByTestId("level-heading")).toHaveText("Stage clear");
  await expect(page.getByTestId("alive")).toBeVisible();

  // Back to LEVEL 2 for the lab notes: the CRT's three tabs hold the three sections as text (R32.3).
  await showLevel(page, "table");
  await page.getByRole("tab", { name: "REQUIREMENTS" }).click();
  await expect(page.getByTestId("panel-requirements-text")).toBeVisible();
  await expect(page.getByTestId("panel-requirements-text")).toHaveText(REQUIREMENTS);
  await expect(page.getByTestId("panel-design-text")).toHaveText(DESIGN);
  await expect(page.getByTestId("panel-code-text")).toHaveText(fixture("good"));
  // Both inputs with their source and Credit_Line, outside the frame, in the RUN LOG (R32.5, R38.1).
  await page.getByTestId("open-run-log").first().click();
  await expect(page.getByTestId("inputs")).toBeVisible();
  await expect(page.getByTestId("inputs").locator("li")).toHaveCount(2);
  await expect(page.getByTestId("inputs")).toContainText("USGS Earthquakes");
  await expect(page.getByTestId("inputs")).toContainText("PoetryDB");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("dialog-run-log")).toBeHidden();
  // Back to the result: the creature is drawn in the Locked_Frame with its two buttons.
  await showLevel(page, "result");
  await expect(page.locator('.chamber[data-shown="true"]')).toBeVisible();
  const frame = page.frameLocator('iframe[src="/frame"]');
  await expect(frame.getByRole("button", { name: "Next verse" })).toBeVisible();
  await expect(frame.getByRole("button", { name: "Aftershock" })).toBeVisible();

  // A press runs `on` in a new Execution and asks the Server nothing (R30.7):
  // Aftershock adds 0.5 to the shown magnitude.
  spy.mark();
  const body = frame.locator("body");
  const before = await body.innerText();
  expect(before).toContain("Magnitude");
  await frame.getByRole("button", { name: "Aftershock" }).click();
  await expect(body).not.toHaveText(before);
  expect(spy.since().filter((entry) => entry.includes("/api/"))).toEqual([]);
});

test("a Run that dies: two check repairs, then a Tombstone at check 4 with the full error, the publish refused", async ({ page, baseURL }) => {
  test.setTimeout(RUN_WAIT_MS + 30_000);
  const generations = await playGenerations(page, [fixture("dead-button"), fixture("dead-button"), fixture("dead-button")]);
  const observation = readObservation(await runPairOnScreen(page, `${baseURL ?? ""}/`, PAIR, { waitMs: RUN_WAIT_MS }));

  expect(observation).toMatchObject({
    kind: "buried",
    attempt: 2,
    stage: "check",
    check: 4,
    errorType: "check-failed",
    repairs: [
      { attempt: 1, kind: "check", check: 4 },
      { attempt: 2, kind: "check", check: 4 },
    ],
    generateRequests: 3,
    publish: "refused",
  });
  if (observation.kind !== "buried") throw new Error("unreachable");
  expect(observation.errorText).toMatch(/^pressing button 1/);
  expect(observation.publishText).toContain("claim-mismatch (attempt-not-made)");
  expect((generations as { attempt: number; repair?: { kind: string; check: number } }[]).map((body) => [body.attempt, body.repair?.kind, body.repair?.check])).toEqual([
    [0, undefined, undefined],
    [1, "check", 4],
    [2, "check", 4],
  ]);
  // The result screen: GAME OVER with the Tombstone, and the creature's tank hidden.
  await expect(page.getByTestId("screen-result").getByTestId("level-heading")).toHaveText("Game over");
  await expect(page.getByTestId("tombstone-check")).toBeVisible();
  await expect(page.getByTestId("tombstone-check")).toHaveText("Failed check 4: button does something");
  await expect(page.locator(".chamber")).toHaveAttribute("data-shown", "false");
  // The REVIVEs and the last repair's panels, back on LEVEL 2.
  await showLevel(page, "table");
  await expect(page.getByTestId("panels-label")).toBeVisible();
  await expect(page.getByTestId("panels-label")).toHaveText("REVIVE 2 · BUTTON DOES SOMETHING");
  await expect(page.getByTestId("repair")).toHaveCount(2);
  // Back to the result from the lab notes, then PLAY AGAIN goes back to LEVEL 1, with focus on its heading.
  await page.getByTestId("back-to-result").click();
  await expect(page.locator("main")).toHaveAttribute("data-level", "result");
  await page.getByTestId("play-again").click();
  await expect(page.locator("main")).toHaveAttribute("data-level", "morgue");
  await expect(page.getByTestId("screen-morgue").getByTestId("level-heading")).toBeFocused();
});
