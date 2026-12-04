// The run screen's hold on the sound engine (./sound.ts): the visitor's
// saved choice, the two switches, and unlocking audio on a user gesture.
//
// With sound saved as on, the AudioContext still waits for the visitor's
// first click, key or tap on the page (capture-phase listeners on window),
// so no audio starts before a gesture.

import { useCallback, useEffect, useState } from "react";
import type { AudioHost, SoundEngine, SoundSettings, SoundStorage } from "./sound.ts";
import { createSoundEngine, readSoundSettings, writeSoundSettings } from "./sound.ts";

export interface SoundControl {
  readonly settings: SoundSettings;
  readonly engine: SoundEngine;
  /** The speaker: sound on or off. Call from a click; turning it on unlocks audio. */
  readonly toggleSound: () => void;
  /** The music loop, while sound is on. */
  readonly toggleMusic: () => void;
}

const GESTURES = ["click", "keydown", "touchend"] as const;

export function useSound(host: AudioHost | null, storage: SoundStorage | null): SoundControl {
  const [settings, setSettings] = useState<SoundSettings>(() => readSoundSettings(storage));
  const [engine] = useState<SoundEngine>(() => createSoundEngine(host, readSoundSettings(storage)));

  useEffect(
    () => () => {
      engine.dispose();
    },
    [engine],
  );

  useEffect(() => {
    if (!settings.on || host === null) return;
    const unlock = (): void => {
      engine.unlock();
    };
    for (const type of GESTURES) window.addEventListener(type, unlock, { capture: true });
    return () => {
      for (const type of GESTURES) window.removeEventListener(type, unlock, { capture: true });
    };
  }, [settings.on, engine, host]);

  const apply = useCallback(
    (next: SoundSettings) => {
      engine.setSettings(next);
      if (next.on) engine.unlock();
      writeSoundSettings(storage, next);
      setSettings(next);
    },
    [engine, storage],
  );

  const toggleSound = useCallback(() => {
    const next = { ...settings, on: !settings.on };
    apply(next);
    if (next.on) engine.play("coin");
  }, [apply, engine, settings]);

  const toggleMusic = useCallback(() => {
    apply({ ...settings, music: !settings.music });
  }, [apply, settings]);

  return { settings, engine, toggleSound, toggleMusic };
}
