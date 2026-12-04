// The Deck's state (task 25.1; R31.1-R31.6, OD-14, OD-15), as a pure
// reducer the Deck component (deck.tsx) runs with useReducer.
//
// The deck holds all fifteen Catalog_Entries in Catalog order (R31.1). One
// card is on top; Pick (or a swipe right) picks it and Skip (or a swipe
// left) puts it at the back, and either way the next card comes up (R31.3,
// R31.4). The deck goes round: after the fifteenth card comes the first.
//
// Picks: the first pick is card A, the second card B. Picking a card that
// is already picked keeps the single selection of it and asks for a
// different card (R31.6). With two picks, a third pick replaces card B, so
// the visitor can change their mind without starting over, and the notice
// says so (the Deck announces it); Put back clears both picks.
//
// With two different picks, `pairSummary` gives what the Deck shows before
// Start (R31.5): the shared Pair_Scorer's score and reason, and, for two
// Live_Cards, the Worked_Example.

import { CATALOG, getWorkedExample, scorePair, type CatalogEntry, type CatalogEntryId, type PairScore } from "@its-alive/shared";

/** The cards, in Catalog order: twelve Live_Cards and three Dead_Cards. */
export const DECK_CARDS: readonly CatalogEntry[] = CATALOG;

/**
 * What the Deck tells the visitor: they picked a card already picked
 * (R31.6), or a third pick replaced card B (`entryId` is the new card B,
 * `replaced` the one it put back).
 */
export type DeckNotice =
  | { readonly kind: "already-picked"; readonly entryId: CatalogEntryId }
  | { readonly kind: "replaced-b"; readonly entryId: CatalogEntryId; readonly replaced: CatalogEntryId };

export interface DeckState {
  /** Index into DECK_CARDS of the card on top. */
  readonly position: number;
  /** Zero, one or two different ids: card A, then card B. */
  readonly picks: readonly CatalogEntryId[];
  readonly notice: DeckNotice | null;
}

export type DeckAction = { readonly type: "pick" } | { readonly type: "skip" } | { readonly type: "put-back" };

export const INITIAL_DECK: DeckState = Object.freeze({ position: 0, picks: Object.freeze([]), notice: null });

/** The card on top of the deck. */
export function topCard(state: DeckState): CatalogEntry {
  const card = DECK_CARDS[state.position];
  if (card === undefined) throw new Error(`deck position ${String(state.position)} is outside the deck`);
  return card;
}

function next(position: number): number {
  return (position + 1) % DECK_CARDS.length;
}

export function reduceDeck(state: DeckState, action: DeckAction): DeckState {
  switch (action.type) {
    case "skip":
      return { position: next(state.position), picks: state.picks, notice: null };
    case "put-back":
      return { position: state.position, picks: [], notice: null };
    case "pick": {
      const card = topCard(state);
      if (state.picks.includes(card.id)) {
        return { position: next(state.position), picks: state.picks, notice: { kind: "already-picked", entryId: card.id } };
      }
      const [a, b] = state.picks;
      const picks = a === undefined ? [card.id] : [a, card.id];
      const notice: DeckNotice | null = b === undefined ? null : { kind: "replaced-b", entryId: card.id, replaced: b };
      return { position: next(state.position), picks, notice };
    }
  }
}

/** What the Deck shows once two different cards are picked (R31.5). */
export interface PairSummary {
  readonly a: CatalogEntry;
  readonly b: CatalogEntry;
  readonly score: PairScore;
  /** The Worked_Example for two Live_Cards; null when either card is a Dead_Card. */
  readonly workedExample: string | null;
}

/** The Pair_Score, reason and Worked_Example for the two picks, or null with fewer than two. */
export function pairSummary(state: DeckState): PairSummary | null {
  const [idA, idB] = state.picks;
  if (idA === undefined || idB === undefined) return null;
  const a = DECK_CARDS.find((card) => card.id === idA);
  const b = DECK_CARDS.find((card) => card.id === idB);
  if (a === undefined || b === undefined) throw new Error(`a pick is not in the deck: ${idA}, ${idB}`);
  const workedExample = a.alive && b.alive ? (getWorkedExample(a.id, b.id) ?? null) : null;
  return { a, b, score: scorePair(a, b), workedExample };
}
