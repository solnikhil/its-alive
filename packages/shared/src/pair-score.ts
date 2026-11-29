// Pair_Scorer (R5): how well two Catalog_Entries combine, as an integer from
// 0 to 100 with a one-sentence reason (OD-6).
//
// The score is a base plus three terms (design: Pair_Scorer):
//
// - join:        +PER_SHARED_JOIN_TAG for each join tag (place, time) both
//                entries carry (R5.4). Join tags come from the entry's
//                explicit `joinTags` field (design Departure 6).
// - moodContrast: +MOOD_CONTRAST when the moods clash: each entry has a mood
//                tag the other lacks (R5.5).
// - plainText:   PLAIN_TEXT_PENALTY (negative) when both entries are tagged
//                "plain-text" (R5.6).
//
// Only tags are read (R5.1); `id`, names, URLs and samples never affect the
// score. Every term is a symmetric set operation on the two entries' tags, so
// (A, B) and (B, A) give the same score and reason by construction (R5.2),
// even for two entries with the same id and different tags. The design's
// "sort by id first" step is therefore not needed and is not done: an id sort
// cannot order two entries with equal ids, a symmetric formula can.
//
// The weights keep the unclamped score inside [MIN_RAW, MAX_RAW] = [15, 95]
// for every possible input, so the final clamp to [0, 100] (R5.3) never
// flattens a difference and each term moves the score strictly (R5.4–R5.6).
// pair-score.test.ts checks that bound against the weights.
//
// Total: tags are read defensively, so malformed or hostile values (missing
// fields, non-arrays, unknown tags, throwing getters, proxies) count as "no
// tags" instead of throwing (R5.3).

import { JOIN_TAGS, MOODS, isDataTypeTag, isJoinTag, isMood } from "./creature-contract.ts";
import type { DataTypeTag, JoinTag, Mood } from "./creature-contract.ts";
import type { CatalogEntry } from "./types.ts";

/** The parts of a Catalog_Entry the Pair_Scorer reads. */
export type PairScoreInput = Pick<CatalogEntry, "dataTypeTags" | "moodTags" | "joinTags">;

/** Score weights. Integers, so the score needs no rounding. */
export const PAIR_SCORE_WEIGHTS = {
  /** Score of a pair with no shared join tag, no mood contrast and not both plain text. */
  base: 40,
  /** Added once for each join tag both entries carry (R5.4). */
  perSharedJoinTag: 20,
  /** Added when the two entries' moods clash (R5.5). */
  moodContrast: 15,
  /** Added (negative) when both entries are plain text (R5.6). */
  bothPlainText: -25,
} as const;

/** Lowest unclamped score any input can reach. */
export const PAIR_SCORE_MIN_RAW = PAIR_SCORE_WEIGHTS.base + PAIR_SCORE_WEIGHTS.bothPlainText;
/** Highest unclamped score any input can reach. */
export const PAIR_SCORE_MAX_RAW =
  PAIR_SCORE_WEIGHTS.base + PAIR_SCORE_WEIGHTS.perSharedJoinTag * JOIN_TAGS.length + PAIR_SCORE_WEIGHTS.moodContrast;

/** The term that raised the score most, named by the reason (R5.7). */
export type PairScoreDominantTerm = "join" | "moodContrast" | "none";

/** What each scoring factor found and contributed, for the Deck, the MCP and tests. */
export interface PairScoreTerms {
  /** Join tags both entries carry, in JOIN_TAGS order. */
  readonly sharedJoinTags: readonly JoinTag[];
  /**
   * When the moods clash: the moods only one side has, as two groups, the
   * group holding the earliest mood in MOODS order first. Null otherwise.
   */
  readonly contrastingMoods: readonly [readonly Mood[], readonly Mood[]] | null;
  /** True when both entries are tagged "plain-text". */
  readonly bothPlainText: boolean;
  /** Contributions to the score; they sum to `raw`. */
  readonly base: number;
  readonly join: number;
  readonly moodContrast: number;
  readonly plainText: number;
  /** base + join + moodContrast + plainText, before clamping. */
  readonly raw: number;
  readonly dominant: PairScoreDominantTerm;
}

/** A Pair_Score and its reason (R5.3, R5.7). */
export interface PairScore {
  /** Integer from 0 to 100. */
  readonly score: number;
  /** One sentence naming the shared join tag or the mood contrast that raised the score. */
  readonly reason: string;
}

/** A Pair_Score with the breakdown that produced it. */
export interface PairScoreBreakdown extends PairScore {
  readonly terms: PairScoreTerms;
}

const NO_TAGS: ReadonlySet<never> = new Set();

/** The recognised tags under `key`, or none when the value is missing, malformed or throws. */
function readTags<T extends string>(entry: unknown, key: keyof PairScoreInput, guard: (value: unknown) => value is T): ReadonlySet<T> {
  try {
    if (typeof entry !== "object" || entry === null) return NO_TAGS;
    const value: unknown = (entry as Record<string, unknown>)[key];
    if (!Array.isArray(value)) return NO_TAGS;
    const tags = new Set<T>();
    for (const tag of value as readonly unknown[]) if (guard(tag)) tags.add(tag);
    return tags;
  } catch {
    return NO_TAGS;
  }
}

function moodContrast(a: ReadonlySet<Mood>, b: ReadonlySet<Mood>): readonly [readonly Mood[], readonly Mood[]] | null {
  const onlyA = MOODS.filter((mood) => a.has(mood) && !b.has(mood));
  const onlyB = MOODS.filter((mood) => b.has(mood) && !a.has(mood));
  const [firstA] = onlyA;
  const [firstB] = onlyB;
  if (firstA === undefined || firstB === undefined) return null;
  // The groups are disjoint, so their first moods differ and this order does
  // not depend on which entry was A.
  return MOODS.indexOf(firstA) < MOODS.indexOf(firstB) ? [onlyA, onlyB] : [onlyB, onlyA];
}

/** Computes every scoring term for a Pair. Total and symmetric. */
export function pairScoreTerms(a: PairScoreInput, b: PairScoreInput): PairScoreTerms {
  const joinA = readTags(a, "joinTags", isJoinTag);
  const joinB = readTags(b, "joinTags", isJoinTag);
  const sharedJoinTags = JOIN_TAGS.filter((tag) => joinA.has(tag) && joinB.has(tag));

  const contrastingMoods = moodContrast(readTags(a, "moodTags", isMood), readTags(b, "moodTags", isMood));

  const plainText: DataTypeTag = "plain-text";
  const bothPlainText =
    readTags(a, "dataTypeTags", isDataTypeTag).has(plainText) && readTags(b, "dataTypeTags", isDataTypeTag).has(plainText);

  const w = PAIR_SCORE_WEIGHTS;
  const join = w.perSharedJoinTag * sharedJoinTags.length;
  const mood = contrastingMoods === null ? 0 : w.moodContrast;
  const penalty = bothPlainText ? w.bothPlainText : 0;

  // The largest raising term; join wins a tie because it is listed first in R5.7.
  const dominant: PairScoreDominantTerm = join > 0 && join >= mood ? "join" : mood > 0 ? "moodContrast" : "none";

  return {
    sharedJoinTags,
    contrastingMoods,
    bothPlainText,
    base: w.base,
    join,
    moodContrast: mood,
    plainText: penalty,
    raw: w.base + join + mood + penalty,
    dominant,
  };
}

/** "a", "a and b", "a, b and c". */
function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** One sentence naming the dominant raising term (R5.7). */
function reasonFor(terms: PairScoreTerms): string {
  switch (terms.dominant) {
    case "join":
      return `Both APIs carry ${joinWords(terms.sharedJoinTags)} data, so the lab can line one up against the other.`;
    case "moodContrast": {
      const [first, second] = terms.contrastingMoods ?? [[], []];
      const verb = first.length > 1 ? "meet" : "meets";
      return `${capitalise(joinWords(first))} ${verb} ${joinWords(second)}, and that clash of moods gives the creature its spark.`;
    }
    case "none":
      return terms.bothPlainText
        ? "Both APIs are plain text with no shared place or time and no clash of moods, so there is little to stitch together."
        : "These APIs share no place or time and their moods do not clash, so the creature must find its own link.";
  }
}

/** Clamps to an integer in [0, 100]; NaN becomes 0. A no-op for every reachable raw score. */
function clampScore(raw: number): number {
  const rounded = Math.round(raw);
  return Number.isFinite(rounded) ? Math.max(0, Math.min(100, rounded)) : 0;
}

/** The Pair_Score, its reason and the terms behind it. Total, deterministic, symmetric. */
export function explainPairScore(a: PairScoreInput, b: PairScoreInput): PairScoreBreakdown {
  const terms = pairScoreTerms(a, b);
  return { score: clampScore(terms.raw), reason: reasonFor(terms), terms };
}

/** The Pair_Score and its reason (R5). Total, deterministic, symmetric. */
export function scorePair(a: PairScoreInput, b: PairScoreInput): PairScore {
  const { score, reason } = explainPairScore(a, b);
  return { score, reason };
}
