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

import { ALIVE_CHECK_NAMES, ALIVE_CHECK_NUMBERS, getCatalogEntry, scorePair, type AliveCheckNumber } from "@its-alive/shared";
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

/** The words under the check tiles: [n]/6 PASSED, and the failed check's name when there is one. */
export function describeHealth(bar: HealthBar): string {
  switch (bar.status) {
    case "idle":
      return "No specimen";
    case "waiting":
      return "Waiting for the jolt";
    case "charging":
      return "Charging…";
    case "full":
      return "6/6 passed";
    case "flatline":
      return bar.failedCheck === null ? "0/6 passed · died before the checks" : `${String(bar.passed)}/6 passed · failed: ${ALIVE_CHECK_NAMES[bar.failedCheck]}`;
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

// ---------------------------------------------------------------------------
// The score (arcade cabinet redesign, 5 Dec 2026)
//
// On a terminal verdict: 100 per passed check; a living creature adds the
// clear bonus (400), the first-try bonus (300, Attempt 0 only) and 10 x the
// shared Pair_Scorer's score for the Run's own pair. A burial scores its
// passed checks only. A first-try clear with a Pair_Score of 55 scores
// 600 + 400 + 300 + 550 = 1850. The score is display only: nothing is sent
// to the Server and nothing in the Run depends on it.

export const CHECK_POINTS = 100;
export const CLEAR_BONUS = 400;
export const FIRST_TRY_BONUS = 300;
export const MATCH_POINTS = 10;

export interface RunScore {
  readonly checks: number;
  readonly clear: number;
  readonly firstTry: number;
  readonly match: number;
  readonly total: number;
}

/** The Run's score, or null before a verdict. Uses the controller's own pair. */
export function runScore(state: ControllerState): RunScore | null {
  if (state.status !== "alive" && state.status !== "buried") return null;
  const checks = CHECK_POINTS * healthBar(state).passed;
  if (state.status === "buried") return { checks, clear: 0, firstTry: 0, match: 0, total: checks };
  const a = getCatalogEntry(state.pair.a);
  const b = getCatalogEntry(state.pair.b);
  const match = a === undefined || b === undefined ? 0 : MATCH_POINTS * scorePair(a, b).score;
  const firstTry = state.attempt === 0 ? FIRST_TRY_BONUS : 0;
  return { checks, clear: CLEAR_BONUS, firstTry, match, total: checks + CLEAR_BONUS + firstTry + match };
}

/** Six digits, as on a cabinet: 1850 is "001850"; anything above 999999 shows 999999. */
export function formatScore(score: number): string {
  const value = Number.isSafeInteger(score) && score > 0 ? Math.min(score, 999_999) : 0;
  return String(value).padStart(6, "0");
}

/** The localStorage key of the best single-Run score in this browser. The value is a JSON number. */
export const HIGH_SCORE_KEY = "its-alive:arcade-high-score:v1";

/** The stored high score: a nonnegative safe integer, anything else (missing, malformed, blocked storage) is 0. */
export function readHighScore(storage: ScoreStorage | null): number {
  if (storage === null) return 0;
  try {
    const raw = storage.getItem(HIGH_SCORE_KEY);
    if (raw === null) return 0;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "number" && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export interface HighScoreUpdate {
  readonly high: number;
  /** True only for a strict new record. */
  readonly record: boolean;
}

/**
 * Settles one Run's score against the best so far: a strictly higher score
 * becomes the high score and is written; a storage that refuses the write
 * still gives the new high score for this page.
 */
export function settleHighScore(storage: ScoreStorage | null, best: number, score: number): HighScoreUpdate {
  if (!(Number.isSafeInteger(score) && score > best)) return { high: best, record: false };
  try {
    storage?.setItem(HIGH_SCORE_KEY, JSON.stringify(score));
  } catch {
    // Kept in memory for this page.
  }
  return { high: score, record: true };
}

/** "TRY 2/3 · CONTINUES 1" for Attempt 1; dashes before a Run. */
export function triesLabel(attempt: number | null): string {
  if (attempt === null) return "TRY -/3 · CONTINUES -";
  return `TRY ${String(attempt + 1)}/${String(ATTEMPTS)} · CONTINUES ${String(ATTEMPTS - 1 - attempt)}`;
}

/** The browser's localStorage, or null where reading it throws (blocked storage). */
export function browserScoreStorage(): ScoreStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
