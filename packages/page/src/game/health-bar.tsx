// The check gate on LEVEL 3 (named the health bar since the game restyle):
// six tiles, one per ALIVE check, at least 64 px high, each with its number
// (P 1.25) and the check's name (sans 1). While the checks run the tiles
// are outlined; on the verdict the passed tiles light one after another,
// 200 ms apart, with the check blips (marked ✓), the failed tile shows ✕
// and the unreached ones a dash. Under them, [n]/6 PASSED and the failed
// check's name.
//
// Test hooks: health-bar (data-health, data-passed, data-failed-check,
// data-settled), health-segment (data-check, data-segment), health-text.
//
// Motion (game.css): the reveal runs once, 1.4 s in all, the first time the
// verdict is on screen (current), and the words say 6/6 PASSED only once it
// has finished; on a later showing the tiles stand lit (data-settled,
// ../play-once.ts). Under reduced motion every tile shows at once.

import type { ReactElement } from "react";
import type { ControllerState } from "../run/controller.ts";
import { usePlayOnce } from "../play-once.ts";
import { describeHealth, healthBar, type SegmentStatus } from "./game.ts";
import "./game.css";

/** How long the reveal takes: six tiles 0.2 s apart, 0.4 s each (game.css). */
export const HEALTH_FILL_MS = 1_400;

/** What the gate says while its tiles are still lighting. */
export const HEALTH_FILLING = "Charging…";

/** The mark on a tile: ✓ passed, ✕ failed, a dash for a check never reached. */
export function tileMark(status: SegmentStatus): string {
  switch (status) {
    case "full":
      return "✓";
    case "flatline":
      return "✕";
    case "dead":
      return "–";
    case "empty":
    case "charging":
      return "";
  }
}

export interface HealthBarProps {
  readonly state: ControllerState;
  /** Whether the gate's level is on screen. Default true. */
  readonly current?: boolean;
}

export function HealthBar({ state, current = true }: HealthBarProps): ReactElement {
  const bar = healthBar(state);
  const settled = usePlayOnce({ key: bar.status, active: current, durationMs: HEALTH_FILL_MS, playOnMount: true });
  const text = bar.status === "full" && !settled ? HEALTH_FILLING : describeHealth(bar);
  return (
    <div className="health" data-testid="health-bar" data-health={bar.status} data-passed={String(bar.passed)} data-failed-check={bar.failedCheck === null ? "" : String(bar.failedCheck)} data-settled={settled ? "true" : "false"}>
      <ol className="health__segments" aria-label="The six ALIVE checks">
        {bar.segments.map((segment) => (
          <li key={segment.check} className="health__segment" data-testid="health-segment" data-check={String(segment.check)} data-segment={segment.status}>
            <span className="health__number" aria-hidden="true">
              {String(segment.check)}
            </span>
            <span className="health__name" aria-hidden="true">
              {segment.name}
            </span>
            <span className="health__mark" aria-hidden="true">
              {tileMark(segment.status)}
            </span>
            <span className="lab-sr-only">{`Check ${String(segment.check)}, ${segment.name}: ${segment.status}`}</span>
          </li>
        ))}
      </ol>
      <p className="health__text" data-testid="health-text">
        {text}
      </p>
    </div>
  );
}
