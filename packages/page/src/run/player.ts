// The creature on screen after its verdict or replay (tasks 22.5 and 23.1;
// R30.7, R33.6).
//
// The player draws a view in the Locked_Frame and turns each button the
// visitor presses into a new `on` Execution from the current state, exactly
// as in a live Run (R30.7): `on(action, state)` then `view`, with the Run's
// (or the Bundle's) Trimmed_Samples available through the Fetch_Log. The new
// view is drawn only when it passes the Block_Checker; a fault, a timeout or
// an invalid view ends play and is reported, so the Page can show it outside
// the frame ("failed to replay" for a Gallery replay, R30.5).
//
// The frame's `action` message is data from an untrusted document. The
// player acts only on an action that names a button of the view it drew
// last, and only when no Execution is running; anything else is ignored.

import type { Block, JsonValue, Mood } from "@its-alive/shared";
import type { ExecutionDriver, ExecutionSamples, FrameHostErrorReason } from "./execution.ts";
import { buttonsOf, failsCheck5, isValidView } from "./execution.ts";

/** What the player needs from the Locked_Frame: Executions, drawing and button activations. */
export interface CreatureSurface extends ExecutionDriver {
  render(blocks: readonly unknown[], images: Readonly<Record<string, string>>, mood: Mood): void;
  onAction(listener: (action: string) => void): () => void;
}

export type PlayerStatus =
  | { readonly status: "idle" }
  | { readonly status: "running"; readonly action: string }
  | { readonly status: "failed"; readonly errorText: string }
  | { readonly status: "frame-error"; readonly reason: FrameHostErrorReason; readonly message: string }
  | { readonly status: "stopped" };

export interface CreaturePlayer {
  status(): PlayerStatus;
  /** The view on screen now. */
  view(): readonly Block[];
  /** Button presses that ran an Execution. */
  presses(): number;
  /** Resolves when no Execution is running. */
  idle(): Promise<void>;
  /** Stops listening; the frame keeps the last drawing. */
  stop(): void;
}

export interface PlayerOptions {
  readonly creatureCode: string;
  readonly samples: ExecutionSamples;
  /** The view to draw first; it must pass the Block_Checker. */
  readonly view: readonly Block[];
  /** The state that view was drawn from. */
  readonly state: JsonValue;
  /** Block src → data: URL (frame-host-media.ts). */
  readonly images: Readonly<Record<string, string>>;
  /** The creature's mood: the checked meta's in a live Run, the Bundle's in a replay (R33.7). */
  readonly mood: Mood;
  /** Called after every status change. */
  readonly onChange?: (status: PlayerStatus) => void;
}

/** Draws `options.view` and runs one `on` Execution per accepted button press. */
export function startCreaturePlayer(surface: CreatureSurface, options: PlayerOptions): CreaturePlayer {
  if (!isValidView(options.view, options.samples)) throw new Error("the player draws only a view that passes the Block_Checker");
  let view = options.view;
  let state = options.state;
  let status: PlayerStatus = { status: "idle" };
  let presses = 0;
  let running: Promise<void> = Promise.resolve();

  const set = (next: PlayerStatus): void => {
    status = next;
    options.onChange?.(next);
  };

  const press = async (action: string): Promise<void> => {
    presses += 1;
    set({ status: "running", action });
    const outcome = await surface.execute({ mode: "on", action, state }, options.samples);
    if (status.status === "stopped") return;
    if (outcome.status === "frame-error") {
      set({ status: "frame-error", reason: outcome.reason, message: outcome.message });
      return;
    }
    const fault = outcome.record.faults[0];
    if (fault !== undefined) {
      set({ status: "failed", errorText: `pressing ${JSON.stringify(action)} reported ${fault.kind}${fault.fn === null ? "" : ` in ${fault.fn}`}: ${fault.message}` });
      return;
    }
    if (failsCheck5(outcome.record)) {
      set({ status: "failed", errorText: `pressing ${JSON.stringify(action)} took ${String(Math.round(outcome.record.elapsedMs))} ms` });
      return;
    }
    const next = outcome.record.view?.value;
    if (outcome.state === null || !isValidView(next, options.samples)) {
      set({ status: "failed", errorText: `pressing ${JSON.stringify(action)} returned a view the Block_Checker rejects` });
      return;
    }
    view = next;
    state = outcome.state;
    surface.render(view, options.images, options.mood);
    set({ status: "idle" });
  };

  surface.init(options.creatureCode);
  surface.render(view, options.images, options.mood);
  const unsubscribe = surface.onAction((action) => {
    if (status.status !== "idle") return;
    if (!buttonsOf(view, options.samples).some((button) => button.action === action)) return;
    running = press(action);
  });

  return {
    status: () => status,
    view: () => view,
    presses: () => presses,
    idle: () => running,
    stop() {
      unsubscribe();
      if (status.status === "idle" || status.status === "running") set({ status: "stopped" });
    },
  };
}
