// The burial scene (task 26.2; R22.9, R34.4, R40.4): when a Run is
// Buried, the Page shows its Tombstone outside the Locked_Frame with the
// Stage it died at, the failed check when there is one, and the full error
// text, written as text. Under reduced motion the stone stands still
// (verdict.css).
//
// Test hooks, read by tools/lib/gate-driver.ts and the e2e spec: tombstone
// (data-error-type, data-check), tombstone-stage, tombstone-check,
// tombstone-error.

import type { ReactElement } from "react";
import type { BuriedState } from "../run/controller.ts";
import { useReducedMotion } from "../reduced-motion.ts";
import "./verdict.css";

/** The arcade stamp slammed across the burial scene. */
export const GAME_OVER = "Game over";

export interface BurialSceneProps {
  readonly state: BuriedState;
}

export function BurialScene({ state }: BurialSceneProps): ReactElement {
  const reduced = useReducedMotion();
  return (
    <section className="burial" data-motion={reduced ? "reduced" : "full"} aria-label="Burial">
      <span className="burial__moon" aria-hidden="true" />
      <span className="burial__hills" aria-hidden="true" />
      <span className="burial__fence" aria-hidden="true" />
      <span className="burial__ghost" aria-hidden="true">
        <span className="burial__ghost-eyes" />
      </span>
      <p className="burial__kicker lab-tag">The Graveyard</p>
      <p className="burial__stamp verdict-stamp verdict-stamp--buried" data-testid="verdict-stamp" aria-hidden="true">
        {GAME_OVER}
      </p>
      <div className="burial__stone tombstone" data-testid="tombstone" data-error-type={state.errorType} data-check={state.check === null ? "" : String(state.check.number)} aria-label="Tombstone">
        <p className="tombstone__rip" aria-hidden="true">
          R.I.P.
        </p>
        <h2 className="tombstone__title">{state.runId === null ? "Here lies a creature that never began" : "Here lies a creature"}</h2>
        <p className="tombstone__line" data-testid="tombstone-stage">{`Stage: ${state.stage}`}</p>
        {state.check === null ? null : <p className="tombstone__line" data-testid="tombstone-check">{`Failed check ${String(state.check.number)}: ${state.check.name}`}</p>}
        <p className="tombstone__cause">Cause of death</p>
        <pre className="tombstone__error" data-testid="tombstone-error">
          {state.errorText}
        </pre>
        <span className="tombstone__grass" aria-hidden="true" />
      </div>
      <p className="burial__ground">{state.runId === null ? "The lab never opened a Run, so nothing goes to the Graveyard." : "Its Tombstone goes to the Graveyard. Pick two cards and try again."}</p>
    </section>
  );
}
