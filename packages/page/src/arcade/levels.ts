// The arcade's screens (Monster Lab Arcade, 4 Dec 2026): the Page shows one
// level at a time, each replacing the last. Pure helpers only; the run
// screen (../run/run-screen.tsx) holds which level is on screen.
//
// The levels follow the Run, never steer it:
// - title: the wordmark, the pitch, the how-to and PRESS START;
// - morgue (LEVEL 1): the Deck and the two specimen slots;
// - table (LEVEL 2): inputs, the three Panels, the Attempt and REVIVEs;
// - jolt (LEVEL 3): the creature in the Locked_Frame and the HP bar;
// - result: STAGE CLEAR or GAME OVER.
//
// runLevel says which level the Run is on; the screen moves there when that
// changes, and to the result RESULT_DELAY_MS after a verdict lands, so the
// HP bar can fill or flatline on LEVEL 3 first. The visitor may go back to
// any level the current Run has shown (canVisit), so a finished Run's
// requirements, design and code stay readable without a new Run.

import type { ControllerState } from "../run/controller.ts";

export type LevelId = "title" | "morgue" | "table" | "jolt" | "result";

export const LEVEL_ORDER: readonly LevelId[] = ["title", "morgue", "table", "jolt", "result"];

export interface LevelInfo {
  /** The scene's name, read by assistive tech on the level marker. */
  readonly tab: string;
  /** What the HUD's level marker shows: TITLE, 1, 2, 3, RESULT. */
  readonly marker: string;
  /** The line above the heading: "LEVEL 1" and so on. */
  readonly kicker: string;
  /** The level's heading. */
  readonly title: string;
}

export const LEVEL_INFO: Readonly<Record<LevelId, LevelInfo>> = {
  title: { tab: "Title", marker: "Title", kicker: "Insert coin", title: "IT'S ALIVE!" },
  morgue: { tab: "Morgue", marker: "1", kicker: "Level 1", title: "The Morgue" },
  table: { tab: "Table", marker: "2", kicker: "Level 2", title: "The operating table" },
  jolt: { tab: "Jolt", marker: "3", kicker: "Level 3", title: "The jolt" },
  result: { tab: "Result", marker: "Result", kicker: "Result", title: "Result" },
};

/**
 * How long a verdict stays on LEVEL 3 before the result screen: the HP
 * bar's fill takes 1.4 s (game.css HEALTH_FILL_MS), then the filled or
 * flatlined bar holds for 1.4 s more, so FULL HEALTH can be read.
 */
export const RESULT_DELAY_MS = 2_800;

/**
 * The shorter wait: under reduced motion the bar is drawn settled at once,
 * and a burial before LEVEL 3 (fetch, generate, parse) has no bar to fill.
 * Still a full second and more, so the last screen can be read.
 */
export const RESULT_DELAY_SHORT_MS = 1_200;

/** The wait before the result screen, from where the verdict landed and the visitor's motion preference. */
export function resultDelayMs(landedOnJolt: boolean, reducedMotion: boolean): number {
  return landedOnJolt && !reducedMotion ? RESULT_DELAY_MS : RESULT_DELAY_SHORT_MS;
}

/** The level the Run is on, or null before a Run. */
export function runLevel(state: ControllerState): LevelId | null {
  switch (state.status) {
    case "idle":
      return null;
    case "active":
      return state.stage === "run" || state.stage === "check" ? "jolt" : "table";
    case "alive":
    case "buried":
      return "result";
  }
}

/** The result screen's heading. */
export function resultTitle(state: ControllerState): string {
  if (state.status === "alive") return "Stage clear";
  if (state.status === "buried") return "Game over";
  return LEVEL_INFO.result.title;
}

/** The title screen and the Morgue are always open; the others once the current Run has shown them. */
export function canVisit(level: LevelId, visited: ReadonlySet<LevelId>): boolean {
  return level === "title" || level === "morgue" || visited.has(level);
}

/** The levels a new Run starts with: nothing of it shown yet. */
export const FIRST_VISITS: ReadonlySet<LevelId> = new Set<LevelId>(["title", "morgue"]);
