// The burial (task 26.2; R22.9, R34.4, R40.4), on GAME OVER outside the
// Locked_Frame: one moonlit 400 x 260 Tombstone with the pair by the Deck's
// card names (Creepster), the Stage's epitaph (Special Elite), BURIED · the
// failed check or Stage, and [n]/6 PASSED. The CAUSE OF DEATH dialog
// (opened from the scene's rail, run-screen.tsx) holds one plain sentence
// on which input or check failed (epitaph.ts), the Stage, the failed check
// and the full raw error text, as text. It is always in the document, so
// the gate's reader finds the error.
//
// The stone rises 16 px over 320 ms the first time the scene is on screen
// (current) and stands still on every later showing (../play-once.ts) and
// under reduced motion (verdict.css).
//
// Test hooks, read by tools/lib/gate-driver.ts and the e2e spec: tombstone
// (data-error-type, data-check), tombstone-stage, tombstone-check,
// tombstone-error; tombstone-epitaph, tombstone-why; verdict-stamp;
// dialog-cause.

import type { ReactElement } from "react";
import { ArcadeDialog } from "../arcade/dialog.tsx";
import { healthBar } from "../game/game.ts";
import type { BuriedState } from "../run/controller.ts";
import { usePlayOnce } from "../play-once.ts";
import { useReducedMotion } from "../reduced-motion.ts";
import { epitaphOf, pairName, whatFailed } from "./epitaph.ts";
import "./verdict.css";

/** The word before the cause on the stone. */
export const BURIED_STAMP = "Buried";

/** How long the stone's rise takes (verdict.css `lab-rise`). */
export const BURIAL_ENTRANCE_MS = 320;

export interface BurialSceneProps {
  readonly state: BuriedState;
  /** Whether the scene's level is on screen; it plays its entrance only on its first showing. Default true. */
  readonly current?: boolean;
  /** Whether the CAUSE OF DEATH dialog is open. Default false. */
  readonly causeOpen?: boolean;
  readonly onCloseCause?: () => void;
  /** Where focus goes when the dialog closes and its opener cannot take it. */
  readonly fallbackFocus?: () => HTMLElement | null;
}

const NOTHING = (): void => undefined;

export function BurialScene({ state, current = true, causeOpen = false, onCloseCause = NOTHING, fallbackFocus }: BurialSceneProps): ReactElement {
  const reduced = useReducedMotion();
  const settled = usePlayOnce({ key: "buried", active: current, durationMs: BURIAL_ENTRANCE_MS, playOnMount: true });
  const passed = healthBar(state).passed;
  const dialogProps = fallbackFocus === undefined ? {} : { fallbackFocus };
  return (
    <section className="burial" data-motion={reduced ? "reduced" : "full"} data-settled={settled ? "true" : "false"} aria-label="Burial">
      <span className="burial__moon" aria-hidden="true" />
      <span className="burial__hills" aria-hidden="true" />
      <div className="burial__stone tombstone" data-testid="tombstone" data-error-type={state.errorType} data-check={state.check === null ? "" : String(state.check.number)} aria-label="Tombstone">
        <p className="tombstone__rip" aria-hidden="true">
          R.I.P.
        </p>
        <h2 className="tombstone__title">{`Here lies ${pairName(state.pair)}`}</h2>
        <p className="tombstone__epitaph" data-testid="tombstone-epitaph">
          {epitaphOf(state.stage)}
        </p>
        <p className="tombstone__meta">
          <span className="verdict-stamp verdict-stamp--buried" data-testid="verdict-stamp">
            {BURIED_STAMP}
          </span>
          <span aria-hidden="true">{" · "}</span>
          {state.check === null ? <span>{`Stage: ${state.stage}`}</span> : <span data-testid="tombstone-check">{`Failed check ${String(state.check.number)}: ${state.check.name}`}</span>}
        </p>
        <p className="tombstone__passed">{`${String(passed)}/6 passed`}</p>
      </div>
      <ArcadeDialog open={causeOpen} onClose={onCloseCause} title="Cause of death" testId="cause" tone="red" keepMounted {...dialogProps}>
        <p className="cause__why" data-testid="tombstone-why">
          {whatFailed(state)}
        </p>
        <p className="cause__meta">
          <span data-testid="tombstone-stage">{`Stage: ${state.stage}`}</span>
          {state.check === null ? null : <span>{` · Failed check ${String(state.check.number)}: ${state.check.name}`}</span>}
        </p>
        <pre className="cause__error tombstone__error" data-testid="tombstone-error">
          {state.errorText}
        </pre>
      </ArcadeDialog>
    </section>
  );
}
