// The HUD across the top of the monitor's screen, 64 px at the 1280 x 720
// reference size: SCORE and HI on the left; the level markers and
// TRY n/3 · CONTINUES n in the middle; SFX, MUSIC and CREDITS on the right.
// The scores are six digits (../game/game.ts formatScore). The short live
// status sits on the screen's bottom rail, not here (run-screen.tsx).
//
// Test hooks: hud, hud-score, hud-high, hud-tries; level-indicator and
// level-tab (level-indicator.tsx); sound-toggle and music-toggle
// (sound-controls.tsx); credits-toggle (../credits/credits-footer.tsx).

import type { ReactElement, ReactNode } from "react";
import { formatScore, triesLabel } from "../game/game.ts";
import { LevelIndicator } from "./level-indicator.tsx";
import type { LevelId } from "./levels.ts";
import { SoundControls } from "./sound-controls.tsx";
import type { SoundSettings } from "./sound.ts";

export interface HudProps {
  readonly score: number;
  readonly high: number;
  readonly level: LevelId;
  readonly visited: ReadonlySet<LevelId>;
  /** During a Run the markers are locked. */
  readonly locked: boolean;
  /** The Run's Attempt (0, 1 or 2), or null before a Run. */
  readonly attempt: number | null;
  readonly onGo: (level: LevelId) => void;
  readonly sound: SoundSettings;
  readonly onToggleSound: () => void;
  readonly onToggleMusic: () => void;
  /** The CREDITS button and its dialog. */
  readonly credits: ReactNode;
}

export function Hud({ score, high, level, visited, locked, attempt, onGo, sound, onToggleSound, onToggleMusic, credits }: HudProps): ReactElement {
  return (
    <header className="hud" data-testid="hud">
      <h1 className="lab-sr-only">IT&apos;S ALIVE! The Frankenstein API lab</h1>
      <dl className="hud__scores">
        <div className="hud__score">
          <dt className="hud__label">Score</dt>
          <dd className="hud__digits" data-testid="hud-score">
            {formatScore(score)}
          </dd>
        </div>
        <div className="hud__score hud__score--high">
          <dt className="hud__label">Hi</dt>
          <dd className="hud__digits" data-testid="hud-high">
            {formatScore(high)}
          </dd>
        </div>
      </dl>
      <div className="hud__middle">
        <LevelIndicator level={level} visited={visited} onGo={onGo} locked={locked} />
        <p className="hud__tries" data-testid="hud-tries" data-attempt={attempt === null ? "" : String(attempt)}>
          {triesLabel(attempt)}
        </p>
      </div>
      <div className="hud__controls">
        <SoundControls settings={sound} onToggleSound={onToggleSound} onToggleMusic={onToggleMusic} />
        {credits}
      </div>
    </header>
  );
}
