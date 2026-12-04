// The six-segment health bar (game restyle): one segment per ALIVE check.
// On ALIVE the segments fill one after another; on a burial at a check the
// bar flatlines there, with the passed checks still lit before it.
//
// Test hooks: health-bar (data-health, data-passed, data-failed-check),
// health-segment (data-check, data-segment), health-text.
//
// Motion (game.css): the fill runs once, 1.5 s in all; the charging pulse
// runs while the checks run. Both are off under reduced motion.

import type { ReactElement } from "react";
import type { ControllerState } from "../run/controller.ts";
import { describeHealth, healthBar } from "./game.ts";
import "./game.css";

export function HealthBar({ state }: { readonly state: ControllerState }): ReactElement {
  const bar = healthBar(state);
  return (
    <div className="health" data-testid="health-bar" data-health={bar.status} data-passed={String(bar.passed)} data-failed-check={bar.failedCheck === null ? "" : String(bar.failedCheck)}>
      <div className="health__head">
        <p className="health__label" aria-hidden="true">
          HP
        </p>
        <p className="health__text" data-testid="health-text">
          {describeHealth(bar)}
        </p>
      </div>
      <ol className="health__segments" aria-label="The six ALIVE checks">
        {bar.segments.map((segment) => (
          <li key={segment.check} className="health__segment" data-testid="health-segment" data-check={String(segment.check)} data-segment={segment.status} title={`${String(segment.check)}. ${segment.name}`}>
            <span className="health__number" aria-hidden="true">
              {String(segment.check)}
            </span>
            <span className="lab-sr-only">{`Check ${String(segment.check)}, ${segment.name}: ${segment.status}`}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
