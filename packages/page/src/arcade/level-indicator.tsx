// The level indicator across the top of the HUD: every level, the current
// one marked (aria-current="step"), and a button for each level the visitor
// may go back to (levels.ts canVisit). A finished Run's lab notes stay one
// press away.
//
// Test hooks: level-indicator; level-tab (data-level, data-current,
// data-open).

import type { ReactElement } from "react";
import { LEVEL_INFO, LEVEL_ORDER, canVisit, type LevelId } from "./levels.ts";

export interface LevelIndicatorProps {
  readonly level: LevelId;
  readonly visited: ReadonlySet<LevelId>;
  readonly onGo: (level: LevelId) => void;
}

/** "▶", "1", "2", "3", "★": what the tab shows above its name. */
function markOf(id: LevelId): string {
  if (id === "title") return "▶";
  if (id === "result") return "★";
  return String(LEVEL_ORDER.indexOf(id));
}

export function LevelIndicator({ level, visited, onGo }: LevelIndicatorProps): ReactElement {
  return (
    <nav className="levels" aria-label="Levels" data-testid="level-indicator">
      <ol className="levels__list">
        {LEVEL_ORDER.map((id) => {
          const current = id === level;
          const open = canVisit(id, visited);
          const numbered = id !== "title" && id !== "result";
          return (
            <li key={id} className="levels__item">
              <button
                type="button"
                className="levels__tab"
                data-testid="level-tab"
                data-level={id}
                data-current={current ? "true" : "false"}
                data-open={open ? "true" : "false"}
                aria-current={current ? "step" : undefined}
                disabled={!open}
                onClick={() => {
                  onGo(id);
                }}
              >
                <span className="levels__mark" aria-hidden="true">
                  {markOf(id)}
                </span>
                <span className="levels__name">
                  {numbered ? <span className="lab-sr-only">{`${LEVEL_INFO[id].kicker}: `}</span> : null}
                  {LEVEL_INFO[id].tab}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
