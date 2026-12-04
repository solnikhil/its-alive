// The HUD's sound switches: the speaker (all sound, off until the visitor
// turns it on) and the music loop. Each is a toggle button with
// aria-pressed; the state also shows as ON / OFF. Each has its name as its
// aria-label too; below 640 px the visible name is set in compact system
// type (arcade.css).
//
// Test hooks: sound-toggle, music-toggle (aria-pressed).

import type { ReactElement } from "react";
import type { SoundSettings } from "./sound.ts";

export interface SoundControlsProps {
  readonly settings: SoundSettings;
  readonly onToggleSound: () => void;
  readonly onToggleMusic: () => void;
}

export function SoundControls({ settings, onToggleSound, onToggleMusic }: SoundControlsProps): ReactElement {
  const music = settings.on && settings.music;
  return (
    <div className="sound" role="group" aria-label="Sound">
      <button type="button" className="sound__toggle" data-testid="sound-toggle" data-on={settings.on ? "true" : "false"} aria-pressed={settings.on} aria-label="Sound" onClick={onToggleSound}>
        <span className="sound__speaker" aria-hidden="true" />
        <span className="sound__name">Sound</span>
        <span className="sound__state" aria-hidden="true">
          {settings.on ? "On" : "Off"}
        </span>
      </button>
      <button type="button" className="sound__toggle sound__toggle--music" data-testid="music-toggle" data-on={music ? "true" : "false"} aria-pressed={music} aria-label="Music" disabled={!settings.on} onClick={onToggleMusic}>
        <span className="sound__note" aria-hidden="true" />
        <span className="sound__name">Music</span>
        <span className="sound__state" aria-hidden="true">
          {music ? "On" : "Off"}
        </span>
      </button>
    </div>
  );
}
