// The Deck component (task 25.2; R31.2, R31.3, R31.4, R31.5, R31.6),
// rendered into happy-dom and driven with user-event the way a visitor
// drives it: keyboard, mouse clicks and pointer drags.

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { getWorkedExample, scorePair, type CatalogEntry } from "@its-alive/shared";
import type { RunPair } from "../run/controller.ts";
import { Deck } from "./deck.tsx";
import { DECK_CARDS } from "./deck-state.ts";
import { swipeThreshold } from "./swipe.ts";

function setup(props: { startDisabled?: boolean } = {}) {
  const started: RunPair[] = [];
  const user = userEvent.setup();
  render(<Deck onStart={(pair) => started.push(pair)} startDisabled={props.startDisabled ?? false} startLabel="Start" />);
  const card = (): HTMLElement => screen.getByTestId("deck-card");
  return { user, started, card };
}

function cardAt(index: number): CatalogEntry {
  const card = DECK_CARDS[index];
  if (card === undefined) throw new Error(`no card ${String(index)}`);
  return card;
}

const LIVE = DECK_CARDS.map((card, index) => ({ card, index })).filter(({ card }) => card.alive);
const DEAD = DECK_CARDS.map((card, index) => ({ card, index })).filter(({ card }) => !card.alive);

describe("the card face", () => {
  it("shows each of the fifteen cards' name, description and mood tags in turn (R31.1)", async () => {
    const { user, card } = setup();
    for (const entry of DECK_CARDS) {
      const face = within(card());
      expect(card().getAttribute("data-entry-id")).toBe(entry.id);
      expect(face.getByRole("heading", { name: entry.name })).toBeTruthy();
      expect(face.getByText(entry.description)).toBeTruthy();
      expect(face.getAllByRole("listitem").map((item) => item.textContent)).toEqual([...entry.moodTags]);
      await user.click(screen.getByRole("button", { name: "Skip" }));
    }
    expect(card().getAttribute("data-entry-id")).toBe(cardAt(0).id);
  });

  it("marks exactly the three Dead_Cards dead on the face (R31.2)", async () => {
    const { user, card } = setup();
    const marked: string[] = [];
    for (const entry of DECK_CARDS) {
      const stamp = within(card()).queryByTestId("deck-card-dead");
      expect(card().getAttribute("data-dead")).toBe(entry.alive ? "false" : "true");
      expect(card().getAttribute("aria-label")?.includes(", dead.")).toBe(!entry.alive);
      if (stamp !== null) {
        expect(stamp.textContent).toBe("Cursed");
        marked.push(entry.id);
      }
      await user.click(screen.getByRole("button", { name: "Skip" }));
    }
    expect(marked).toEqual(DEAD.map(({ card: entry }) => entry.id));
    expect(marked).toHaveLength(3);
  });
});

describe("keyboard operation (R31.4)", () => {
  it("picks with the Right arrow and skips with the Left arrow on the focused card, keeping focus on it", async () => {
    const { user, card } = setup();
    await user.tab();
    expect(document.activeElement?.textContent).toBe("Skip");
    await user.tab();
    expect(document.activeElement).toBe(card());
    await user.keyboard("{ArrowRight}");
    expect(card().getAttribute("data-entry-id")).toBe(cardAt(1).id);
    await user.keyboard("{ArrowLeft}");
    expect(card().getAttribute("data-entry-id")).toBe(cardAt(2).id);
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(card());
    const slots = within(screen.getByTestId("deck-picks")).getAllByRole("listitem");
    expect(slots.map((slot) => slot.getAttribute("data-entry-id"))).toEqual([cardAt(0).id, cardAt(2).id]);
  });

  it("takes the advertised arrow shortcuts from the Skip and Pick buttons too, keeping focus on the button", async () => {
    const { user, card } = setup();
    const skip = screen.getByRole("button", { name: "Skip" });
    skip.focus();
    await user.keyboard("{ArrowLeft}");
    expect(card().getAttribute("data-entry-id")).toBe(cardAt(1).id);
    expect(document.activeElement).toBe(skip);
    const pick = screen.getByRole("button", { name: "Pick" });
    pick.focus();
    await user.keyboard("{ArrowRight}");
    expect(card().getAttribute("data-entry-id")).toBe(cardAt(2).id);
    expect(document.activeElement).toBe(pick);
    expect(within(screen.getByTestId("deck-picks")).getAllByRole("listitem")[0]?.getAttribute("data-entry-id")).toBe(cardAt(1).id);
  });

  it("operates the Pick and Skip buttons with Enter and Space", async () => {
    const { user, card } = setup();
    screen.getByRole("button", { name: "Skip" }).focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(card().getAttribute("data-entry-id")).toBe(cardAt(2).id);
    screen.getByRole("button", { name: "Pick" }).focus();
    await user.keyboard("{Enter}");
    expect(within(screen.getByTestId("deck-picks")).getAllByRole("listitem")[0]?.getAttribute("data-entry-id")).toBe(cardAt(2).id);
  });

  it("reaches Start by keyboard once two cards are picked and starts with card A then card B", async () => {
    const { user, started } = setup();
    const first = cardAt(0);
    const second = cardAt(1);
    expect([first.alive, second.alive]).toEqual([true, true]);
    screen.getByRole("button", { name: "Pick" }).focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{Enter}");
    screen.getByRole("button", { name: "Start" }).focus();
    await user.keyboard("{Enter}");
    expect(started).toEqual([{ a: first.id, b: second.id }]);
  });

  it("names its keyboard shortcuts on the buttons", () => {
    setup();
    expect(screen.getByRole("button", { name: "Pick" }).getAttribute("aria-keyshortcuts")).toBe("ArrowRight");
    expect(screen.getByRole("button", { name: "Skip" }).getAttribute("aria-keyshortcuts")).toBe("ArrowLeft");
  });
});

describe("swiping (R31.3)", () => {
  const drag = async (user: ReturnType<typeof userEvent.setup>, target: HTMLElement, dx: number, dy = 0): Promise<void> => {
    await user.pointer([
      { keys: "[MouseLeft>]", target, coords: { clientX: 200, clientY: 200 } },
      { target, coords: { clientX: 200 + dx / 2, clientY: 200 + dy / 2 } },
      { target, coords: { clientX: 200 + dx, clientY: 200 + dy } },
      { keys: "[/MouseLeft]", target, coords: { clientX: 200 + dx, clientY: 200 + dy } },
    ]);
  };

  it("picks on a swipe right and skips on a swipe left", async () => {
    const { user, card } = setup();
    const distance = swipeThreshold(0);
    await drag(user, card(), distance);
    expect(within(screen.getByTestId("deck-picks")).getAllByRole("listitem")[0]?.getAttribute("data-entry-id")).toBe(cardAt(0).id);
    expect(card().getAttribute("data-entry-id")).toBe(cardAt(1).id);
    await drag(user, card(), -distance);
    expect(card().getAttribute("data-entry-id")).toBe(cardAt(2).id);
    expect(within(screen.getByTestId("deck-picks")).getAllByRole("listitem")[1]?.getAttribute("data-entry-id")).toBe("");
  });

  it("does nothing for a short drag or a mostly vertical one, and the card springs back", async () => {
    const { user, card } = setup();
    await drag(user, card(), swipeThreshold(0) - 1);
    await drag(user, card(), swipeThreshold(0) + 5, swipeThreshold(0) + 40);
    expect(card().getAttribute("data-entry-id")).toBe(cardAt(0).id);
    expect(card().hasAttribute("data-dragging")).toBe(false);
    expect(card().style.getPropertyValue("--deck-drag-x")).toBe("");
  });

  it("follows the pointer during a drag through CSS custom properties, never a style attribute written as markup", async () => {
    const { user, card } = setup();
    await user.pointer([
      { keys: "[MouseLeft>]", target: card(), coords: { clientX: 100, clientY: 100 } },
      { target: card(), coords: { clientX: 140, clientY: 100 } },
    ]);
    expect(card().getAttribute("data-dragging")).toBe("true");
    expect(card().style.getPropertyValue("--deck-drag-x")).toBe("40px");
    await user.pointer({ keys: "[/MouseLeft]", target: card(), coords: { clientX: 140, clientY: 100 } });
    expect(card().hasAttribute("data-dragging")).toBe(false);
  });
});

describe("a third pick", () => {
  it("is labelled Replace B once both slots are full, and announces the changed pair in the live region", async () => {
    const reported: number[] = [];
    const user = userEvent.setup();
    render(<Deck onStart={() => undefined} startDisabled={false} startLabel="Start" onPicksChange={(picks) => reported.push(picks)} />);
    const pick = screen.getByTestId("deck-pick");
    expect(pick.textContent).toBe("Pick");
    await user.click(pick);
    expect(pick.textContent).toBe("Pick");
    await user.click(pick);
    expect(pick.textContent).toBe("Replace B");
    expect(pick.getAttribute("data-replace")).toBe("true");
    expect(screen.getByRole("button", { name: "Replace B" })).toBe(pick);
    await user.click(pick);
    const slots = within(screen.getByTestId("deck-picks")).getAllByRole("listitem");
    expect(slots.map((slot) => slot.getAttribute("data-entry-id"))).toEqual([cardAt(0).id, cardAt(2).id]);
    const notice = screen.getByTestId("deck-notice");
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toBe(`B replaced Card B is now ${cardAt(2).name}, in place of ${cardAt(1).name}. The pair is ${cardAt(0).name} + ${cardAt(2).name}.`);
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(pick.textContent).toBe("Pick");
    // The pick count, as the run screen hears it: one, two, then none.
    expect(reported).toEqual([1, 2, 0]);
  });
});

describe("a Dead_Card on the slab", () => {
  it("says CURSED on its face, in its slot and in the pair's title", async () => {
    const { user, card } = setup();
    const [dead] = DEAD;
    const [live] = LIVE;
    if (dead === undefined || live === undefined) throw new Error("live and dead cards");
    while (card().getAttribute("data-entry-id") !== dead.card.id) await user.click(screen.getByRole("button", { name: "Skip" }));
    expect(within(card()).getByTestId("deck-card-dead").textContent).toBe("Cursed");
    await user.click(screen.getByRole("button", { name: "Pick" }));
    const slotA = within(screen.getByTestId("deck-picks")).getAllByRole("listitem")[0];
    expect(slotA?.getAttribute("data-dead")).toBe("true");
    expect(slotA?.textContent).toBe(`Card A: ${dead.card.name}, Cursed`);
    while (card().getAttribute("data-entry-id") !== live.card.id) await user.click(screen.getByRole("button", { name: "Skip" }));
    await user.click(screen.getByRole("button", { name: "Pick" }));
    expect(within(screen.getByTestId("deck-picks")).getAllByRole("listitem")[1]?.getAttribute("data-dead")).toBe("false");
    const pair = screen.getByTestId("pair");
    expect(within(pair).getAllByTestId("pair-dead").map((tag) => tag.textContent)).toEqual([", Cursed"]);
    expect(within(pair).getByRole("heading").textContent).toBe(`${dead.card.name}, Cursed + ${live.card.name}`);
  });
});

describe("a duplicate pick (R31.6)", () => {
  it("keeps a single selection of the card and asks for a different one", async () => {
    const { user, card } = setup();
    const first = cardAt(0);
    await user.click(screen.getByRole("button", { name: "Pick" }));
    for (let i = 1; i < DECK_CARDS.length; i++) await user.click(screen.getByRole("button", { name: "Skip" }));
    expect(card().getAttribute("data-entry-id")).toBe(first.id);
    expect(within(card()).getByText("On the slab as card A")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Pick" }));

    const slots = within(screen.getByTestId("deck-picks")).getAllByRole("listitem");
    expect(slots.map((slot) => slot.getAttribute("data-entry-id"))).toEqual([first.id, ""]);
    expect(slots.map((slot) => slot.textContent)).toEqual([`Card A: ${first.name}`, "Card B: Empty"]);
    expect(screen.getByRole("status").textContent).toBe(`Already picked ${first.name} is already on the slab. Pick a different card for the other side.`);
    expect(screen.queryByTestId("pair")).toBeNull();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  });
});

describe("the pair (R31.5)", () => {
  it("shows the Pair_Score and reason scorePair gives and the Worked_Example for every pair of Live_Cards picked in a row", async () => {
    const { user, card } = setup();
    // Walk the deck picking each Live_Card with the one after it, as card A then card B.
    for (let i = 0; i + 1 < LIVE.length; i++) {
      const a = LIVE[i];
      const b = LIVE[i + 1];
      if (a === undefined || b === undefined) throw new Error("unreachable");
      while (card().getAttribute("data-entry-id") !== a.card.id) await user.click(screen.getByRole("button", { name: "Skip" }));
      await user.click(screen.getByRole("button", { name: "Pick" }));
      while (card().getAttribute("data-entry-id") !== b.card.id) await user.click(screen.getByRole("button", { name: "Skip" }));
      await user.click(screen.getByRole("button", { name: "Pick" }));

      const expected = scorePair(a.card, b.card);
      const score = screen.getByTestId("pair-score");
      expect(score.getAttribute("data-score")).toBe(String(expected.score));
      expect(score.textContent).toBe(`Pair score ${String(expected.score)}/100`);
      expect(screen.getByTestId("pair-reason").textContent).toBe(expected.reason);
      expect(screen.getByTestId("worked-example").textContent).toBe(getWorkedExample(a.card.id, b.card.id));
      expect(screen.getByRole("heading", { name: `${a.card.name} + ${b.card.name}` })).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Clear" }));
      expect(screen.queryByTestId("pair")).toBeNull();
    }
    // Some 150 clicks through the whole Deck: about 10 s on a slow machine.
  }, 30_000);

  it("with a Dead_Card shows the score and reason, says there is no Worked_Example, and still starts", async () => {
    const { user, card, started } = setup();
    const [live] = LIVE;
    const [dead] = DEAD;
    if (live === undefined || dead === undefined) throw new Error("live and dead cards");
    while (card().getAttribute("data-entry-id") !== dead.card.id) await user.click(screen.getByRole("button", { name: "Skip" }));
    await user.click(screen.getByRole("button", { name: "Pick" }));
    while (card().getAttribute("data-entry-id") !== live.card.id) await user.click(screen.getByRole("button", { name: "Skip" }));
    await user.click(screen.getByRole("button", { name: "Pick" }));

    const expected = scorePair(dead.card, live.card);
    expect(screen.getByTestId("pair-score").getAttribute("data-score")).toBe(String(expected.score));
    expect(screen.getByTestId("pair-reason").textContent).toBe(expected.reason);
    expect(screen.queryByTestId("worked-example")).toBeNull();
    expect(screen.getByTestId("no-worked-example").textContent).toContain("a cursed card is on the slab");
    await user.click(screen.getByRole("button", { name: "Start" }));
    expect(started).toEqual([{ a: dead.card.id, b: live.card.id }]);
  });

  it("keeps Start disabled while the screen says so", async () => {
    const { user, started } = setup({ startDisabled: true });
    await user.click(screen.getByRole("button", { name: "Pick" }));
    await user.click(screen.getByRole("button", { name: "Pick" }));
    const start = screen.getByRole("button", { name: "Start" });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    await user.click(start);
    expect(started).toEqual([]);
  });
});

describe("Enter from the scene's heading (enterRef)", () => {
  it("picks until two cards are on the slab, then starts with card A then card B", async () => {
    const started: RunPair[] = [];
    const enterRef: { current: (() => void) | null } = { current: null };
    render(<Deck onStart={(pair) => started.push(pair)} startDisabled={false} startLabel="Start" enterRef={enterRef} />);
    const press = async (): Promise<void> => {
      const { act } = await import("@testing-library/react");
      act(() => {
        enterRef.current?.();
      });
    };
    await press();
    await press();
    const slots = within(screen.getByTestId("deck-picks")).getAllByRole("listitem");
    expect(slots.map((slot) => slot.getAttribute("data-entry-id"))).toEqual([cardAt(0).id, cardAt(1).id]);
    expect(started).toEqual([]);
    await press();
    expect(started).toEqual([{ a: cardAt(0).id, b: cardAt(1).id }]);
  });
});
