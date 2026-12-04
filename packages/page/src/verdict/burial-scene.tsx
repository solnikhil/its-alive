// The burial scene (task 26.2; R22.9, R34.4, R40.4): when a Run is
// Buried, the Page shows its Tombstone outside the Locked_Frame, written as
// text: the pair by the Deck's card names, an epitaph for the Stage in the
// operating table's words, one plain sentence on which input or check
// failed (epitaph.ts), and the full error text under "Cause of death". The
// Stage's and the failed check's system names stay on the stone as a quiet
// line. Under reduced motion the stone stands still (verdict.css).
//
// The result screen's heading says GAME OVER; the stamp above the stone says
// BURIED, in the flow, so it never covers the Tombstone's text. The stone's
// rise, the ghost and the stamp play once, the first time the scene is on
// screen (current), and stand still on every later showing (../play-once.ts).
//
// Test hooks, read by tools/lib/gate-driver.ts and the e2e spec: tombstone
// (data-error-type, data-check), tombstone-stage, tombstone-check,
// tombstone-error; tombstone-epitaph, tombstone-why; verdict-stamp.

import type { ReactElement } from "react";
import type { BuriedState } from "../run/controller.ts";
import { usePlayOnce } from "../play-once.ts";
import { useReducedMotion } from "../reduced-motion.ts";
import { epitaphOf, pairName, whatFailed } from "./epitaph.ts";
import "./verdict.css";

/** The stamp above the Tombstone. */
export const BURIED_STAMP = "Buried";

/** How long the burial's entrance takes: the ghost's 3 s rise is the longest (verdict.css). */
export const BURIAL_ENTRANCE_MS = 3_000;

export interface BurialSceneProps {
  readonly state: BuriedState;
  /** Whether the scene's level is on screen; it plays its entrance only on its first showing. Default true. */
  readonly current?: boolean;
}

export function BurialScene({ state, current = true }: BurialSceneProps): ReactElement {
  const reduced = useReducedMotion();
  const settled = usePlayOnce({ key: "buried", active: current, durationMs: BURIAL_ENTRANCE_MS, playOnMount: true });
  return (
    <section className="burial" data-motion={reduced ? "reduced" : "full"} data-settled={settled ? "true" : "false"} aria-label="Burial">
      <span className="burial__moon" aria-hidden="true" />
      <span className="burial__hills" aria-hidden="true" />
      <span className="burial__fence" aria-hidden="true" />
      <span className="burial__ghost" aria-hidden="true">
        <span className="burial__ghost-eyes" />
      </span>
      <p className="burial__kicker lab-tag">The Graveyard</p>
      <p className="burial__stamp verdict-stamp verdict-stamp--buried" data-testid="verdict-stamp" aria-hidden="true">
        {BURIED_STAMP}
      </p>
      <div className="burial__stone tombstone" data-testid="tombstone" data-error-type={state.errorType} data-check={state.check === null ? "" : String(state.check.number)} aria-label="Tombstone">
        <p className="tombstone__rip" aria-hidden="true">
          R.I.P.
        </p>
        <h2 className="tombstone__title">{`Here lies ${pairName(state.pair)}`}</h2>
        <p className="tombstone__epitaph" data-testid="tombstone-epitaph">
          {epitaphOf(state.stage)}
        </p>
        <p className="tombstone__why" data-testid="tombstone-why">
          {whatFailed(state)}
        </p>
        <p className="tombstone__meta">
          <span data-testid="tombstone-stage">{`Stage: ${state.stage}`}</span>
          {state.check === null ? null : (
            <>
              <span aria-hidden="true">{" · "}</span>
              <span data-testid="tombstone-check">{`Failed check ${String(state.check.number)}: ${state.check.name}`}</span>
            </>
          )}
        </p>
        <p className="tombstone__cause">Cause of death</p>
        <pre className="tombstone__error" data-testid="tombstone-error">
          {state.errorText}
        </pre>
        <span className="tombstone__grass" aria-hidden="true" />
      </div>
      <p className="burial__ground">{state.runId === null ? "The lab never opened a Run for this pair. Pick two cards and try again." : "Pick two cards and try again."}</p>
    </section>
  );
}
