// The arcade's sound (Monster Lab Arcade, 4 Dec 2026): every sound is
// synthesized with the Web Audio API from oscillators and gain envelopes,
// through one gentle low-pass filter. No audio files, no network, no
// dependencies.
//
// Rules:
// - Sound starts OFF, and so does the music. The visitor turns sound on
//   with the HUD's speaker toggle (the effects) and the music with its own
//   switch; both choices persist in localStorage under SOUND_KEY.
// - Off is immediate: the master and music levels drop to zero at once, so
//   notes already scheduled ahead fall silent too.
// - No AudioContext exists before a user gesture: the engine creates it
//   only in unlock(), which the Page calls from a click or key handler.
// - Where AudioContext is missing (Node tests, old browsers) or any audio
//   call throws, the engine does nothing. Sound is decoration; it never
//   throws into the Page.
//
// The music is a 16-step chiptune loop (square lead, triangle bass), kept
// a short way ahead of the audio clock by a timer. Effects: card pick and
// skip, coin (PRESS START), start, one blip per passed check, REVIVE, the
// ALIVE fanfare and GAME OVER.

// ---------------------------------------------------------------------------
// The slice of Web Audio the engine uses

export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, time: number): unknown;
  linearRampToValueAtTime(value: number, time: number): unknown;
  exponentialRampToValueAtTime(value: number, time: number): unknown;
  cancelScheduledValues(time: number): unknown;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): unknown;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export interface OscillatorNodeLike extends AudioNodeLike {
  type: OscillatorType;
  readonly frequency: AudioParamLike;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType;
  readonly frequency: AudioParamLike;
  readonly Q: AudioParamLike;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly destination: AudioNodeLike;
  readonly state: string;
  createOscillator(): OscillatorNodeLike;
  createGain(): GainNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

/** What the engine needs from its surroundings. */
export interface AudioHost {
  /** A new AudioContext, or null where there is none. Called only from a user gesture. */
  createContext(): AudioContextLike | null;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

interface AudioWindow {
  readonly AudioContext?: new () => AudioContextLike;
  readonly webkitAudioContext?: new () => AudioContextLike;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

/** The browser's Web Audio, or a host whose createContext gives null where it is missing. */
export function browserAudioHost(win: unknown): AudioHost {
  const w = win as AudioWindow;
  return {
    createContext: () => {
      const Context = w.AudioContext ?? w.webkitAudioContext;
      return Context === undefined ? null : new Context();
    },
    setTimer: (callback, ms) => w.setTimeout(callback, ms),
    clearTimer: (handle) => {
      if (typeof handle === "number") w.clearTimeout(handle);
    },
  };
}

// ---------------------------------------------------------------------------
// Settings

export interface SoundSettings {
  /** The master switch: no sound at all while false. */
  readonly on: boolean;
  /** The background loop, when sound is on. */
  readonly music: boolean;
}

/** The localStorage key. The value is `{"on":bool,"music":bool}`. */
export const SOUND_KEY = "its-alive:sound";

/** A new visitor: no sound, and turning sound on gives the effects only; the music loop is its own choice. */
export const DEFAULT_SOUND: SoundSettings = Object.freeze({ on: false, music: false });

export type SoundStorage = Pick<Storage, "getItem" | "setItem">;

/** Reads the visitor's choice; anything missing or malformed gives the default, sound and music off. A saved choice is kept as it was. */
export function readSoundSettings(storage: SoundStorage | null): SoundSettings {
  if (storage === null) return DEFAULT_SOUND;
  try {
    const raw = storage.getItem(SOUND_KEY);
    if (raw === null) return DEFAULT_SOUND;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_SOUND;
    const record = parsed as Record<string, unknown>;
    const on = Object.hasOwn(record, "on") && record.on === true;
    const music = Object.hasOwn(record, "music") && record.music === true;
    return { on, music };
  } catch {
    return DEFAULT_SOUND;
  }
}

/** Saves the visitor's choice; a storage that refuses the write keeps it for this page only. */
export function writeSoundSettings(storage: SoundStorage | null, settings: SoundSettings): void {
  try {
    storage?.setItem(SOUND_KEY, JSON.stringify({ on: settings.on, music: settings.music }));
  } catch {
    // The choice stays in memory for this page.
  }
}

// ---------------------------------------------------------------------------
// Notes

export type SoundEffect = "pick" | "skip" | "coin" | "start" | "check" | "revive" | "alive" | "gameover";

/** The six check blips, rising: C5 D5 E5 F5 G5 A5. */
const CHECK_NOTES = [72, 74, 76, 77, 79, 81] as const;

/** The seconds between check blips: the HP bar's 0.2 s stagger (game.css). */
export const CHECK_BLIP_SPACING_S = 0.2;

/** The loop: 16 eighth notes at 132 BPM, in A minor. null rests. MIDI note numbers. */
const MUSIC_STEP_S = 60 / 132 / 2;
const LEAD: readonly (number | null)[] = [69, 72, 76, 74, 72, 71, 72, null, 68, 71, 76, 74, 72, 71, 68, null];
const BASS: readonly (number | null)[] = [45, null, 57, null, 45, null, 57, null, 40, null, 52, null, 40, null, 52, null];
/** How far ahead of the audio clock the loop is scheduled, and how often the timer tops it up. */
const MUSIC_LOOKAHEAD_S = 0.5;
const MUSIC_TICK_MS = 200;

export function midiToHz(note: number): number {
  return 440 * 2 ** ((note - 69) / 12);
}

export const MASTER_GAIN = 0.5;
const EFFECTS_GAIN = 0.32;
export const MUSIC_GAIN = 0.09;

/**
 * Everything passes a gentle low-pass filter before the speakers: square
 * waves are bright, and this keeps their upper harmonics from turning
 * shrill. The effects' highest notes stay under 1 kHz.
 */
export const LOW_PASS_HZ = 2_200;

// ---------------------------------------------------------------------------
// The engine

export interface SoundEngine {
  /** Applies the visitor's choice: starts or stops the music, silences everything when off. */
  setSettings(settings: SoundSettings): void;
  /** Creates or resumes the AudioContext. Call only from a user gesture; does nothing while sound is off. */
  unlock(): void;
  /** Plays one effect now, if sound is on and unlocked. */
  play(effect: SoundEffect): void;
  /** Plays `count` rising check blips, one per passed check, then `finale`. */
  playChecks(count: number, finale: SoundEffect | null): void;
  /** True once an AudioContext exists. */
  isUnlocked(): boolean;
  /** Stops the music and closes the AudioContext; a later unlock() starts afresh. */
  dispose(): void;
}

interface Tone {
  readonly type: OscillatorType;
  /** Hz at the start. */
  readonly from: number;
  /** Hz at the end, for a sweep. */
  readonly to?: number;
  /** Seconds from now. */
  readonly at: number;
  /** Seconds. */
  readonly length: number;
  readonly gain: number;
}

/** The effects as tones, `at` relative to when they are played. */
function effectTones(effect: SoundEffect, checkIndex = 0): readonly Tone[] {
  switch (effect) {
    case "pick":
      return [{ type: "square", from: 392, to: 784, at: 0, length: 0.09, gain: 0.5 }];
    case "skip":
      return [{ type: "square", from: 330, to: 165, at: 0, length: 0.1, gain: 0.4 }];
    case "coin":
      return [
        { type: "square", from: 659, at: 0, length: 0.07, gain: 0.45 },
        { type: "square", from: 988, at: 0.07, length: 0.32, gain: 0.45 },
      ];
    case "start":
      return [
        { type: "square", from: 220, to: 660, at: 0, length: 0.28, gain: 0.4 },
        { type: "triangle", from: 110, to: 440, at: 0, length: 0.32, gain: 0.6 },
      ];
    case "check":
      return [{ type: "square", from: midiToHz(CHECK_NOTES[Math.max(0, Math.min(CHECK_NOTES.length - 1, checkIndex))] ?? 72), at: 0, length: 0.1, gain: 0.4 }];
    case "revive":
      return [
        ...[60, 64, 67, 72].map((note, i): Tone => ({ type: "triangle", from: midiToHz(note), at: i * 0.06, length: 0.07, gain: 0.6 })),
        { type: "sawtooth", from: 200, to: 800, at: 0.24, length: 0.3, gain: 0.25 },
      ];
    case "alive":
      return [
        ...[72, 76, 79].map((note, i): Tone => ({ type: "square", from: midiToHz(note), at: i * 0.12, length: 0.11, gain: 0.45 })),
        { type: "square", from: midiToHz(79), at: 0.36, length: 0.6, gain: 0.45 },
        { type: "triangle", from: midiToHz(48), at: 0.36, length: 0.7, gain: 0.7 },
      ];
    case "gameover":
      return [
        ...[67, 66, 65].map((note, i): Tone => ({ type: "square", from: midiToHz(note), at: i * 0.22, length: 0.2, gain: 0.4 })),
        { type: "square", from: midiToHz(64), at: 0.66, length: 0.7, gain: 0.4 },
        { type: "sawtooth", from: 110, to: 55, at: 0.66, length: 0.9, gain: 0.3 },
      ];
  }
}

export function createSoundEngine(host: AudioHost | null, initial: SoundSettings = DEFAULT_SOUND): SoundEngine {
  let settings = initial;
  let context: AudioContextLike | null = null;
  let masterBus: GainNodeLike | null = null;
  let effectsBus: GainNodeLike | null = null;
  let musicBus: GainNodeLike | null = null;
  let musicTimer: unknown = null;
  let nextStepAt = 0;
  let step = 0;

  /** Audio is decoration: a failure in it never reaches the Page. */
  const quietly = (work: () => void): void => {
    try {
      work();
    } catch {
      // No sound this time.
    }
  };

  const tone = (bus: GainNodeLike, t: Tone, base: number): void => {
    if (context === null) return;
    const start = base + t.at;
    const end = start + t.length;
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    oscillator.type = t.type;
    oscillator.frequency.setValueAtTime(t.from, start);
    if (t.to !== undefined) oscillator.frequency.exponentialRampToValueAtTime(t.to, end);
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.linearRampToValueAtTime(t.gain, start + 0.005);
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(envelope);
    envelope.connect(bus);
    oscillator.start(start);
    oscillator.stop(end + 0.02);
  };

  const audible = (): boolean => settings.on && context !== null && context.state !== "closed";

  /**
   * The master and music levels for the current settings, from now on. Off
   * is zero at once: notes already scheduled ahead (the loop runs half a
   * second ahead, the check blips up to 1.5 s) fall silent with it.
   */
  const applyLevels = (): void => {
    if (context === null) return;
    const now = context.currentTime;
    const level = (bus: GainNodeLike | null, value: number): void => {
      if (bus === null) return;
      bus.gain.cancelScheduledValues(now);
      bus.gain.setValueAtTime(value, now);
    };
    level(masterBus, settings.on ? MASTER_GAIN : 0);
    level(musicBus, settings.on && settings.music ? MUSIC_GAIN : 0);
  };

  const stopMusic = (): void => {
    if (musicTimer !== null) host?.clearTimer(musicTimer);
    musicTimer = null;
    nextStepAt = 0;
  };

  const tick = (): void => {
    musicTimer = null;
    if (!audible() || !settings.music || context === null || musicBus === null || host === null) return;
    const bus = musicBus;
    const horizon = context.currentTime + MUSIC_LOOKAHEAD_S;
    if (nextStepAt < context.currentTime) nextStepAt = context.currentTime + 0.05;
    while (nextStepAt < horizon) {
      const lead = LEAD[step];
      const bass = BASS[step];
      if (lead !== null && lead !== undefined) tone(bus, { type: "square", from: midiToHz(lead), at: 0, length: MUSIC_STEP_S * 0.8, gain: 0.35 }, nextStepAt);
      if (bass !== null && bass !== undefined) tone(bus, { type: "triangle", from: midiToHz(bass), at: 0, length: MUSIC_STEP_S * 1.6, gain: 0.8 }, nextStepAt);
      nextStepAt += MUSIC_STEP_S;
      step = (step + 1) % LEAD.length;
    }
    musicTimer = host.setTimer(() => {
      quietly(tick);
    }, MUSIC_TICK_MS);
  };

  const syncMusic = (): void => {
    if (audible() && settings.music) {
      if (musicTimer === null) tick();
    } else {
      stopMusic();
    }
  };

  return {
    setSettings(next) {
      settings = next;
      quietly(applyLevels);
      quietly(syncMusic);
    },
    unlock() {
      if (host === null || !settings.on) return;
      quietly(() => {
        if (context === null) {
          const created = host.createContext();
          if (created === null) return;
          // effects and music -> master -> low-pass -> speakers.
          const soften = created.createBiquadFilter();
          soften.type = "lowpass";
          soften.frequency.value = LOW_PASS_HZ;
          soften.Q.value = 0.7;
          soften.connect(created.destination);
          const master = created.createGain();
          master.connect(soften);
          const effects = created.createGain();
          effects.gain.value = EFFECTS_GAIN;
          effects.connect(master);
          const music = created.createGain();
          music.connect(master);
          context = created;
          masterBus = master;
          effectsBus = effects;
          musicBus = music;
        }
        if (context.state === "suspended") context.resume().catch(() => undefined);
        applyLevels();
        syncMusic();
      });
    },
    play(effect) {
      if (!audible() || effectsBus === null || context === null) return;
      const bus = effectsBus;
      const now = context.currentTime;
      quietly(() => {
        for (const t of effectTones(effect)) tone(bus, t, now);
      });
    },
    playChecks(count, finale) {
      if (!audible() || effectsBus === null || context === null) return;
      const bus = effectsBus;
      const now = context.currentTime;
      const blips = Math.max(0, Math.min(CHECK_NOTES.length, Math.floor(count)));
      quietly(() => {
        for (let i = 0; i < blips; i++) for (const t of effectTones("check", i)) tone(bus, t, now + i * CHECK_BLIP_SPACING_S);
        if (finale !== null) for (const t of effectTones(finale)) tone(bus, t, now + blips * CHECK_BLIP_SPACING_S + 0.05);
      });
    },
    isUnlocked() {
      return context !== null;
    },
    dispose() {
      stopMusic();
      const closing = context;
      context = null;
      masterBus = null;
      effectsBus = null;
      musicBus = null;
      nextStepAt = 0;
      step = 0;
      if (closing !== null) quietly(() => {
        closing.close().catch(() => undefined);
      });
    },
  };
}
