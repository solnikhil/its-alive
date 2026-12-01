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
// ever written as markup.
//
// Test hooks: deck-card (data-entry-id, data-dead), deck-pick, deck-skip,
// deck-picks, pair-score (data-score), pair-reason, worked-example, start.
// tools/lib/gate-driver.ts picks cards through them.

import { useReducer, useRef, type KeyboardEvent, type PointerEvent, type ReactElement } from "react";
import type { CatalogEntry, CatalogEntryId } from "@its-alive/shared";
import type { RunPair } from "../run/controller.ts";
import { DECK_CARDS, INITIAL_DECK, pairSummary, reduceDeck, topCard, type DeckAction, type DeckState, type PairSummary } from "./deck-state.ts";
import { classifySwipe } from "./swipe.ts";
import "./deck.css";

export interface DeckProps {
  /** Called with card A and card B when the visitor presses Start (R31.7: the session posts them to /api/run). */
  readonly onStart: (pair: RunPair) => void;
  /** True while Start must wait: a Run is under way or the Locked_Frame is not ready yet. */
  readonly startDisabled: boolean;
  /** The Start button's words. */
  readonly startLabel: string;
  /** For tests: the deck's starting state. */
  readonly initial?: DeckState;
}

const SLOT_NAMES = ["A", "B"] as const;

function nameOf(id: CatalogEntryId): string {
  return DECK_CARDS.find((card) => card.id === id)?.name ?? id;
}

/** The lab's words for the notice under the picks. */
export function describeNotice(state: DeckState): string | null {
  if (state.notice === null) return null;
  return `${nameOf(state.notice.entryId)} is already on the slab. Pick a different card for the other side.`;
}

export function Deck({ onStart, startDisabled, startLabel, initial = INITIAL_DECK }: DeckProps): ReactElement {
  const [state, dispatch] = useReducer(reduceDeck, initial);
  const card = topCard(state);
  const summary = pairSummary(state);
  const notice = describeNotice(state);

  return (
    <section className="deck" aria-label="The Deck">
      <h2 className="deck__title">The Morgue deck</h2>
      <p className="deck__hint">Swipe right or press Pick to put a card on the slab. Swipe left or press Skip to see the next one.</p>
      <div className="deck__table">
        <button type="button" className="deck__button deck__button--skip" data-testid="deck-skip" aria-keyshortcuts="ArrowLeft" onClick={() => { dispatch({ type: "skip" }); }}>
          Skip
        </button>
        <div className="deck__stack">
          <span className="deck__back deck__back--far" aria-hidden="true" />
          <span className="deck__back" aria-hidden="true" />
          <DeckCard card={card} position={state.position} picked={state.picks.indexOf(card.id)} dispatch={dispatch} />
        </div>
        <button type="button" className="deck__button deck__button--pick" data-testid="deck-pick" aria-keyshortcuts="ArrowRight" onClick={() => { dispatch({ type: "pick" }); }}>
          Pick
        </button>
      </div>

      <ol className="deck__picks" data-testid="deck-picks" aria-label="Your picks">
        {SLOT_NAMES.map((slot, index) => {
          const id = state.picks[index];
          return (
            <li key={slot} className="deck__slot" data-slot={slot} data-entry-id={id ?? ""}>
              {id === undefined ? `Card ${slot}: pick a card` : `Card ${slot}: ${nameOf(id)}`}
            </li>
          );
        })}
      </ol>
      <p className="deck__notice" role="status" data-testid="deck-notice">
        {notice ?? ""}
      </p>

      {summary === null ? null : (
        <PairPanel
          summary={summary}
          startDisabled={startDisabled}
          startLabel={startLabel}
          onStart={() => {
            onStart({ a: summary.a.id, b: summary.b.id });
          }}
          onPutBack={() => {
            dispatch({ type: "put-back" });
          }}
        />
      )}
    </section>
  );
}

interface Drag {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
}

function DeckCard({ card, position, picked, dispatch }: { card: CatalogEntry; position: number; picked: number; dispatch: (action: DeckAction) => void }): ReactElement {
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
    follow(event.currentTarget, null);
    const decision = classifySwipe({ dx: event.clientX - start.x, dy: event.clientY - start.y, width });
    if (decision !== null) dispatch({ type: decision });
  };
  const onPointerCancel = (event: PointerEvent<HTMLElement>): void => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    follow(event.currentTarget, null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "ArrowRight") dispatch({ type: "pick" });
    else if (event.key === "ArrowLeft") dispatch({ type: "skip" });
    else return;
    event.preventDefault();
  };

  const dead = !card.alive;
  const pickedAs = picked === 0 ? "A" : picked === 1 ? "B" : null;
  return (
    <article
      className="deck-card"
      data-testid="deck-card"
      data-entry-id={card.id}
      data-dead={dead ? "true" : "false"}
      tabIndex={0}
      aria-roledescription="card"
      aria-label={`${card.name}, card ${String(position + 1)} of ${String(DECK_CARDS.length)}${dead ? ", dead" : ""}. Right arrow picks, left arrow skips.`}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <p className="deck-card__count">{`${String(position + 1)} / ${String(DECK_CARDS.length)}`}</p>
      {dead ? (
        <p className="deck-card__dead" data-testid="deck-card-dead">
          Dead
        </p>
      ) : null}
      <h3 className="deck-card__name">{card.name}</h3>
      <p className="deck-card__description">{card.description}</p>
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

function PairPanel(props: { summary: PairSummary; startDisabled: boolean; startLabel: string; onStart: () => void; onPutBack: () => void }): ReactElement {
  const { summary } = props;
  return (
    <section className="pair" data-testid="pair" aria-label="Your pair">
      <h3 className="pair__title">{`${summary.a.name} + ${summary.b.name}`}</h3>
      <p className="pair__score" data-testid="pair-score" data-score={String(summary.score.score)}>
        <span className="pair__score-label">Pair_Score </span>
        <span className="pair__score-value">{String(summary.score.score)}</span>
        <span className="pair__score-scale"> / 100</span>
      </p>
      <p className="pair__reason" data-testid="pair-reason">
        {summary.score.reason}
      </p>
      {summary.workedExample === null ? (
        <p className="pair__no-example" data-testid="no-worked-example">
          No worked example: a Dead_Card is on the slab. Start the Run and the lab will bury it at fetch with the real error.
        </p>
      ) : (
        <figure className="pair__example">
          <figcaption>Worked example</figcaption>
          <p data-testid="worked-example">{summary.workedExample}</p>
        </figure>
      )}
      <div className="pair__actions">
        <button type="button" className="pair__start" data-testid="start" disabled={props.startDisabled} onClick={props.onStart}>
          {props.startLabel}
        </button>
        <button type="button" className="pair__put-back" data-testid="deck-put-back" onClick={props.onPutBack}>
          Put both back
        </button>
      </div>
    </section>
  );
}
