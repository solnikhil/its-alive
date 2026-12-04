// Drives the run screen in a browser for one Pair (task 23.2): the gate
// script (tools/gate/run-pairs.ts) uses it against a deployment, and the
// end-to-end spec (tests/e2e/run-screen.spec.ts) uses the same code against
// the local build, so the gate reads the screen exactly as the spec checks it.
//
// It does what a visitor does: opens the Page, presses PRESS START on the
// title screen to reach LEVEL 1 (the Morgue), brings card A then card B to
// the top of the Deck with Skip and picks each with Pick, presses Start and
// waits for the Run to end (ALIVE or a Tombstone, the result screen on
// show, and the publish settled) or for the screen to say the
// Locked_Frame cannot run. It then reads the screen's test hooks
// (packages/page/src/run/run-screen.tsx) into a RawScreenState, which
// tools/lib/gate.ts types. Every POST /api/generate the page sends is
// counted: the gate's model-call ledger.

import type { Page, Request } from "@playwright/test";
import { CATALOG, type CatalogEntryId } from "@its-alive/shared";
import type { RawScreenState } from "./gate.ts";

/** How long to wait for a Run to end: its 300 s limit (R23.2) plus time to publish. */
export const RUN_SCREEN_WAIT_MS = 330_000;

export interface DrivePair {
  readonly a: CatalogEntryId;
  readonly b: CatalogEntryId;
}

export interface DriveOptions {
  /** Default RUN_SCREEN_WAIT_MS. */
  readonly waitMs?: number;
}

/** The few DOM members the in-page readers use; the tools are type-checked without the DOM library. */
interface ScreenElement {
  getAttribute(name: string): string | null;
  readonly textContent: string | null;
}
interface ScreenDocument {
  querySelector(selectors: string): ScreenElement | null;
  querySelectorAll(selectors: string): ArrayLike<ScreenElement>;
}

/** Whether the screen shows an end: the frame cannot run, or a final state on the result screen whose publish has settled. Runs in the page. */
function screenEnded(): boolean {
  const doc = (globalThis as unknown as { readonly document: ScreenDocument }).document;
  const byTestId = (id: string): ScreenElement | null => doc.querySelector(`[data-testid="${id}"]`);
  if (byTestId("frame-unavailable") !== null) return true;
  const status = byTestId("run-status")?.getAttribute("data-status");
  if (status !== "alive" && status !== "buried") return false;
  // The verdict lands on LEVEL 3 first; the result screen follows (packages/page/src/arcade/levels.ts RESULT_DELAY_MS).
  if (doc.querySelector("main")?.getAttribute("data-level") !== "result") return false;
  return byTestId("publish-status")?.getAttribute("data-publish") !== "sending";
}

/** The arcade's levels (packages/page/src/arcade/levels.ts LevelId). */
export type ScreenLevel = "title" | "morgue" | "table" | "jolt" | "result";

/** Goes to a level the Run has shown through the level indicator, and waits until it is on screen. */
export async function showLevel(page: Page, level: ScreenLevel): Promise<void> {
  await page.locator(`[data-testid="level-tab"][data-level="${level}"]`).click();
  await page.locator(`main[data-level="${level}"]`).waitFor();
}

/** Reads the screen's test hooks. Runs in the page. */
function readScreen(): Omit<RawScreenState, "generateRequests" | "timedOut"> {
  const doc = (globalThis as unknown as { readonly document: ScreenDocument }).document;
  const byTestId = (id: string): ScreenElement | null => doc.querySelector(`[data-testid="${id}"]`);
  const status = byTestId("run-status");
  const tombstone = byTestId("tombstone");
  const publish = byTestId("publish-status");
  return {
    status: status?.getAttribute("data-status") ?? null,
    stage: status?.getAttribute("data-stage") ?? null,
    attempt: status?.getAttribute("data-attempt") ?? null,
    frameMessage: byTestId("frame-unavailable")?.textContent ?? null,
    errorType: tombstone?.getAttribute("data-error-type") ?? null,
    check: tombstone?.getAttribute("data-check") ?? null,
    errorText: byTestId("tombstone-error")?.textContent ?? null,
    repairs: Array.from(doc.querySelectorAll('[data-testid="repair"]'), (item) => ({
      attempt: item.getAttribute("data-attempt"),
      kind: item.getAttribute("data-kind"),
      check: item.getAttribute("data-check"),
    })),
    publish: publish?.getAttribute("data-publish") ?? null,
    publishText: publish?.textContent ?? null,
  };
}

/** Brings `id` to the top of the Deck with Skip, then picks it. The Deck goes round, so this ends within one pass. */
async function pickCard(page: Page, id: CatalogEntryId): Promise<void> {
  const card = page.getByTestId("deck-card");
  const deckSize = CATALOG.length;
  for (let skips = 0; skips < deckSize; skips++) {
    if ((await card.getAttribute("data-entry-id")) === id) {
      await page.getByTestId("deck-pick").click();
      await page.locator(`[data-testid="deck-picks"] [data-entry-id="${id}"]`).waitFor();
      return;
    }
    await page.getByTestId("deck-skip").click();
  }
  throw new Error(`the Deck has no card ${id}`);
}

/** Runs one Pair through the run screen at `pageUrl` and reads what the screen showed. */
export async function runPairOnScreen(page: Page, pageUrl: string, pair: DrivePair, options: DriveOptions = {}): Promise<RawScreenState> {
  let generateRequests = 0;
  const count = (request: Request): void => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/generate") generateRequests += 1;
  };
  page.on("request", count);
  try {
    await page.goto(pageUrl);
    // The title screen first; PRESS START opens LEVEL 1, the Morgue.
    await page.getByTestId("press-start").click();
    await page.locator('main[data-level="morgue"]').waitFor();
    await pickCard(page, pair.a);
    await pickCard(page, pair.b);
    // Start appears with two picks and is enabled once the frame host exists; click waits for that.
    await page.getByTestId("start").click();
    let timedOut = false;
    try {
      await page.waitForFunction(screenEnded, undefined, { timeout: options.waitMs ?? RUN_SCREEN_WAIT_MS, polling: 250 });
    } catch (error: unknown) {
      if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
      timedOut = true;
    }
    const screen = await page.evaluate(readScreen);
    return { ...screen, generateRequests, timedOut };
  } finally {
    page.off("request", count);
  }
}
