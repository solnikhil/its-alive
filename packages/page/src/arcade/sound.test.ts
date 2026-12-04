// The arcade's synthesized sound (sound.ts), in Node, where there is no
// Web Audio: the engine must do nothing and never throw. Where it does
// make sound, it is checked against a small recording AudioContext that
// implements the slice of Web Audio the engine uses (AudioContextLike) and
// writes down every oscillator it is asked to start. Node has no Web Audio
// implementation to test against; the browser half is the visitor's ear.

import { describe, expect, it } from "vitest";
import type { AudioContextLike, AudioHost, AudioNodeLike, AudioParamLike, BiquadFilterNodeLike, GainNodeLike, OscillatorNodeLike, SoundStorage } from "./sound.ts";
import { DEFAULT_SOUND, LOW_PASS_HZ, MASTER_GAIN, MUSIC_GAIN, SOUND_KEY, browserAudioHost, createSoundEngine, midiToHz, readSoundSettings, writeSoundSettings } from "./sound.ts";

interface Started {
  readonly type: OscillatorType;
  readonly hz: number;
  readonly at: number;
}

class RecordingParam implements AudioParamLike {
  value = 0;
  first: number | null = null;
  setValueAtTime(value: number): this {
    this.first ??= value;
    this.value = value;
    return this;
  }
  linearRampToValueAtTime(): this {
    return this;
  }
  exponentialRampToValueAtTime(): this {
    return this;
  }
  cancelScheduledValues(): this {
    return this;
  }
}

class RecordingContext implements AudioContextLike {
  currentTime = 0;
  state = "running";
  readonly started: Started[] = [];
  readonly destination: AudioNodeLike = { connect: () => undefined };
  closed = false;
  createOscillator(): OscillatorNodeLike {
    const frequency = new RecordingParam();
    const started = this.started;
    const node = {
      type: "sine" as OscillatorType,
      frequency,
      connect: () => undefined,
      start(at = 0) {
        started.push({ type: node.type, hz: frequency.first ?? 0, at });
      },
      stop: () => undefined,
    };
    return node;
  }
  /** Every gain node, in the order made: the engine makes its master, effects and music buses first. */
  readonly gains: RecordingParam[] = [];
  readonly filters: { type: BiquadFilterType; frequency: RecordingParam }[] = [];
  createGain(): GainNodeLike {
    const gain = new RecordingParam();
    this.gains.push(gain);
    return { gain, connect: () => undefined };
  }
  createBiquadFilter(): BiquadFilterNodeLike {
    const filter = { type: "allpass" as BiquadFilterType, frequency: new RecordingParam(), Q: new RecordingParam(), connect: () => undefined };
    this.filters.push(filter);
    return filter;
  }
  resume(): Promise<void> {
    this.state = "running";
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closed = true;
    this.state = "closed";
    return Promise.resolve();
  }
}

class ManualTimers {
  private next = 1;
  readonly pending = new Map<number, () => void>();
  readonly setTimer = (callback: () => void): number => {
    const id = this.next++;
    this.pending.set(id, callback);
    return id;
  };
  readonly clearTimer = (handle: unknown): void => {
    if (typeof handle === "number") this.pending.delete(handle);
  };
  fire(): void {
    const due = [...this.pending.values()];
    this.pending.clear();
    for (const callback of due) callback();
  }
}

function recordingHost(): { host: AudioHost; contexts: RecordingContext[]; timers: ManualTimers } {
  const contexts: RecordingContext[] = [];
  const timers = new ManualTimers();
  return {
    contexts,
    timers,
    host: {
      createContext: () => {
        const context = new RecordingContext();
        contexts.push(context);
        return context;
      },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    },
  };
}

class MemoryStorage implements SoundStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const ON = { on: true, music: false } as const;

describe("with no Web Audio", () => {
  it("does nothing and never throws, with no host or a window that has no AudioContext", () => {
    expect(typeof globalThis.AudioContext).toBe("undefined");
    for (const host of [null, browserAudioHost(globalThis)]) {
      const engine = createSoundEngine(host, { on: true, music: true });
      engine.unlock();
      engine.play("pick");
      engine.playChecks(6, "alive");
      engine.setSettings({ on: false, music: false });
      engine.dispose();
      expect(engine.isUnlocked()).toBe(false);
    }
  });

  it("swallows an AudioContext that throws", () => {
    const engine = createSoundEngine(
      {
        createContext: () => {
          throw new Error("the audio device is gone");
        },
        setTimer: () => 0,
        clearTimer: () => undefined,
      },
      ON,
    );
    expect(() => {
      engine.unlock();
      engine.play("gameover");
    }).not.toThrow();
  });
});

describe("the user-gesture rule", () => {
  it("creates no AudioContext until unlock(), and none at all while sound is off", () => {
    const { host, contexts } = recordingHost();
    const engine = createSoundEngine(host, DEFAULT_SOUND);
    engine.play("pick");
    engine.unlock();
    expect(contexts).toHaveLength(0);
    engine.setSettings(ON);
    engine.play("pick");
    expect(contexts).toHaveLength(0);
    engine.unlock();
    expect(contexts).toHaveLength(1);
    expect(engine.isUnlocked()).toBe(true);
  });
});

describe("effects", () => {
  it("plays each effect as oscillators, and nothing once sound is turned off", () => {
    const { host, contexts } = recordingHost();
    const engine = createSoundEngine(host, ON);
    engine.unlock();
    const context = contexts[0];
    if (context === undefined) throw new Error("no context");
    for (const effect of ["pick", "skip", "coin", "start", "check", "revive", "alive", "gameover"] as const) {
      const before = context.started.length;
      engine.play(effect);
      expect(context.started.length, effect).toBeGreaterThan(before);
    }
    const count = context.started.length;
    engine.setSettings({ on: false, music: false });
    engine.play("alive");
    expect(context.started).toHaveLength(count);
  });

  it("plays one rising blip per passed check, 0.2 s apart, then the finale", () => {
    const { host, contexts } = recordingHost();
    const engine = createSoundEngine(host, ON);
    engine.unlock();
    const context = contexts[0];
    if (context === undefined) throw new Error("no context");
    context.currentTime = 10;
    engine.playChecks(3, "gameover");
    const blips = context.started.slice(0, 3);
    expect(blips.map((blip) => Math.round(blip.at * 100) / 100)).toEqual([10, 10.2, 10.4]);
    expect(blips.map((blip) => Math.round(blip.hz))).toEqual([72, 74, 76].map((note) => Math.round(midiToHz(note))));
    expect(context.started.slice(3).every((tone) => tone.at >= 10.6)).toBe(true);
    expect(context.started.length).toBeGreaterThan(3);
  });
});

describe("music", () => {
  it("loops ahead of the audio clock while on, and stops when the music or the sound is turned off", () => {
    const { host, contexts, timers } = recordingHost();
    const engine = createSoundEngine(host, { on: true, music: true });
    engine.unlock();
    const context = contexts[0];
    if (context === undefined) throw new Error("no context");
    const first = context.started.length;
    expect(first).toBeGreaterThan(0);
    expect(context.started.every((tone) => tone.at <= context.currentTime + 0.6)).toBe(true);
    context.currentTime += 1;
    timers.fire();
    expect(context.started.length).toBeGreaterThan(first);
    engine.setSettings({ on: true, music: false });
    expect(timers.pending.size).toBe(0);
    const stopped = context.started.length;
    context.currentTime += 1;
    timers.fire();
    expect(context.started).toHaveLength(stopped);
    engine.dispose();
    expect(context.closed).toBe(true);
    expect(engine.isUnlocked()).toBe(false);
  });
});

describe("levels", () => {
  it("drops the master and music levels to zero the moment sound or music is turned off, and restores them", () => {
    const { host, contexts } = recordingHost();
    const engine = createSoundEngine(host, { on: true, music: true });
    engine.unlock();
    const context = contexts[0];
    if (context === undefined) throw new Error("no context");
    const [master, , music] = context.gains;
    if (master === undefined || music === undefined) throw new Error("no buses");
    expect([master.value, music.value]).toEqual([MASTER_GAIN, MUSIC_GAIN]);
    context.currentTime = 3;
    engine.setSettings({ on: true, music: false });
    expect([master.value, music.value]).toEqual([MASTER_GAIN, 0]);
    engine.setSettings({ on: false, music: false });
    expect([master.value, music.value]).toEqual([0, 0]);
    engine.setSettings({ on: true, music: true });
    expect([master.value, music.value]).toEqual([MASTER_GAIN, MUSIC_GAIN]);
  });

  it("sends everything through one low-pass filter, and keeps every effect's notes under 1 kHz", () => {
    const { host, contexts } = recordingHost();
    const engine = createSoundEngine(host, ON);
    engine.unlock();
    const context = contexts[0];
    if (context === undefined) throw new Error("no context");
    expect(context.filters.map((filter) => [filter.type, filter.frequency.value])).toEqual([["lowpass", LOW_PASS_HZ]]);
    for (const effect of ["pick", "skip", "coin", "start", "check", "revive", "alive", "gameover"] as const) engine.play(effect);
    engine.playChecks(6, "alive");
    expect(Math.max(...context.started.map((tone) => tone.hz))).toBeLessThan(1_000);
  });
});

describe("the saved choice", () => {
  it("defaults to sound and music off and keeps what the visitor chose", () => {
    const storage = new MemoryStorage();
    expect(readSoundSettings(storage)).toEqual({ on: false, music: false });
    storage.setItem(SOUND_KEY, '{"on":true,"music":true}');
    expect(readSoundSettings(storage)).toEqual({ on: true, music: true });
    writeSoundSettings(storage, { on: true, music: false });
    expect(storage.getItem(SOUND_KEY)).toBe('{"on":true,"music":false}');
    expect(readSoundSettings(storage)).toEqual({ on: true, music: false });
    expect(readSoundSettings(null)).toEqual(DEFAULT_SOUND);
  });

  it("reads anything malformed as the default, sound off", () => {
    const storage = new MemoryStorage();
    for (const raw of ["not json", "null", "[]", '{"on":"yes"}', '{"on":1}']) {
      storage.setItem(SOUND_KEY, raw);
      expect(readSoundSettings(storage).on).toBe(false);
    }
  });

  it("keeps working when the storage refuses the write", () => {
    expect(() => {
      writeSoundSettings(
        {
          getItem: () => null,
          setItem: () => {
            throw new Error("QuotaExceededError");
          },
        },
        { on: true, music: true },
      );
    }).not.toThrow();
  });
});
