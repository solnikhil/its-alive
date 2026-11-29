// The Phase 0 Pairs (task 6.8; build-plan "Phase 0 model gate"): 10 distinct
// unordered Pairs of Live_Cards drawn from a recorded seed, saved in
// `docs/phase0/pairs.json` so every model in the gate, every re-run after a
// prompt change and the Phase 2 gate on the deployed build (task 24) use
// exactly the same Pairs.
//
// The draw is a pure function of the seed and the Live_Card list:
//
//   1. Live_Cards in Catalog order (`CATALOG` filtered to `alive`).
//   2. Every unordered pair {i < j} in that order: 66 for twelve cards.
//   3. A Fisher–Yates shuffle driven by xorshift32 (13, 17, 5) from the seed,
//      the same generator the Harness uses for Math.random. Index k is
//      chosen as floor(u * (k + 1)) with u = next() / 2^32.
//   4. The first 10, each oriented by one more draw: an odd value swaps the
//      two cards, so which card is sample A is part of the record. A Pair's
//      A/B order matters to the prompt and to check 3.
//
// The file records the algorithm id and the Live_Card list it was drawn
// from. Loading checks that redrawing from the recorded seed gives the
// recorded Pairs, so a changed Catalog or algorithm is reported instead of
// silently re-running different Pairs under an old seed.
//
// Samples. Phase 0 runs every Pair on its saved Fossils and Second_Samples,
// never on live upstream fetches: the gate is then reproducible (each model
// sees the same bytes, and a re-run sees what the first run saw), makes no
// upstream requests from a batch job, and cannot fail on an API outage that
// has nothing to do with the model. Recorded as `samples: "fossil+second"`.

import { randomInt } from "node:crypto";

import { CATALOG, type CatalogEntryId } from "@its-alive/shared";

export const PAIRS_FILE_VERSION = 1;
export const PAIR_DRAW_ALGORITHM = "xorshift32-fisher-yates-v1";
export const PHASE0_PAIR_COUNT = 10;
export const PAIRS_FILE_FROM_ROOT = "docs/phase0/pairs.json";

export interface Phase0Pair {
  /** 1-based position in the draw. */
  readonly index: number;
  readonly a: CatalogEntryId;
  readonly b: CatalogEntryId;
}

export interface PairsFile {
  readonly version: typeof PAIRS_FILE_VERSION;
  readonly algorithm: typeof PAIR_DRAW_ALGORITHM;
  /** Non-zero unsigned 32-bit integer. */
  readonly seed: number;
  /** The Live_Cards, in Catalog order, the draw was made from. */
  readonly liveCards: readonly CatalogEntryId[];
  /** Where each Pair's samples come from: the saved Fossils and Second_Samples. */
  readonly samples: "fossil+second";
  readonly drawnAt: string;
  readonly pairs: readonly Phase0Pair[];
}

export class PairsFileError extends Error {
  override readonly name = "PairsFileError";
}

/** The Live_Card ids in Catalog order. */
export function liveCardIds(): readonly CatalogEntryId[] {
  return CATALOG.filter((entry) => entry.alive).map((entry) => entry.id);
}

export function isPairSeed(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 0xffff_ffff;
}

/** A fresh seed from the OS's cryptographic generator. */
export function freshPairSeed(): number {
  return randomInt(1, 0x1_0000_0000);
}

/** xorshift32 (Marsaglia 13, 17, 5): returns unsigned 32-bit values, never 0 for a non-zero seed. */
export function xorshift32(seed: number): () => number {
  if (!isPairSeed(seed)) throw new RangeError(`a pair seed is a whole number from 1 to 4294967295, not ${String(seed)}`);
  let x = seed >>> 0;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x;
  };
}

/** Draws `count` distinct unordered Pairs from `cards` (see the file header). Pure. */
export function drawPairs(seed: number, cards: readonly CatalogEntryId[], count: number = PHASE0_PAIR_COUNT): readonly Phase0Pair[] {
  if (new Set(cards).size !== cards.length) throw new RangeError("the card list has a repeated id");
  const all: (readonly [CatalogEntryId, CatalogEntryId])[] = cards.flatMap((x, i) => cards.slice(i + 1).map((y) => [x, y] as const));
  if (!Number.isInteger(count) || count < 1 || count > all.length) {
    throw new RangeError(`cannot draw ${String(count)} distinct Pairs from ${String(cards.length)} cards (${String(all.length)} Pairs exist)`);
  }
  const next = xorshift32(seed);
  const below = (n: number): number => Math.floor((next() / 0x1_0000_0000) * n);
  for (let k = all.length - 1; k > 0; k--) {
    const r = below(k + 1);
    const atK = all[k];
    const atR = all[r];
    if (atK === undefined || atR === undefined) throw new Error("unreachable: shuffle index out of range");
    all[k] = atR;
    all[r] = atK;
  }
  return all.slice(0, count).map(([x, y], i) => {
    const flip = (next() & 1) === 1;
    return { index: i + 1, a: flip ? y : x, b: flip ? x : y };
  });
}

/** A new pairs record for `seed`, drawn from the current Live_Cards. */
export function createPairsFile(seed: number, now: Date = new Date()): PairsFile {
  const liveCards = liveCardIds();
  return {
    version: PAIRS_FILE_VERSION,
    algorithm: PAIR_DRAW_ALGORITHM,
    seed,
    liveCards,
    samples: "fossil+second",
    drawnAt: now.toISOString(),
    pairs: drawPairs(seed, liveCards),
  };
}

export function serializePairsFile(file: PairsFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Reads a pairs record and checks it: the shape, the algorithm, that its
 * Live_Card list is today's and that redrawing from its seed gives its Pairs.
 * Throws PairsFileError naming the problem.
 */
export function parsePairsFile(text: string, source: string = PAIRS_FILE_FROM_ROOT): PairsFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new PairsFileError(`${source} is not JSON: ${(error as Error).message}`);
  }
  const bad = (why: string): never => {
    throw new PairsFileError(`${source} ${why}`);
  };
  if (typeof value !== "object" || value === null || Array.isArray(value)) return bad("is not a JSON object");
  const record = value as Record<string, unknown>;
  if (record.version !== PAIRS_FILE_VERSION) bad(`has version ${JSON.stringify(record.version)}; this CLI reads version ${String(PAIRS_FILE_VERSION)}`);
  if (record.algorithm !== PAIR_DRAW_ALGORITHM) bad(`was drawn with ${JSON.stringify(record.algorithm)}; this CLI draws with ${PAIR_DRAW_ALGORITHM}`);
  if (!isPairSeed(record.seed)) bad("has no valid seed (a whole number from 1 to 4294967295)");
  if (record.samples !== "fossil+second") bad('must record samples "fossil+second"');
  if (typeof record.drawnAt !== "string" || Number.isNaN(Date.parse(record.drawnAt))) bad("has no valid drawnAt time");
  const live = liveCardIds();
  if (!Array.isArray(record.liveCards) || JSON.stringify(record.liveCards) !== JSON.stringify(live)) {
    bad(`was drawn from a different Live_Card list than the Catalog's (${live.join(", ")}); redraw with --redraw-pairs`);
  }
  const seed = record.seed as number;
  const expected = drawPairs(seed, live);
  if (JSON.stringify(record.pairs) !== JSON.stringify(expected)) {
    bad(`lists Pairs that seed ${String(seed)} does not draw; the file was edited or the draw changed. Redraw with --redraw-pairs`);
  }
  return {
    version: PAIRS_FILE_VERSION,
    algorithm: PAIR_DRAW_ALGORITHM,
    seed,
    liveCards: live,
    samples: "fossil+second",
    drawnAt: record.drawnAt as string,
    pairs: expected,
  };
}
