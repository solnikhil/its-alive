// The ALIVE moment (task 26.2; R34.1-R34.3, R40.4): the "IT'S ALIVE!"
// celebration and the ALIVE badge, both drawn by the Page outside the
// Locked_Frame.
//
// - The celebration shows for CELEBRATION_MS (2.4 s, inside R34.1's 3 s)
//   and then leaves the page; its timer runs on the screen's clock. Its
//   animation (verdict.css) grows the words in and pulses their glow twice,
//   slowly, with no flashing.
// - Under reduced motion it draws the same words with a static glow and no
//   animation at all (R34.2): data-motion="reduced", and verdict.css turns
//   every celebration animation off under the media query as well.
// - The badge lists the six ALIVE checks, each marked passed (R34.3).
//
// Test hooks: celebration (data-motion), alive (data-attempt), alive-check.

import { useEffect, useState, type ReactElement } from "react";
import { ALIVE_CHECK_NAMES, ALIVE_CHECK_NUMBERS } from "@its-alive/shared";
import type { SessionClock } from "../run/session.ts";
import { useReducedMotion } from "../reduced-motion.ts";
import "./verdict.css";

/** How long the celebration stays on screen (R34.1: at most 3 s). verdict.css times its animation to the same 2.4 s. */
export const CELEBRATION_MS = 2_400;

export const CELEBRATION_WORDS = "IT'S ALIVE!";

/** The arcade stamp on the celebration and the ALIVE badge. */
export const STAGE_CLEAR = "Stage clear";

export interface CelebrationProps {
  readonly clock: Pick<SessionClock, "setTimer" | "clearTimer">;
}

export function Celebration({ clock }: CelebrationProps): ReactElement | null {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = clock.setTimer(() => {
      setShown(false);
    }, CELEBRATION_MS);
    return () => {
      clock.clearTimer(timer);
    };
  }, [clock]);
  if (!shown) return null;
  return (
    <div className="celebration" data-testid="celebration" data-motion={reduced ? "reduced" : "full"} role="status">
      <span className="celebration__ring" aria-hidden="true" />
      <span className="celebration__ring celebration__ring--late" aria-hidden="true" />
      <span className="celebration__bolt celebration__bolt--left" aria-hidden="true" />
      <p className="celebration__words">{CELEBRATION_WORDS}</p>
      <p className="celebration__stamp verdict-stamp verdict-stamp--alive" aria-hidden="true">
        {STAGE_CLEAR}
      </p>
      <span className="celebration__bolt celebration__bolt--right" aria-hidden="true" />
    </div>
  );
}

export interface AliveBadgeProps {
  /** The Attempt that lived: 0, 1 or 2. */
  readonly attempt: number;
}

export function AliveBadge({ attempt }: AliveBadgeProps): ReactElement {
  const repairs = attempt === 0 ? "first try" : attempt === 1 ? "after one repair" : `after ${String(attempt)} repairs`;
  return (
    <section className="alive-badge" data-testid="alive" data-attempt={String(attempt)} aria-label="ALIVE">
      <span className="alive-badge__seal" aria-hidden="true" />
      <p className="alive-badge__stamp verdict-stamp verdict-stamp--alive" data-testid="verdict-stamp" aria-hidden="true">
        {STAGE_CLEAR}
      </p>
      <p className="alive-badge__kicker lab-tag">Certificate of life</p>
      <h2 className="alive-badge__title">ALIVE</h2>
      <p className="alive-badge__summary">{`It passed all six checks, ${repairs}.`}</p>
      <ol className="alive-badge__checks" aria-label="The six checks it passed">
        {ALIVE_CHECK_NUMBERS.map((check) => (
          <li key={check} className="alive-badge__check" data-testid="alive-check" data-check={String(check)}>
            <span className="alive-badge__mark" aria-hidden="true">
              ✓
            </span>
            {` ${String(check)}. ${ALIVE_CHECK_NAMES[check]}: passed`}
          </li>
        ))}
      </ol>
    </section>
  );
}
