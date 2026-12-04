// The run screen as the Monster Lab Arcade, in happy-dom: the title screen,
// the three levels and the result, one at a time, following a real Run.
// The Run is the real session, controller, Verdict_Engine and frame host,
// joined to the real frame runtime and Harness (testing/in-process-frame.ts);
// the Server's HTTP contract is played at the fetch boundary
// (testing/lab-server.ts). Nothing here reaches the network: happy-dom's
// iframe page loading is off for these tests.
//
// What is checked: the level flow and its focus, going back to a finished
// Run's lab notes, PLAY AGAIN, the one Locked_Frame embed staying the same
// element on every level (laid out, never display: none), and the sound
// switch with no Web Audio at all.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatGenerationText, getCatalogEntry, scorePair, type CatalogEntryId, type RunResponse } from "@its-alive/shared";
import { RESULT_DELAY_MS, type LevelId } from "../arcade/levels.ts";
import { SOUND_KEY } from "../arcade/sound.ts";
import { HIGH_SCORE_KEY, SCOREBOARD_KEY } from "../game/game.ts";
import type { InProcessFrame } from "../testing/in-process-frame.ts";
import { openInProcessFrame } from "../testing/in-process-frame.ts";
import { LabServer, type GenerateScript } from "../testing/lab-server.ts";
import { SAMPLE_A, SAMPLE_B, SECOND_A, SECOND_B, fixture } from "../testing/run-facts.ts";
import type { DecodedImage, MediaDependencies } from "./frame-host-media.ts";
import type { RunScreenEnvironment } from "./run-screen.tsx";
import { DECK_HINT } from "../deck/deck.tsx";
import { PAIR_READY_HINT, PLAY_AGAIN_PROMPT, RunScreen, VERDICT_COMING } from "./run-screen.tsx";

const RUN_SCREEN_CSS = readFileSync(join(import.meta.dirname, "run-screen.css"), "utf8");
const ARCADE_CSS = readFileSync(join(import.meta.dirname, "../arcade/arcade.css"), "utf8");
const CABINET_CSS = readFileSync(join(import.meta.dirname, "../arcade/cabinet.css"), "utf8");

interface HappyDomSettings {
  disableIframePageLoading: boolean;
  handleDisabledFileLoadingAsSuccess: boolean;
  navigation: { disableChildFrameNavigation: boolean };
}
const happySettings = (): HappyDomSettings => (window as unknown as { happyDOM: { settings: HappyDomSettings } }).happyDOM.settings;

const stream = (code: string): GenerateScript => ({ kind: "stream", text: formatGenerationText({ requirements: "WHEN it wakes THE SYSTEM SHALL show a poem.", design: "The magnitude sets the verse.", code }) });

const LIVE_B: RunResponse["inputs"][1] = {
  record: { entryId: "poetrydb", source: "live", sample: SAMPLE_B, fetchedAt: "2026-12-01T09:30:00.000Z" },
  secondSample: SECOND_B,
  creditLine: { text: "Poems: PoetryDB." },
};
const DEAD_B: RunResponse["inputs"][1] = {
  record: { entryId: "poetrydb", source: "failed", attemptedAt: "2026-12-01T09:30:00.000Z", errorText: "certificate has expired" },
  secondSample: null,
  creditLine: { text: "Poems: PoetryDB." },
};

function runResponse(b: RunResponse["inputs"][1]): RunResponse {
  return {
    runId: "run_levels_1",
    inputs: [{ record: { entryId: "usgs-earthquakes", source: "live", sample: SAMPLE_A, fetchedAt: "2026-12-01T09:30:00.000Z" }, secondSample: SECOND_A, creditLine: { text: "Earthquake data: U.S. Geological Survey (public domain)." } }, b],
  };
}

const NO_MEDIA: MediaDependencies<DecodedImage> = {
  fetch: () => Promise.reject(new Error("this creature shows no image")),
  decode: () => Promise.reject(new Error("no image")),
  createCanvas: () => {
    throw new Error("no image");
  },
};

const frames: InProcessFrame[] = [];
let saved: { iframes: boolean; quiet: boolean; frames: boolean };

beforeEach(() => {
  const settings = happySettings();
  saved = { iframes: settings.disableIframePageLoading, quiet: settings.handleDisabledFileLoadingAsSuccess, frames: settings.navigation.disableChildFrameNavigation };
  settings.disableIframePageLoading = true;
  settings.handleDisabledFileLoadingAsSuccess = true;
  settings.navigation.disableChildFrameNavigation = true;
});

afterEach(() => {
  for (const frame of frames.splice(0)) frame.close();
  localStorage.clear();
  for (const style of document.head.querySelectorAll("style[data-test-styles]")) style.remove();
  const settings = happySettings();
  settings.disableIframePageLoading = saved.iframes;
  settings.handleDisabledFileLoadingAsSuccess = saved.quiet;
  settings.navigation.disableChildFrameNavigation = saved.frames;
});

async function mount(server: LabServer | null): Promise<{ frame: InProcessFrame; levels: string[] }> {
  const frame = await openInProcessFrame();
  frames.push(frame);
  const environment: RunScreenEnvironment = {
    createHost: () => frame.host,
    fetch: server?.fetch ?? (() => Promise.reject(new Error("no Server in this test"))),
    media: NO_MEDIA,
    clock: { now: () => frame.clock.now, setTimer: frame.clock.setTimer, clearTimer: frame.clock.clearTimer },
    scores: localStorage,
    // No Web Audio in happy-dom: the engine must stay silent and never throw.
    sound: { host: null, storage: localStorage },
  };
  const { container } = render(<RunScreen environment={environment} />);
  // Every level the screen shows, in order, as data-level on the main element.
  const main = container.querySelector("main");
  if (main === null) throw new Error("the run screen draws a main element");
  const levels: string[] = [main.getAttribute("data-level") ?? ""];
  new MutationObserver(() => {
    const level = main.getAttribute("data-level") ?? "";
    if (levels.at(-1) !== level) levels.push(level);
  }).observe(main, { attributes: true, attributeFilter: ["data-level"] });
  return { frame, levels };
}

function pairScore(a: CatalogEntryId, b: CatalogEntryId): number {
  const entryA = getCatalogEntry(a);
  const entryB = getCatalogEntry(b);
  if (entryA === undefined || entryB === undefined) throw new Error("both cards are in the Catalog");
  return scorePair(entryA, entryB).score;
}

const shownLevel = (): string | null => document.querySelector("main")?.getAttribute("data-level") ?? null;
const screenOf = (level: LevelId): HTMLElement => screen.getByTestId(`screen-${level}`);
const headingOf = (level: LevelId): HTMLElement => within(screenOf(level)).getByTestId("level-heading");
const tab = (level: LevelId): HTMLButtonElement => {
  const found = screen.getAllByTestId("level-tab").find((element) => element.getAttribute("data-level") === level);
  if (!(found instanceof HTMLButtonElement)) throw new Error(`no level tab ${level}`);
  return found;
};

async function pick(user: ReturnType<typeof userEvent.setup>, id: string): Promise<void> {
  for (let i = 0; i < 20 && screen.getByTestId("deck-card").getAttribute("data-entry-id") !== id; i++) await user.click(screen.getByRole("button", { name: "Skip" }));
  await user.click(screen.getByRole("button", { name: "Pick" }));
}

async function playPair(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByTestId("press-start"));
  await pick(user, "usgs-earthquakes");
  await pick(user, "poetrydb");
  await user.click(screen.getByRole("button", { name: "Start experiment" }));
}

describe("the title screen", () => {
  it("shows only the title screen first, with every later level hidden and closed", async () => {
    await mount(null);
    expect(shownLevel()).toBe("title");
    expect(screenOf("title").hidden).toBe(false);
    for (const level of ["morgue", "table", "jolt", "result"] as const) expect(screenOf(level).hidden).toBe(true);
    expect(tab("title").getAttribute("aria-current")).toBe("step");
    expect(tab("morgue").disabled).toBe(false);
    for (const level of ["table", "jolt", "result"] as const) expect(tab(level).disabled).toBe(true);
    expect(headingOf("title").textContent).toBe("IT'S ALIVE!");
    expect(within(screenOf("title")).getByText("Pick two APIs. Stitch a creature. See if it lives.")).toBeTruthy();
    expect(screen.getByTestId("press-start").textContent).toBe("Press start");
  });

  it("presses PRESS START with Enter on the screen's heading", async () => {
    const user = userEvent.setup();
    await mount(null);
    headingOf("title").focus();
    await user.keyboard("{Enter}");
    expect(shownLevel()).toBe("morgue");
    expect(document.activeElement).toBe(headingOf("morgue"));
  });

  it("opens LEVEL 1 from the keyboard and moves focus to its heading, with the Deck still operable by keyboard", async () => {
    const user = userEvent.setup();
    await mount(null);
    screen.getByTestId("press-start").focus();
    await user.keyboard("{Enter}");
    expect(shownLevel()).toBe("morgue");
    expect(screenOf("title").hidden).toBe(true);
    expect(document.activeElement).toBe(headingOf("morgue"));
    expect(headingOf("morgue").textContent).toBe("The Morgue");
    const card = screen.getByTestId("deck-card");
    const first = card.getAttribute("data-entry-id");
    card.focus();
    expect(within(screenOf("morgue")).getByText("Insert two specimens")).toBeTruthy();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("deck-picks").querySelector('[data-slot="A"]')?.getAttribute("data-entry-id")).toBe(first);
    // The prompt and the HUD follow the Deck's picks: no Start experiment until there is one.
    expect(within(screenOf("morgue")).getByText("Insert one more specimen")).toBeTruthy();
    expect(screen.getByTestId("run-status").textContent).toContain("Pick one more");
    await user.keyboard("{ArrowRight}");
    expect(within(screenOf("morgue")).getByText("Pair ready")).toBeTruthy();
    expect(screen.getByTestId("run-status").textContent).toBe("Pair ready. Press Start experiment.");
    expect(screen.getByRole("button", { name: "Start experiment" })).toBeTruthy();
    // The swipe tutorial gives way to what to do with a full slab.
    expect(within(screenOf("morgue")).getByText(PAIR_READY_HINT)).toBeTruthy();
    expect(within(screenOf("morgue")).queryByText(DECK_HINT)).toBeNull();
  });
});

describe("a Run through the levels", () => {
  it("lives: LEVEL 2, LEVEL 3, then STAGE CLEAR with the creature on show; the lab notes stay readable and PLAY AGAIN goes back to LEVEL 1", async () => {
    const user = userEvent.setup();
    const server = new LabServer({ run: runResponse(LIVE_B), generate: [stream(fixture("good"))] });
    const { frame, levels } = await mount(server);
    const iframe = document.querySelector("iframe");
    await playPair(user);
    await waitFor(() => {
      expect(screen.getByTestId("run-status").getAttribute("data-status")).toBe("alive");
    }, { timeout: 30_000 });
    // The verdict lands on LEVEL 3, where the HP bar fills, and the result follows.
    expect(shownLevel()).toBe("jolt");
    expect(screen.getByTestId("health-bar").getAttribute("data-health")).toBe("full");
    // No way out to a result the screen has not shown yet.
    expect(screen.queryByTestId("see-result")).toBeNull();
    // The filled bar holds: still LEVEL 3 a moment before RESULT_DELAY_MS.
    act(() => {
      frame.clock.advance(RESULT_DELAY_MS - 100);
    });
    expect(shownLevel()).toBe("jolt");
    // The verdict is the result screen's to announce: not yet in the HUD, the scoreboard or a celebration.
    expect(screen.getByTestId("run-status").textContent).toBe(VERDICT_COMING);
    expect(screen.getByTestId("scoreboard-alive").textContent).toBe("00");
    expect(screen.queryByTestId("celebration")).toBeNull();
    act(() => {
      frame.clock.advance(100);
    });
    await waitFor(() => {
      expect(levels.at(-1)).toBe("result");
    });
    expect(screen.getByTestId("celebration")).toBeTruthy();
    expect(screen.getByTestId("run-status").textContent).toBe(PLAY_AGAIN_PROMPT);
    expect(within(screenOf("result")).getByTestId("alive-summary").textContent).toBe("USGS Earthquakes + PoetryDB: all six checks, first try.");
    // In process the whole generation can land in one React commit, so LEVEL 2
    // may never be drawn here; the Run still showed it (its tab is open).
    expect(levels.filter((level) => level !== "table")).toEqual(["title", "morgue", "jolt", "result"]);
    expect(headingOf("result").textContent).toBe("Stage clear");
    expect(document.activeElement).toBe(headingOf("result"));
    expect(within(screenOf("result")).getByTestId("alive").getAttribute("data-attempt")).toBe("0");
    const chamber = document.querySelector(".chamber");
    expect(chamber?.getAttribute("data-shown")).toBe("true");
    expect(chamber?.hasAttribute("inert")).toBe(false);
    // The creature is drawn (the session's player exists), so the tank's overlay has gone.
    await waitFor(() => {
      expect(screen.queryByTestId("tank-message")).toBeNull();
    });
    expect(screen.getByTestId("scoreboard-alive").textContent).toBe("01");
    expect(JSON.parse(localStorage.getItem(SCOREBOARD_KEY) ?? "null")).toEqual({ alive: 1, buried: 0 });
    // The score: six checks, the clear and first-try bonuses and 10 x the pair's score, settled as the new high score.
    const total = 600 + 400 + 300 + 10 * pairScore("usgs-earthquakes", "poetrydb");
    expect(screen.getByTestId("score-total").getAttribute("data-total")).toBe(String(total));
    expect(screen.getByTestId("hud-score").textContent).toBe(String(total).padStart(6, "0"));
    expect(screen.getByTestId("hud-high").textContent).toBe(String(total).padStart(6, "0"));
    expect(screen.getByTestId("new-high")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(HIGH_SCORE_KEY) ?? "null")).toBe(total);

    // Back to the lab notes without a new Run.
    expect(tab("table").disabled).toBe(false);
    await user.click(tab("table"));
    expect(shownLevel()).toBe("table");
    expect(document.activeElement).toBe(headingOf("table"));
    expect(screen.getByTestId("panel-code-text").textContent).toBe(fixture("good"));
    expect(within(screenOf("table")).getByText("What the model wrote. A failed attempt earned a REVIVE.")).toBeTruthy();
    expect(document.querySelector(".chamber")?.getAttribute("data-shown")).toBe("false");
    await user.click(within(screenOf("table")).getByRole("button", { name: "Back to result" }));
    expect(shownLevel()).toBe("result");
    expect(screen.getByTestId("run-status").getAttribute("data-status")).toBe("alive");
    // LEVEL 3 revisited after the verdict: the settled bar and one press back to the result.
    await user.click(tab("jolt"));
    expect(shownLevel()).toBe("jolt");
    expect(screen.getByTestId("health-text").textContent).toBe("6/6 passed");
    await user.click(within(screenOf("jolt")).getByRole("button", { name: "See result" }));
    expect(shownLevel()).toBe("result");
    expect(document.activeElement).toBe(headingOf("result"));

    await user.click(screen.getByTestId("play-again"));
    expect(shownLevel()).toBe("morgue");
    expect(document.activeElement).toBe(headingOf("morgue"));
    // The same words as before the first Run, so the HUD's "Press Start experiment" names the button on screen.
    expect(screen.getByRole("button", { name: "Start experiment" })).toBeTruthy();
    // One embed for the whole session: the same element, still in the document.
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    expect(document.querySelector("iframe")).toBe(iframe);
    expect(iframe?.isConnected).toBe(true);
    expect(server.bodies("/api/generate")).toHaveLength(1);
  });

  it("dies at fetch: LEVEL 2, then GAME OVER with the Tombstone, the creature's tank hidden and LEVEL 3 never opened", async () => {
    const user = userEvent.setup();
    const server = new LabServer({ run: runResponse(DEAD_B), generate: [] });
    const { frame, levels } = await mount(server);
    await playPair(user);
    await waitFor(() => {
      expect(screen.getByTestId("run-status").getAttribute("data-status")).toBe("buried");
    });
    expect(shownLevel()).toBe("table");
    act(() => {
      frame.clock.advance(RESULT_DELAY_MS);
    });
    await waitFor(() => {
      expect(levels.at(-1)).toBe("result");
    });
    expect(levels).toEqual(["title", "morgue", "table", "result"]);
    expect(headingOf("result").textContent).toBe("Game over");
    expect(screenOf("result").getAttribute("data-tone")).toBe("buried");
    expect(screen.getByTestId("tombstone").getAttribute("data-error-type")).toBe("fetch-failed");
    expect(screen.getByTestId("tombstone-error").textContent).toBe("B (poetrydb): certificate has expired");
    expect(screen.getByTestId("tombstone-why").textContent).toBe("Card B, PoetryDB, did not answer, so there was nothing to stitch.");
    expect(screen.getByTestId("run-status").textContent).toBe("Died exhuming the data. Press PLAY AGAIN to try another pair.");
    // CAUSE OF DEATH opens the full error from the rail; Escape closes it and focus goes back to the button.
    const cause = screen.getByTestId("open-cause");
    await user.click(cause);
    expect(screen.getByTestId("dialog-cause").hasAttribute("open")).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("dialog-cause").hasAttribute("open")).toBe(false);
    expect(document.activeElement).toBe(cause);
    expect(tab("jolt").disabled).toBe(true);
    expect(document.querySelector(".chamber")?.getAttribute("data-shown")).toBe("false");
    expect(screen.getByTestId("tank-message").textContent).toBe("No signal");
    expect(screen.getByTestId("scoreboard-buried").textContent).toBe("01");
    // A burial at fetch passed no check: a zero score, no bonus and no new high score.
    expect(screen.getByTestId("score-total").getAttribute("data-total")).toBe("0");
    expect(screen.queryByTestId("new-high")).toBeNull();
    expect(screen.getByTestId("hud-score").textContent).toBe("000000");
    expect(server.bodies("/api/generate")).toEqual([]);
  });
});

describe("the chamber off screen", () => {
  it("stays laid out at full size, transparent, inert and hidden from assistive tech, never display: none", async () => {
    for (const [name, css] of [
      ["cabinet", CABINET_CSS],
      ["arcade", ARCADE_CSS],
      ["run-screen", RUN_SCREEN_CSS],
    ] as const) {
      const style = document.createElement("style");
      style.setAttribute("data-test-styles", name);
      style.textContent = css;
      document.head.append(style);
    }
    await mount(null);
    const chamber = document.querySelector(".chamber");
    if (!(chamber instanceof HTMLElement)) throw new Error("no chamber");
    expect(chamber.getAttribute("data-shown")).toBe("false");
    expect(chamber.hasAttribute("inert")).toBe(true);
    expect(chamber.getAttribute("aria-hidden")).toBe("true");
    const computed = window.getComputedStyle(chamber);
    expect(computed.display).not.toBe("none");
    expect(computed.visibility).not.toBe("hidden");
    expect(computed.position).toBe("fixed");
    expect(computed.opacity).toBe("0");
    expect(computed.pointerEvents).toBe("none");
    expect(window.getComputedStyle(screenOf("morgue")).display).toBe("none");
  });
});

describe("the sound switch", () => {
  it("starts off, turns on with a press (effects only, the music its own choice) and keeps the choice, with no Web Audio at all", async () => {
    const user = userEvent.setup();
    await mount(null);
    const sound = screen.getByTestId("sound-toggle");
    const music = screen.getByTestId("music-toggle");
    expect(sound.getAttribute("aria-pressed")).toBe("false");
    expect((music as HTMLButtonElement).disabled).toBe(true);
    await user.click(sound);
    expect(sound.getAttribute("aria-pressed")).toBe("true");
    expect(music.getAttribute("aria-pressed")).toBe("false");
    expect(JSON.parse(localStorage.getItem(SOUND_KEY) ?? "null")).toEqual({ on: true, music: false });
    await user.click(music);
    expect(music.getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(localStorage.getItem(SOUND_KEY) ?? "null")).toEqual({ on: true, music: true });
    await user.click(music);
    expect(music.getAttribute("aria-pressed")).toBe("false");
    expect(JSON.parse(localStorage.getItem(SOUND_KEY) ?? "null")).toEqual({ on: true, music: false });
  });
});
