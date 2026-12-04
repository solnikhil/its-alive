// The ALIVE moment (task 26.2; R34.1-R34.3, R40.4), drawn by the Page
// outside the Locked_Frame, on STAGE CLEAR beside the playable tank:
//
// - The badge: a 72 px 6/6 seal that lands once in 300 ms the first time
//   the result is on screen (current; ../play-once.ts), the pair by the
//   Deck's card names with how it lived (first try, or after how many
//   repairs), and a CERTIFICATE button whose dialog lists the six ALIVE
//   checks, each marked passed (R34.3), with the attempt summary.
// - The celebration: IT'S ALIVE! over the pair's line for CELEBRATION_MS
//   (2.4 s, inside R34.1's 3 s), then it leaves; its timer runs on the
//   screen's clock. No full-screen overlay: the monitor's own verdict flash
//   is cabinet.css. Under reduced motion it draws the same words with no
//   animation at all (R34.2): data-motion="reduced", and verdict.css turns
//   every celebration animation off under the media query as well.
//
// Test hooks: celebration (data-motion), alive (data-attempt),
// alive-summary, alive-check, verdict-stamp, open-certificate,
// dialog-certificate.

import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { ALIVE_CHECK_NAMES, ALIVE_CHECK_NUMBERS } from "@its-alive/shared";
import { ArcadeDialog } from "../arcade/dialog.tsx";
import type { RunPair } from "../run/controller.ts";
import type { SessionClock } from "../run/session.ts";
import { pairName } from "./epitaph.ts";
import { usePlayOnce } from "../play-once.ts";
import { useReducedMotion } from "../reduced-motion.ts";
import "./verdict.css";

/** How long the celebration stays on screen (R34.1: at most 3 s). verdict.css times its animation to the same 2.4 s. */
export const CELEBRATION_MS = 2_400;

export const CELEBRATION_WORDS = "IT'S ALIVE!";

/** The seal on the badge: all six checks passed. */
export const ALIVE_SEAL = "6/6";

/** How long the seal takes to land (verdict.css `verdict-stamp`). */
export const SEAL_SLAM_MS = 300;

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
  /** Whether the badge's level is on screen; the seal lands only on its first showing. Default true. */
  readonly current?: boolean;
  /** Drawn over the pair's line: the celebration. */
  readonly children?: ReactNode;
  /** Where focus goes when the certificate closes and its button cannot take it. */
  readonly fallbackFocus?: () => HTMLElement | null;
}

/** What came alive and how: "Sunrise-Sunset + Cleveland Museum of Art: all six checks, after one repair." */
export function aliveSummary(attempt: number, pair: RunPair | null): string {
  const repairs = attempt === 0 ? "first try" : attempt === 1 ? "after one repair" : `after ${String(attempt)} repairs`;
  return pair === null ? `All six checks, ${repairs}.` : `${pairName(pair)}: all six checks, ${repairs}.`;
}

/** The attempt summary in the certificate: "Attempt 2 of 3 (1 revive used)." */
export function attemptSummary(attempt: number): string {
  const revives = attempt === 0 ? "no revive used" : attempt === 1 ? "1 revive used" : `${String(attempt)} revives used`;
  return `Lived on attempt ${String(attempt + 1)} of 3 (${revives}).`;
}

export function AliveBadge({ attempt, pair = null, current = true, children, fallbackFocus }: AliveBadgeProps): ReactElement {
  const settled = usePlayOnce({ key: "alive", active: current, durationMs: SEAL_SLAM_MS, playOnMount: true });
  const [open, setOpen] = useState(false);
  const dialogProps = fallbackFocus === undefined ? {} : { fallbackFocus };
  return (
    <section className="alive-badge" data-testid="alive" data-attempt={String(attempt)} data-settled={settled ? "true" : "false"} aria-label="ALIVE">
      <div className="alive-badge__head">
        <p className="alive-badge__stamp verdict-stamp verdict-stamp--alive" data-testid="verdict-stamp" aria-hidden="true">
          {ALIVE_SEAL}
        </p>
        <div className="alive-badge__line">
          <p className="alive-badge__summary" data-testid="alive-summary">
            {aliveSummary(attempt, pair)}
          </p>
          {children}
        </div>
      </div>
      <button
        type="button"
        className="arcade-button arcade-button--small alive-badge__open"
        data-testid="open-certificate"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
      >
        Certificate
      </button>
      <ArcadeDialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title="Certificate of life"
        testId="certificate"
        tone="green"
        keepMounted
        {...dialogProps}
      >
        <p className="alive-badge__attempts">{attemptSummary(attempt)}</p>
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
      </ArcadeDialog>
    </section>
  );
}
