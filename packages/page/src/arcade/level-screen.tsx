// One level of the arcade: its kicker ("LEVEL 2"), its heading and an
// arcade prompt (blinking only when it asks for an action), then the
// level's content. Every level stays
// mounted for the whole page session, so the Deck keeps its picks and the
// Panels their text; the levels not on screen carry the hidden attribute.
// (The Locked_Frame is not inside any level: see run-screen.tsx.)
//
// The heading takes focus when its level comes on screen (tabIndex -1).
//
// Test hooks: screen-<level> (data-level), level-heading.

import type { ReactElement, ReactNode, Ref } from "react";
import { LEVEL_INFO, type LevelId } from "./levels.ts";

export interface LevelScreenProps {
  readonly id: LevelId;
  readonly current: boolean;
  readonly headingRef: Ref<HTMLHeadingElement>;
  /** The heading, when it is not the level's own title (the result's verdict). */
  readonly title?: string;
  /** The arcade prompt under the heading: INSERT TWO SPECIMENS and the like. */
  readonly prompt?: string | null;
  /** Whether the prompt blinks: only a prompt that asks the visitor to act (INSERT TWO SPECIMENS), never a passive status. Default false. */
  readonly promptBlinks?: boolean;
  /** The sentences a visitor needs to play the level. */
  readonly intro?: ReactNode;
  /** A tone for the heading: data-tone on the section (alive, buried); null for none. */
  readonly tone?: string | null;
  /** A button at the right of the heading's row (Back to result on a revisited level); null for none. */
  readonly action?: ReactNode;
  readonly children: ReactNode;
}

export function LevelScreen({ id, current, headingRef, title, prompt = null, promptBlinks = false, intro, tone = null, action, children }: LevelScreenProps): ReactElement {
  const info = LEVEL_INFO[id];
  const headingId = `level-${id}-heading`;
  return (
    <section className="level" data-testid={`screen-${id}`} data-level={id} data-tone={tone ?? undefined} hidden={!current} aria-labelledby={headingId}>
      {/* Two compact rows, so the level's content starts high: the kicker beside the heading, then the prompt beside the intro. */}
      <header className="level__header">
        <div className="level__headline">
          <p className="level__kicker">{info.kicker}</p>
          <h2 className="level__title" id={headingId} ref={headingRef} tabIndex={-1} data-testid="level-heading">
            {title ?? info.title}
          </h2>
          {action === undefined || action === null ? null : <div className="level__action">{action}</div>}
        </div>
        {prompt === null && intro === undefined ? null : (
          <div className="level__subline">
            {prompt === null ? null : (
              <p className={promptBlinks ? "level__prompt arcade-blink" : "level__prompt"} aria-hidden="true">
                {prompt}
              </p>
            )}
            {intro === undefined ? null : <div className="level__intro">{intro}</div>}
          </div>
        )}
      </header>
      {children}
    </section>
  );
}
