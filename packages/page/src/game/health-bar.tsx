// The six-segment health bar (game restyle): one segment per ALIVE check.
// On ALIVE the segments fill one after another; on a burial at a check the
// bar flatlines there, with the passed checks still lit before it.
//
// Test hooks: health-bar (data-health, data-passed, data-failed-check,
// data-settled), health-segment (data-check, data-segment), health-text.
//
// Motion (game.css): the fill runs once, 1.4 s in all, the first time the
// verdict is on screen (current), and the words say full health only once
// it has finished; on a later showing the bar stands filled (data-settled,
// ../play-once.ts). The charging pulse runs while the checks run. All of it
// is off under reduced motion, where the bar is settled at once.

import type { ReactElement } from "react";
import type { ControllerState } from "../run/controller.ts";
import { usePlayOnce } from "../play-once.ts";
import { describeHealth, healthBar } from "./game.ts";
import "./game.css";

/** How long the fill or the flatline takes: six segments 0.2 s apart, 0.4 s each (game.css). */
export const HEALTH_FILL_MS = 1_400;

/** What the bar says while its segments are still filling. */
export const HEALTH_FILLING = "Charging…";

export interface HealthBarProps {
  readonly state: ControllerState;
  /** Whether the bar's level is on screen. Default true. */
  readonly current?: boolean;
}

export function HealthBar({ state, current = true }: HealthBarProps): ReactElement {
  const bar = healthBar(state);
  const settled = usePlayOnce({ key: bar.status, active: current, durationMs: HEALTH_FILL_MS, playOnMount: true });
  const text = bar.status === "full" && !settled ? HEALTH_FILLING : describeHealth(bar);
  return (
    <div className="health" data-testid="health-bar" data-health={bar.status} data-passed={String(bar.passed)} data-failed-check={bar.failedCheck === null ? "" : String(bar.failedCheck)} data-settled={settled ? "true" : "false"}>
      <div className="health__head">
        <p className="health__label" aria-hidden="true">
          HP
        </p>
        <p className="health__text" data-testid="health-text">
          {text}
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
