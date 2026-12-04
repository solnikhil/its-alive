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
// - The badge, a compact certificate, says what came alive and how (the
//   pair by the Deck's card names, all six checks, first try or after how
//   many repairs), lists the six ALIVE checks, each marked passed (R34.3),
//   and carries a small 6/6 seal. The result
//   screen's heading says STAGE CLEAR; the seal does not repeat it. The
//   seal is slammed down once, the first time the badge is on screen
//   (current), and stands still on every later showing (../play-once.ts).
//
// Test hooks: celebration (data-motion), alive (data-attempt), alive-check,
// verdict-stamp.

import { useEffect, useState, type ReactElement } from "react";
import { ALIVE_CHECK_NAMES, ALIVE_CHECK_NUMBERS } from "@its-alive/shared";
import type { RunPair } from "../run/controller.ts";
import type { SessionClock } from "../run/session.ts";
import { pairName } from "./epitaph.ts";
import { usePlayOnce } from "../play-once.ts";
import { useReducedMotion } from "../reduced-motion.ts";
import "./verdict.css";

/** How long the celebration stays on screen (R34.1: at most 3 s). verdict.css times its animation to the same 2.4 s. */
export const CELEBRATION_MS = 2_400;

export const CELEBRATION_WORDS = "IT'S ALIVE!";

/** The seal on the certificate: all six checks passed. */
export const ALIVE_SEAL = "6/6";

/** How long the seal's slam takes (verdict.css `verdict-stamp`). */
export const SEAL_SLAM_MS = 500;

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
      <span className="celebration__bolt celebration__bolt--right" aria-hidden="true" />
    </div>
  );
}

export interface AliveBadgeProps {
  /** The Attempt that lived: 0, 1 or 2. */
  readonly attempt: number;
  /** The two cards that came alive together; null names no pair. */
  readonly pair?: RunPair | null;
  /** Whether the badge's level is on screen; the seal slams only on its first showing. Default true. */
  readonly current?: boolean;
}

/** What came alive and how: "Sunrise-Sunset + Cleveland Museum of Art: all six checks, after one repair." */
export function aliveSummary(attempt: number, pair: RunPair | null): string {
  const repairs = attempt === 0 ? "first try" : attempt === 1 ? "after one repair" : `after ${String(attempt)} repairs`;
  return pair === null ? `All six checks, ${repairs}.` : `${pairName(pair)}: all six checks, ${repairs}.`;
}

export function AliveBadge({ attempt, pair = null, current = true }: AliveBadgeProps): ReactElement {
  const settled = usePlayOnce({ key: "alive", active: current, durationMs: SEAL_SLAM_MS, playOnMount: true });
  return (
    <section className="alive-badge" data-testid="alive" data-attempt={String(attempt)} data-settled={settled ? "true" : "false"} aria-label="ALIVE">
      <div className="alive-badge__head">
        <div className="alive-badge__heading">
          <p className="alive-badge__kicker lab-tag">Certificate of life</p>
          <h2 className="alive-badge__title">ALIVE</h2>
        </div>
        <p className="alive-badge__stamp verdict-stamp verdict-stamp--alive" data-testid="verdict-stamp" aria-hidden="true">
          {ALIVE_SEAL}
        </p>
      </div>
      <p className="alive-badge__summary" data-testid="alive-summary">
        {aliveSummary(attempt, pair)}
      </p>
      <ol className="alive-badge__checks" aria-label="The six checks it passed">
        {ALIVE_CHECK_NUMBERS.map((check) => (
          <li key={check} className="alive-badge__check" data-testid="alive-check" data-check={String(check)}>
            <span className="alive-badge__mark" aria-hidden="true">
              ✓
            </span>
            {` ${String(check)}. ${ALIVE_CHECK_NAMES[check]}`}
            <span className="alive-badge__passed">: passed</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
