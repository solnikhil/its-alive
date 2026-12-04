// The words on a buried creature's Tombstone and in the HUD (design review,
// round 2): the Stage it died at in the operating table's own wording
// (../run/lab-bench.tsx BENCH_STEPS), the pair by the Deck's card names, and
// one plain sentence saying which input or check failed. The raw error text
// still goes on the stone, in full, under "Cause of death" (R22.9); the
// Stage's and the check's system names stay on it as a quiet line the tests
// and the gate driver read.
//
// Pure helpers only; nothing here decides anything.

import { ALIVE_CHECK_NAMES, ERROR_TYPE_CAUSES, getCatalogEntry, type AliveCheckNumber, type CatalogEntryId, type Stage } from "@its-alive/shared";
import type { BuriedState, RunPair } from "../run/controller.ts";

/** How a creature died, by Stage, in the lab bench's words. */
export const STAGE_EPITAPHS: Readonly<Record<Stage, string>> = {
  fetch: "Died exhuming the data",
  generate: "Died while the creature was being written",
  parse: "Died while its stitches were checked",
  run: "Died in the jolt",
  check: "Died on the six checks",
  repair: "Died while the creature was being rewritten",
};

/** What each ALIVE check found wanting, in plain words. Check 5 says its fault instead. */
const CHECK_FAILURES: Readonly<Record<Exclude<AliveCheckNumber, 5>, string>> = {
  1: "it did not read both inputs exactly once",
  2: "what it showed did not pass the block check",
  3: "changing one input's data changed nothing it showed",
  4: "pressing a button changed nothing else on screen",
  6: "replayed with no network, it did not show the same thing",
};

/** A card's name on the Deck, or its id when the Catalog has no such card. */
export function cardName(id: CatalogEntryId): string {
  return getCatalogEntry(id)?.name ?? id;
}

/** "Quotable + USGS Earthquakes". */
export function pairName(pair: RunPair): string {
  return `${cardName(pair.a)} + ${cardName(pair.b)}`;
}

/** The epitaph for the Stage a Run died at. */
export function epitaphOf(stage: Stage): string {
  return STAGE_EPITAPHS[stage];
}

/** The slots whose fetch failed, read from the controller's "A (id): text" lines (controller.ts runCreated). */
function failedSlots(errorText: string): ("A" | "B")[] {
  const slots = new Set<"A" | "B">();
  for (const line of errorText.split("\n")) {
    const match = /^([AB]) \(/.exec(line);
    if (match?.[1] === "A" || match?.[1] === "B") slots.add(match[1]);
  }
  return [...slots].sort();
}

const capitalise = (text: string): string => (text === "" ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}`);

/** One plain sentence: which input or check failed, or what went wrong. */
export function whatFailed(state: BuriedState): string {
  if (state.errorType === "fetch-failed") {
    const slots = failedSlots(state.errorText);
    if (slots.length === 2) return `Neither card answered: ${cardName(state.pair.a)} and ${cardName(state.pair.b)} were both silent, so there was nothing to stitch.`;
    const [slot] = slots;
    if (slot !== undefined) return `Card ${slot}, ${cardName(slot === "A" ? state.pair.a : state.pair.b)}, did not answer, so there was nothing to stitch.`;
    return `${capitalise(ERROR_TYPE_CAUSES[state.errorType])}, so there was nothing to stitch.`;
  }
  if (state.check !== null) {
    const { number } = state.check;
    const why = number === 5 ? `it hit a fault: ${ERROR_TYPE_CAUSES[state.errorType]}` : CHECK_FAILURES[number];
    return `Check ${String(number)} (${ALIVE_CHECK_NAMES[number]}) failed: ${why}.`;
  }
  return `${capitalise(ERROR_TYPE_CAUSES[state.errorType])}.`;
}

/** The HUD's line for a burial: the epitaph, with the failed check when there is one. */
export function describeBurial(state: Pick<BuriedState, "stage" | "check">): string {
  return `${epitaphOf(state.stage)}${state.check === null ? "" : `: check ${String(state.check.number)}, ${state.check.name}`}.`;
}
