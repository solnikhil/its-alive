// The title screen: the wordmark, the one-line pitch, the three-step
// how-to and PRESS START, which opens LEVEL 1. The session scoreboard sits
// in the HUD above it.
//
// Test hooks: screen-title, press-start.

import type { ReactElement, Ref } from "react";
import { LEVEL_INFO } from "./levels.ts";

export interface TitleScreenProps {
  readonly current: boolean;
  readonly headingRef: Ref<HTMLHeadingElement>;
  readonly onStart: () => void;
}

export const PITCH = "Match two free APIs. The lab stitches a creature from their live data and checks whether it lives.";

export const HOW_TO: readonly string[] = ["Pick two API cards from the Morgue", "A model stitches a creature from their live data", "Six checks: ALIVE, or buried in the Graveyard"];

export function TitleScreen({ current, headingRef, onStart }: TitleScreenProps): ReactElement {
  return (
    <section className="level title-screen" data-testid="screen-title" data-level="title" hidden={!current} aria-labelledby="level-title-heading">
      <p className="level__kicker">{LEVEL_INFO.title.kicker}</p>
      <p className="title-screen__wordmark" aria-hidden="true">
        <span className="title-screen__bolt" />
        <span className="title-screen__word">IT&apos;S ALIVE!</span>
        <span className="title-screen__bolt title-screen__bolt--right" />
      </p>
      <h2 className="title-screen__heading" id="level-title-heading" ref={headingRef} tabIndex={-1} data-testid="level-heading">
        {LEVEL_INFO.title.title}
      </h2>
      <p className="title-screen__pitch">{PITCH}</p>
      <ol className="title-screen__how" aria-label="How it works">
        {HOW_TO.map((step, index) => (
          <li key={step} className="title-screen__step">
            <span className="title-screen__step-number" aria-hidden="true">
              {String(index + 1)}
            </span>
            {step}
          </li>
        ))}
      </ol>
      <p className="title-screen__checks">A creature that passes all six checks is declared ALIVE; one that fails is buried with its cause of death.</p>
      <button type="button" className="arcade-button arcade-button--go title-screen__start" data-testid="press-start" onClick={onStart}>
        <span className="arcade-blink">Press start</span>
      </button>
    </section>
  );
}
