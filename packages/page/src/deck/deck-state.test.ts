// The Deck's reducer and pair summary (task 25.1; R31.1, R31.3-R31.6).
// The component over them is tested in deck.test.tsx.

import { describe, expect, it } from "vitest";
import { CATALOG, getWorkedExample, scorePair } from "@its-alive/shared";
import { DECK_CARDS, INITIAL_DECK, pairSummary, reduceDeck, topCard, type DeckAction, type DeckState } from "./deck-state.ts";

const run = (actions: readonly DeckAction["type"][], from: DeckState = INITIAL_DECK): DeckState =>
  actions.reduce<DeckState>((state, type) => reduceDeck(state, { type }), from);

const skips = (count: number): DeckAction["type"][] => Array.from({ length: count }, () => "skip" as const);

describe("the deck", () => {
  it("holds the fifteen Catalog_Entries in Catalog order, twelve live and three dead (R31.1)", () => {
    expect(DECK_CARDS.map((card) => card.id)).toEqual(CATALOG.map((entry) => entry.id));
    expect(DECK_CARDS).toHaveLength(15);
    expect(DECK_CARDS.filter((card) => !card.alive)).toHaveLength(3);
  });

  it("shows every card once in fifteen skips, then comes round to the first (R31.3)", () => {
    const seen: string[] = [];
    let state = INITIAL_DECK;
    for (const card of DECK_CARDS) {
      expect(topCard(state)).toBe(card);
      seen.push(topCard(state).id);
      state = reduceDeck(state, { type: "skip" });
    }
    expect(seen).toEqual(DECK_CARDS.map((card) => card.id));
    expect(topCard(state).id).toBe(DECK_CARDS[0]?.id);
    expect(state.picks).toEqual([]);
  });
});

describe("picking", () => {
  it("takes the top card as card A, then the next pick as card B, and moves to the next card each time", () => {
    const state = run(["pick", "skip", "pick"]);
    expect(state.picks).toEqual([DECK_CARDS[0]?.id, DECK_CARDS[2]?.id]);
    expect(topCard(state).id).toBe(DECK_CARDS[3]?.id);
    expect(state.notice).toBeNull();
  });

  it("keeps one selection of a card picked twice and asks for a different one (R31.6)", () => {
    const first = DECK_CARDS[0]?.id;
    const state = run(["pick", ...skips(DECK_CARDS.length - 1), "pick"]);
    expect(state.picks).toEqual([first]);
    expect(state.notice).toEqual({ kind: "already-picked", entryId: first });
    expect(pairSummary(state)).toBeNull();
    // The next action clears the request.
    expect(reduceDeck(state, { type: "skip" }).notice).toBeNull();
    expect(reduceDeck(state, { type: "pick" })).toMatchObject({ picks: [first, DECK_CARDS[1]?.id], notice: null });
  });

  it("refuses card B equal to card A even with two picks", () => {
    const two = run(["pick", "pick"]);
    const again = run([...skips(DECK_CARDS.length - 2), "pick"], two);
    expect(again.picks).toEqual(two.picks);
    expect(again.notice?.entryId).toBe(DECK_CARDS[0]?.id);
  });

  it("replaces card B with a third pick, says so, and clears both picks on put-back", () => {
    const three = run(["pick", "pick", "pick"]);
    expect(three.picks).toEqual([DECK_CARDS[0]?.id, DECK_CARDS[2]?.id]);
    expect(three.notice).toEqual({ kind: "replaced-b", entryId: DECK_CARDS[2]?.id, replaced: DECK_CARDS[1]?.id });
    expect(run(["pick", "pick"]).notice).toBeNull();
    const back = reduceDeck(three, { type: "put-back" });
    expect(back).toEqual({ position: three.position, picks: [], notice: null });
  });
});

describe("pairSummary (R31.5)", () => {
  it("is null with fewer than two picks", () => {
    expect(pairSummary(INITIAL_DECK)).toBeNull();
    expect(pairSummary(run(["pick"]))).toBeNull();
  });

  it("gives the shared Pair_Score and reason and the Worked_Example for every pair of Live_Cards", () => {
    const live = DECK_CARDS.filter((card) => card.alive);
    for (const a of live) {
      for (const b of live) {
        if (a.id === b.id) continue;
        const summary = pairSummary({ position: 0, picks: [a.id, b.id], notice: null });
        expect(summary?.score).toEqual(scorePair(a, b));
        expect(summary?.workedExample).toBe(getWorkedExample(a.id, b.id));
        expect(summary?.workedExample).toEqual(expect.any(String));
      }
    }
  });

  it("gives no Worked_Example when a Dead_Card is picked, but still the score", () => {
    const dead = DECK_CARDS.find((card) => !card.alive);
    const live = DECK_CARDS.find((card) => card.alive);
    if (dead === undefined || live === undefined) throw new Error("the Catalog has live and dead cards");
    const summary = pairSummary({ position: 0, picks: [live.id, dead.id], notice: null });
    expect(summary).toMatchObject({ a: live, b: dead, score: scorePair(live, dead), workedExample: null });
  });
});
