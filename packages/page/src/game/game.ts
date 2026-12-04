// The arcade layer over the Run (the 4 Dec 2026 game restyle): pure helpers
// that turn the Run_Controller's state and the Pair_Score into the words and
// states the game-style UI draws. Nothing here decides anything; ALIVE is
// still the Verdict_Engine's call, the score is still the shared
// Pair_Scorer's.
//
// - healthBar: the six ALIVE checks as six health segments.
// - attemptLabel / reviveLabel: Attempts as "ATTEMPT n OF 3", a repair as a
//   REVIVE. (The arcade's levels are its screens; an Attempt is never
//   called a level.)
// - rankOf: the Pair_Score as a rank letter for the COMPATIBILITY meter.
// - the scoreboard: ALIVE and BURIED counts for this browser, in
//   localStorage only (no Server call).

import { ALIVE_CHECK_NAMES, ALIVE_CHECK_NUMBERS, type AliveCheckNumber } from "@its-alive/shared";
import type { ControllerState } from "../run/controller.ts";
import type { RepairView } from "../run/session.ts";

// ---------------------------------------------------------------------------
// The health bar

/**
 * empty: not checked yet; charging: the checks are running; full: passed;
 * flatline: the check the creature died at; dead: never reached because an
 * earlier check or Stage failed.
 */
export type SegmentStatus = "empty" | "charging" | "full" | "flatline" | "dead";

/** idle and waiting: no checks yet; charging: checks running; full: ALIVE; flatline: buried. */
export type HealthStatus = "idle" | "waiting" | "charging" | "full" | "flatline";

export interface HealthSegment {
  readonly check: AliveCheckNumber;
  readonly name: string;
  readonly status: SegmentStatus;
}

export interface HealthBar {
  readonly status: HealthStatus;
  /** How many checks passed. */
  readonly passed: number;
  /** The check it flatlined at, when it died at one. */
  readonly failedCheck: AliveCheckNumber | null;
  readonly segments: readonly HealthSegment[];
}

/**
 * The six segments for a Run. The Verdict_Engine stops at the first failed
 * check, so on a burial at check n checks 1..n-1 passed, n flatlined and the
 * rest were never reached. A burial before the checks (fetch, generate,
 * parse, run) flatlines the whole bar.
 */
export function healthBar(state: ControllerState): HealthBar {
  const make = (status: (check: AliveCheckNumber) => SegmentStatus) => ALIVE_CHECK_NUMBERS.map((check) => ({ check, name: ALIVE_CHECK_NAMES[check], status: status(check) }));
  switch (state.status) {
    case "idle":
      return { status: "idle", passed: 0, failedCheck: null, segments: make(() => "empty") };
    case "active": {
      const charging = state.stage === "check";
      return { status: charging ? "charging" : "waiting", passed: 0, failedCheck: null, segments: make(() => (charging ? "charging" : "empty")) };
    }
    case "alive":
      return { status: "full", passed: ALIVE_CHECK_NUMBERS.length, failedCheck: null, segments: make(() => "full") };
    case "buried": {
      const failed = state.check?.number ?? null;
      if (failed === null) return { status: "flatline", passed: 0, failedCheck: null, segments: make(() => "dead") };
      return {
        status: "flatline",
        passed: failed - 1,
        failedCheck: failed,
        segments: make((check) => (check < failed ? "full" : check === failed ? "flatline" : "dead")),
      };
    }
  }
}

/** The words beside the bar. */
export function describeHealth(bar: HealthBar): string {
  switch (bar.status) {
    case "idle":
      return "No creature on the table";
    case "waiting":
      return "Waiting for the checks";
    case "charging":
      return "Charging…";
    case "full":
      return "6 / 6 checks: full health";
    case "flatline":
      return bar.failedCheck === null ? "Flatlined before the checks" : `Flatlined at check ${String(bar.failedCheck)}: ${ALIVE_CHECK_NAMES[bar.failedCheck]}`;
  }
}

// ---------------------------------------------------------------------------
// Levels and revives

/** The three Attempts a Run may make. */
export const ATTEMPTS = 3;

/** Attempt 0, 1 or 2 as "ATTEMPT 1 OF 3" to "ATTEMPT 3 OF 3". */
export function attemptLabel(attempt: number): string {
  return `ATTEMPT ${String(attempt + 1)} OF ${String(ATTEMPTS)}`;
}

/** What the previous Attempt failed, in the session's words. */
export function failedName(repair: Pick<RepairView, "kind" | "check">): string {
  if (repair.kind === "check" && repair.check !== null) return ALIVE_CHECK_NAMES[repair.check];
  return repair.kind === "format" ? "format" : "parse check";
}

/** "REVIVE 1". */
export function reviveLabel(repair: Pick<RepairView, "attempt">): string {
  return `REVIVE ${String(repair.attempt)}`;
}

/** The repair Attempt's label on LEVEL 2, in the arcade's words: "REVIVE 1 · PARSE CHECK". */
export function reviveTitle(repair: Pick<RepairView, "attempt" | "kind" | "check">): string {
  return `${reviveLabel(repair)} · ${failedName(repair).toUpperCase()}`;
}

// ---------------------------------------------------------------------------
// The compatibility rank

export type Rank = "S" | "A" | "B" | "C" | "D";

/**
 * The lowest Pair_Score for each rank. Over the 15-card Catalog the shared
 * Pair_Scorer gives 15 to 95 (median 55), so each letter covers a real
 * share of the pairs.
 */
export const RANK_FLOORS: readonly (readonly [Rank, number])[] = [
  ["S", 85],
  ["A", 70],
  ["B", 55],
  ["C", 40],
  ["D", 0],
];

export function rankOf(score: number): Rank {
  for (const [rank, floor] of RANK_FLOORS) if (score >= floor) return rank;
  return "D";
}

// ---------------------------------------------------------------------------
// The scoreboard

export interface Scoreboard {
  readonly alive: number;
  readonly buried: number;
}

/** The localStorage key. The value is `{"alive":n,"buried":n}`. */
export const SCOREBOARD_KEY = "its-alive:scoreboard";

export const EMPTY_SCOREBOARD: Scoreboard = Object.freeze({ alive: 0, buried: 0 });

/** The part of the Web Storage API the scoreboard uses. */
export type ScoreStorage = Pick<Storage, "getItem" | "setItem">;

const count = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);

/** Reads the counts; anything missing, unreadable or malformed counts as 0. */
export function readScoreboard(storage: ScoreStorage | null): Scoreboard {
  if (storage === null) return EMPTY_SCOREBOARD;
  try {
    const raw = storage.getItem(SCOREBOARD_KEY);
    if (raw === null) return EMPTY_SCOREBOARD;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return EMPTY_SCOREBOARD;
    const record = parsed as Record<string, unknown>;
    return { alive: count(Object.hasOwn(record, "alive") ? record.alive : 0), buried: count(Object.hasOwn(record, "buried") ? record.buried : 0) };
  } catch {
    return EMPTY_SCOREBOARD;
  }
}

/** Adds one verdict and returns the new counts. A storage that refuses the write (private mode, quota) still gives the new counts for this page. */
export function recordVerdict(storage: ScoreStorage | null, verdict: "alive" | "buried"): Scoreboard {
  const before = readScoreboard(storage);
  const next = verdict === "alive" ? { ...before, alive: before.alive + 1 } : { ...before, buried: before.buried + 1 };
  try {
    storage?.setItem(SCOREBOARD_KEY, JSON.stringify(next));
  } catch {
    // The counts stay in memory for this page.
  }
  return next;
}

/** The browser's localStorage, or null where reading it throws (blocked storage). */
export function browserScoreStorage(): ScoreStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
