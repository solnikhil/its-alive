// The attract screen: a stitched slab between two Tesla coils (inline SVG,
// an amber charge sweeping along the seam once each time the screen comes
// on, a steady line under reduced motion), the IT'S ALIVE! logo, the
// one-line pitch and PRESS START, which opens LEVEL 1 with the coin cue.
// Enter on the screen's heading presses it too (run-screen.tsx).
//
// Test hooks: screen-title, press-start, level-heading.

import type { ReactElement, Ref } from "react";
import { LEVEL_INFO } from "./levels.ts";

export interface TitleScreenProps {
  readonly current: boolean;
  readonly headingRef: Ref<HTMLHeadingElement>;
  readonly onStart: () => void;
}

export const PITCH = "Pick two APIs. Stitch a creature. See if it lives.";

/** The slab and its coils: 360 × 168, decoration only. */
function AttractArt(): ReactElement {
  return (
    <svg className="attract__art" viewBox="0 0 360 168" aria-hidden="true" focusable="false">
      {/* Coils: a stand, stacked rings and a ball on top. */}
      <g className="attract__coil">
        <rect x="18" y="150" width="44" height="12" />
        <rect x="30" y="58" width="20" height="92" />
        <rect className="attract__ring" x="22" y="74" width="36" height="8" />
        <rect className="attract__ring" x="22" y="94" width="36" height="8" />
        <rect className="attract__ring" x="22" y="114" width="36" height="8" />
        <rect className="attract__ring" x="22" y="134" width="36" height="8" />
        <rect className="attract__ball" x="26" y="34" width="28" height="24" />
      </g>
      <g className="attract__coil">
        <rect x="298" y="150" width="44" height="12" />
        <rect x="310" y="58" width="20" height="92" />
        <rect className="attract__ring" x="302" y="74" width="36" height="8" />
        <rect className="attract__ring" x="302" y="94" width="36" height="8" />
        <rect className="attract__ring" x="302" y="114" width="36" height="8" />
        <rect className="attract__ring" x="302" y="134" width="36" height="8" />
        <rect className="attract__ball" x="306" y="34" width="28" height="24" />
      </g>
      {/* Bolts from each coil to the slab. */}
      <path className="attract__bolt" d="M54 46 L86 62 L78 70 L112 92" />
      <path className="attract__bolt" d="M306 46 L274 62 L282 70 L248 92" />
      {/* The slab on its legs, two halves joined by a stitched seam. */}
      <rect className="attract__leg" x="104" y="128" width="12" height="34" />
      <rect className="attract__leg" x="244" y="128" width="12" height="34" />
      <rect className="attract__slab" x="88" y="100" width="92" height="28" />
      <rect className="attract__slab attract__slab--b" x="180" y="100" width="92" height="28" />
      <path className="attract__seam" d="M180 98 V130" />
      <path className="attract__stitches" d="M172 104 H188 M172 112 H188 M172 120 H188" />
      <path className="attract__charge" d="M88 114 H272" pathLength="100" />
    </svg>
  );
}

export function TitleScreen({ current, headingRef, onStart }: TitleScreenProps): ReactElement {
  return (
    <section className="level title-screen" data-testid="screen-title" data-level="title" hidden={!current} aria-labelledby="level-title-heading">
      <div className="attract">
        <AttractArt />
        <p className="attract__kicker">{LEVEL_INFO.title.kicker}</p>
        <h2 className="attract__logo" id="level-title-heading" ref={headingRef} tabIndex={-1} data-testid="level-heading">
          {LEVEL_INFO.title.title}
        </h2>
        <p className="attract__pitch">{PITCH}</p>
        <button type="button" className="arcade-button arcade-button--go attract__start" data-testid="press-start" onClick={onStart}>
          <span className="arcade-blink">Press start</span>
        </button>
        <p className="attract__hint" aria-hidden="true">
          Enter ⏎ to insert a coin
        </p>
      </div>
    </section>
  );
}
