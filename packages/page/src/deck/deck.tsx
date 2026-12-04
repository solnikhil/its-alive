// The Deck (task 25.1; R31, OD-14, OD-15): fifteen API cards to flip
// through and match. State and rules live in deck-state.ts; what a drag
// means lives in swipe.ts; this file draws and wires input.
//
// Input, three ways to do the same two things (R31.3, R31.4):
// - Swipe the top card right to pick it, left to skip it (pointer events,
//   so mouse, pen and touch all swipe; `touch-action: pan-y` in deck.css
//   leaves vertical scrolling to the browser).
// - The Pick and Skip buttons beside the card, always present: native
//   buttons, so a mouse click, a tap, Enter and Space all work.
// - With the card focused, the Right and Left arrow keys.
//
// While a drag is under way the card follows the pointer through two CSS
// custom properties set with the CSSOM (style.setProperty), which the app's
// Content-Security-Policy (`style-src 'self'`) allows; no style attribute is
// ever written as markup. The PICK and SKIP stamps on the card fade in with
// the same properties.
//
// Motion: when a card leaves the top, a copy of it flies off to the right
// (picked) or the left (skipped) and the next card is dealt from the stack.
// The flying copy is decoration only (aria-hidden, no test id), and neither
// happens under reduced motion. The top card stays the same element, so
// keyboard focus stays on it.
//
// A Dead_Card says DEAD in the same tag on its face, in its slot and in the
// pair's title. With both slots full the Pick button reads Replace B, and
// the notice (a live region) says which card B replaced.
//
// Test hooks: deck-card (data-entry-id, data-dead), deck-card-dead,
// deck-slot-dead, pair-dead, deck-pick (data-replace), deck-skip,
// deck-picks, deck-notice, pair-score (data-score), pair-reason,
// worked-example, start. tools/lib/gate-driver.ts picks cards through them.

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from "react";
import type { CatalogEntry, CatalogEntryId } from "@its-alive/shared";
import type { RunPair } from "../run/controller.ts";
import { useReducedMotion } from "../reduced-motion.ts";
import { DECK_CARDS, INITIAL_DECK, pairSummary, reduceDeck, topCard, type DeckState, type PairSummary } from "./deck-state.ts";
import { classifySwipe } from "./swipe.ts";
import { rankOf } from "../game/game.ts";
import { usePlayOnce } from "../play-once.ts";
import "./deck.css";
import "../game/game.css";

/** How long a card that leaves the top takes to fly off (deck.css `deck-fly-pick`, `deck-fly-skip`). */
export const FLY_OFF_MS = 380;

/** A card leaving the top of the Deck: drawn once as a decoration, never read by tests or assistive tech. */
interface Leaving {
  readonly card: CatalogEntry;
  readonly direction: "pick" | "skip";
  /** Where the drag left it, in px, so the fly-off starts under the pointer. */
  readonly fromX: number;
  readonly n: number;
}

export interface DeckProps {
  /** Called with card A and card B when the visitor presses Start (R31.7: the session posts them to /api/run). */
  readonly onStart: (pair: RunPair) => void;
  /** True while Start must wait: a Run is under way or the Locked_Frame is not ready yet. */
  readonly startDisabled: boolean;
  /** The Start button's words. */
  readonly startLabel: string;
  /** For tests: the deck's starting state. */
  readonly initial?: DeckState;
  /** Told of every pick, skip and put-back the visitor makes (the arcade's sound effects). */
  readonly onMove?: (move: Move | "put-back") => void;
  /** Told how many cards are on the slab (0, 1 or 2) after every pick and put-back, so the level's prompt and the HUD can say what to do next. */
  readonly onPicksChange?: (picks: number) => void;
  /** Whether the Deck's level is on screen: a slot's landing animation plays right after a pick, never again on a later showing. Default true. */
  readonly current?: boolean;
}

/** How long a card takes to land in its slot (deck.css `deck-slot-in`). */
export const SLOT_LANDING_MS = 300;

/** The Deck's heading and hint: the run screen draws them as LEVEL 1's header (../arcade/level-screen.tsx). */
export const DECK_TITLE = "The Morgue";
export const DECK_HINT = "Swipe right or press Pick to put a card on the slab. Swipe left or press Skip to see the next one.";

const SLOT_NAMES = ["A", "B"] as const;

function nameOf(id: CatalogEntryId): string {
  return DECK_CARDS.find((card) => card.id === id)?.name ?? id;
}

/** The lab's words for the notice under the picks, announced through its live region. */
export function describeNotice(state: DeckState): string | null {
  const { notice } = state;
  if (notice === null) return null;
  if (notice.kind === "replaced-b") {
    const [a] = state.picks;
    return `Card B is now ${nameOf(notice.entryId)}, in place of ${nameOf(notice.replaced)}. The pair is ${a === undefined ? "" : `${nameOf(a)} + `}${nameOf(notice.entryId)}.`;
  }
  return `${nameOf(notice.entryId)} is already on the slab. Pick a different card for the other side.`;
}

/** The Pick button's words: once both slots are full, a pick replaces card B. */
export function pickLabel(picks: number): string {
  return picks >= 2 ? "Replace B" : "Pick";
}

function isDead(id: CatalogEntryId): boolean {
  return DECK_CARDS.find((card) => card.id === id)?.alive === false;
}

/** "07 / 15". */
function specimenNumber(position: number): string {
  return `${String(position + 1).padStart(2, "0")} / ${String(DECK_CARDS.length)}`;
}

export type Move = "pick" | "skip";

/** One specimen slot: its letter and the picked card's name, filled once a card is in it. It lands with a flip only right after the pick. */
function DeckSlot({ slot, id, current }: { slot: "A" | "B"; id: CatalogEntryId | undefined; current: boolean }): ReactElement {
  const settled = usePlayOnce({ key: id ?? "", active: current && id !== undefined, durationMs: SLOT_LANDING_MS, playOnMount: false });
  const dead = id !== undefined && isDead(id);
  return (
    <li className="deck__slot" data-slot={slot} data-entry-id={id ?? ""} data-dead={dead ? "true" : "false"} data-settled={settled ? "true" : "false"}>
      <span className="deck__slot-tag">
        <span className="lab-sr-only">Card </span>
        {slot}
        <span className="lab-sr-only">: </span>
      </span>
      <span className="deck__slot-name">{id === undefined ? "pick a card" : nameOf(id)}</span>
      {dead ? (
        <span className="deck__slot-dead dead-tag" data-testid="deck-slot-dead">
          <span className="lab-sr-only">, </span>
          Dead
        </span>
      ) : null}
    </li>
  );
}

export function Deck({ onStart, startDisabled, startLabel, initial = INITIAL_DECK, onMove, onPicksChange, current = true }: DeckProps): ReactElement {
  const [state, dispatch] = useReducer(reduceDeck, initial);
  const reduced = useReducedMotion();
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const [deals, setDeals] = useState(0);
  const card = topCard(state);
  const summary = pairSummary(state);
  const notice = describeNotice(state);

  const move = useCallback(
    (type: Move, fromX = 0) => {
      const before = topCard(state);
      const nextState = reduceDeck(state, { type });
      const after = topCard(nextState);
      dispatch({ type });
      onMove?.(type);
      if (nextState.picks.length !== state.picks.length) onPicksChange?.(nextState.picks.length);
      if (after.id === before.id) return;
      setDeals((n) => n + 1);
      if (!reduced) setLeaving((last) => ({ card: before, direction: type, fromX, n: (last?.n ?? 0) + 1 }));
    },
    [state, reduced, onMove, onPicksChange],
  );

  // The flying copy leaves on its own animationend; this is the backstop for engines that send none.
  useEffect(() => {
    if (leaving === null) return;
    const timer = setTimeout(() => {
      setLeaving((current) => (current?.n === leaving.n ? null : current));
    }, FLY_OFF_MS + 120);
    return () => {
      clearTimeout(timer);
    };
  }, [leaving]);

  // The arrow shortcuts the buttons advertise (aria-keyshortcuts) work from anywhere on the table: the card, Skip or Pick.
  const onTableKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "ArrowRight") move("pick");
    else if (event.key === "ArrowLeft") move("skip");
    else return;
    event.preventDefault();
  };

  return (
    <section className="deck" aria-label="The Deck">
      <div className="deck__bench">
        <div className="deck__table" onKeyDown={onTableKeyDown}>
          <button type="button" className="deck__button deck__button--skip" data-testid="deck-skip" aria-keyshortcuts="ArrowLeft" onClick={() => { move("skip"); }}>
            <span className="deck__button-icon" aria-hidden="true" />
            Skip
          </button>
          <div className="deck__stack">
            <span className="deck__back deck__back--far" aria-hidden="true" />
            <span className="deck__back" aria-hidden="true" />
            <DeckCard card={card} position={state.position} picked={state.picks.indexOf(card.id)} deal={deals % 2 === 0 ? "even" : "odd"} dealt={deals > 0} move={move} />
            {leaving === null ? null : (
              <FlyingCard
                key={leaving.n}
                leaving={leaving}
                onDone={() => {
                  setLeaving((current) => (current?.n === leaving.n ? null : current));
                }}
              />
            )}
          </div>
          <button type="button" className="deck__button deck__button--pick" data-testid="deck-pick" data-replace={state.picks.length >= 2 ? "true" : "false"} aria-keyshortcuts="ArrowRight" onClick={() => { move("pick"); }}>
            <span className="deck__button-icon" aria-hidden="true" />
            {pickLabel(state.picks.length)}
          </button>
        </div>

        <div className="deck__slab">
          <ol className="deck__picks" data-testid="deck-picks" aria-label="Your picks">
            {SLOT_NAMES.map((slot, index) => {
              return <DeckSlot key={slot} slot={slot} id={state.picks[index]} current={current} />;
            })}
          </ol>
          {/* The actions sit straight under the two slots, above the pair's score and worked example. */}
          {summary === null ? null : (
            <div className="pair__actions deck__actions">
              <button
                type="button"
                className="pair__start"
                data-testid="start"
                disabled={startDisabled}
                onClick={() => {
                  onStart({ a: summary.a.id, b: summary.b.id });
                }}
              >
                <span className="pair__start-bolt" aria-hidden="true" />
                {startLabel}
              </button>
              <button
                type="button"
                className="pair__put-back"
                data-testid="deck-put-back"
                onClick={() => {
                  dispatch({ type: "put-back" });
                  onMove?.("put-back");
                  onPicksChange?.(0);
                }}
              >
                Put both back
              </button>
            </div>
          )}
          <p className="deck__notice" role="status" data-testid="deck-notice">
            {notice ?? ""}
          </p>

          {summary === null ? <SlabWaiting picks={state.picks.length} /> : <PairPanel summary={summary} />}
        </div>
      </div>
    </section>
  );
}

/** What the slab says before two cards are on it. */
function SlabWaiting({ picks }: { picks: number }): ReactElement {
  return (
    <div className="slab-waiting" aria-hidden="true">
      <p className="slab-waiting__line">{picks === 0 ? "The slab is empty." : "One part on the slab. One more."}</p>
      <p className="slab-waiting__sub">Two cards make a creature. Dead ones make a burial.</p>
    </div>
  );
}

interface Drag {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
}

interface DeckCardProps {
  card: CatalogEntry;
  position: number;
  picked: number;
  /** Alternates on every new top card so the deal animation restarts on the same element. */
  deal: "even" | "odd";
  /** False for the first card, which is not dealt. */
  dealt: boolean;
  move: (type: Move, fromX?: number) => void;
}

function DeckCard({ card, position, picked, deal, dealt, move }: DeckCardProps): ReactElement {
  const drag = useRef<Drag | null>(null);

  const follow = (element: HTMLElement, dx: number | null): void => {
    if (dx === null) {
      element.removeAttribute("data-dragging");
      element.style.removeProperty("--deck-drag-x");
      element.style.removeProperty("--deck-drag-turn");
      return;
    }
    const width = element.getBoundingClientRect().width;
    element.setAttribute("data-dragging", "true");
    element.style.setProperty("--deck-drag-x", `${String(dx)}px`);
    element.style.setProperty("--deck-drag-turn", String(width > 0 ? Math.max(-1, Math.min(1, dx / width)) : 0));
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    // Keeps the move and up events coming to the card when the pointer leaves it.
    if (typeof event.currentTarget.setPointerCapture === "function") event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>): void => {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    follow(event.currentTarget, event.clientX - start.x);
  };
  const onPointerUp = (event: PointerEvent<HTMLElement>): void => {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    drag.current = null;
    const width = event.currentTarget.getBoundingClientRect().width;
    const dx = event.clientX - start.x;
    follow(event.currentTarget, null);
    const decision = classifySwipe({ dx, dy: event.clientY - start.y, width });
    if (decision !== null) move(decision, dx);
  };
  const onPointerCancel = (event: PointerEvent<HTMLElement>): void => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    follow(event.currentTarget, null);
  };
  const dead = !card.alive;
  const pickedAs = picked === 0 ? "A" : picked === 1 ? "B" : null;
  return (
    <article
      className="deck-card"
      data-testid="deck-card"
      data-entry-id={card.id}
      data-dead={dead ? "true" : "false"}
      data-deal={dealt ? deal : undefined}
      data-picked={pickedAs ?? undefined}
      tabIndex={0}
      aria-roledescription="card"
      aria-label={`${card.name}, card ${String(position + 1)} of ${String(DECK_CARDS.length)}${dead ? ", dead" : ""}. Right arrow picks, left arrow skips.`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <span className="deck-card__stamp deck-card__stamp--pick" aria-hidden="true">
        Pick
      </span>
      <span className="deck-card__stamp deck-card__stamp--skip" aria-hidden="true">
        Skip
      </span>
      <div className="deck-card__top">
        <p className="deck-card__count lab-tag">{`Specimen ${specimenNumber(position)}`}</p>
        {dead ? (
          <p className="deck-card__dead dead-tag" data-testid="deck-card-dead">
            Dead
          </p>
        ) : (
          <span className="deck-card__pulse lab-tag" aria-hidden="true">
            Live
          </span>
        )}
      </div>
      <h3 className="deck-card__name">{card.name}</h3>
      <p className="deck-card__description">{card.description}</p>
      <p className="deck-card__types" aria-hidden="true">
        {card.dataTypeTags.map((tag) => (
          <span key={tag} className="deck-card__type">
            {tag}
          </span>
        ))}
      </p>
      <ul className="deck-card__moods" aria-label="Moods">
        {card.moodTags.map((mood) => (
          <li key={mood} className="deck-card__mood" data-mood={mood}>
            {mood}
          </li>
        ))}
      </ul>
      {dead ? <p className="deck-card__epitaph">This API no longer answers. Pick it anyway and watch the lab bury it with the real error.</p> : null}
      {pickedAs === null ? null : <p className="deck-card__picked">{`On the slab as card ${pickedAs}`}</p>}
    </article>
  );
}

/** The copy of a card that flies off the top: decoration only. */
function FlyingCard({ leaving, onDone }: { leaving: Leaving; onDone: () => void }): ReactElement {
  const element = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    element.current?.style.setProperty("--deck-fly-from", `${String(leaving.fromX)}px`);
  }, [leaving.fromX]);
  return (
    <div ref={element} className="deck-flying" data-direction={leaving.direction} data-dead={leaving.card.alive ? "false" : "true"} aria-hidden="true" onAnimationEnd={onDone}>
      <span className="deck-flying__stamp">{leaving.direction === "pick" ? "On the slab" : "Back in the drawer"}</span>
      <span className="deck-flying__name">{leaving.card.name}</span>
      <span className="deck-flying__description">{leaving.card.description}</span>
    </div>
  );
}

/** One card's name in the pair's title, marked DEAD when it is a Dead_Card. */
function PairPart({ card }: { card: CatalogEntry }): ReactElement {
  return (
    <span className="pair__part" data-dead={card.alive ? "false" : "true"}>
      {card.name}
      {card.alive ? null : (
        <span className="pair__dead dead-tag" data-testid="pair-dead">
          <span className="lab-sr-only">, </span>
          Dead
        </span>
      )}
    </span>
  );
}

/** The two cards, their Pair score and rank, the reason, and the Worked_Example (the actions sit above it, under the slots). */
function PairPanel({ summary }: { summary: PairSummary }): ReactElement {
  const gauge = useRef<HTMLDivElement | null>(null);
  const rank = rankOf(summary.score.score);
  useLayoutEffect(() => {
    gauge.current?.style.setProperty("--pair-score", String(Math.max(0, Math.min(100, summary.score.score)) / 100));
  }, [summary.score.score]);
  return (
    <section className="pair" data-testid="pair" aria-label="Your pair">
      <h3 className="pair__title">
        <PairPart card={summary.a} />
        <span className="pair__plus"> + </span>
        <PairPart card={summary.b} />
      </h3>
      <div className="pair__meter compat" data-testid="compat" data-rank={rank}>
        <p className="compat__rank" data-testid="compat-rank" aria-label={`Rank ${rank}`}>
          <span className="compat__rank-caption" aria-hidden="true">
            Rank
          </span>
          <span className="compat__rank-letter">{rank}</span>
        </p>
        <div className="compat__readout">
          <p className="compat__title" aria-hidden="true">
            COMPATIBILITY
          </p>
          <p className="pair__score" data-testid="pair-score" data-score={String(summary.score.score)}>
            <span className="pair__score-label">Pair score </span>
            <span className="pair__score-value">{String(summary.score.score)}</span>
            <span className="pair__score-scale"> / 100</span>
          </p>
        </div>
        <div ref={gauge} className="pair__gauge" aria-hidden="true">
          <span className="pair__gauge-fill" />
        </div>
      </div>
      <p className="pair__reason" data-testid="pair-reason">
        {summary.score.reason}
      </p>
      {summary.workedExample === null ? (
        <p className="pair__no-example" data-testid="no-worked-example">
          No worked example: a dead card is on the slab. Start the experiment and the lab will bury it at fetch with the real error.
        </p>
      ) : (
        <figure className="pair__example">
          <figcaption className="lab-tag">Worked example</figcaption>
          <p data-testid="worked-example">{summary.workedExample}</p>
        </figure>
      )}
    </section>
  );
}
