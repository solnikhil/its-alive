// The HUD's level markers: TITLE · 1 · 2 · 3 · RESULT, the current one
// underlined (aria-current="step"). Each marker is a button for a scene the
// visitor may go back to (levels.ts canVisit); during a Run every marker is
// locked, so the screen follows the Run, and between Runs the scenes the
// last Run showed stay one press away.
//
// Test hooks: level-indicator; level-tab (data-level, data-current,
// data-open).

import { Fragment, type ReactElement } from "react";
import { LEVEL_INFO, LEVEL_ORDER, canVisit, type LevelId } from "./levels.ts";

export interface LevelIndicatorProps {
  readonly level: LevelId;
  readonly visited: ReadonlySet<LevelId>;
  readonly onGo: (level: LevelId) => void;
  /** True while a Run is under way: no marker can be pressed. Default false. */
  readonly locked?: boolean;
}

export function LevelIndicator({ level, visited, onGo, locked = false }: LevelIndicatorProps): ReactElement {
  return (
    <nav className="levels" aria-label="Levels" data-testid="level-indicator" data-locked={locked ? "true" : "false"}>
      <ol className="levels__list">
        {LEVEL_ORDER.map((id, index) => {
          const current = id === level;
          const open = canVisit(id, visited) && !locked;
          const info = LEVEL_INFO[id];
          const numbered = info.marker !== info.tab;
          return (
            <Fragment key={id}>
              {index === 0 ? null : (
                <li className="levels__dot" aria-hidden="true">
                  ·
                </li>
              )}
              <li className="levels__item">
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
                  {numbered ? (
                    <>
                      <span aria-hidden="true">{info.marker}</span>
                      <span className="lab-sr-only">{`${info.kicker}: ${info.tab}`}</span>
                    </>
                  ) : (
                    info.marker
                  )}
                </button>
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
