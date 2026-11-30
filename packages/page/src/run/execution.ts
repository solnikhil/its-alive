// What one Execution in the Locked_Frame is, as data (tasks 19.3 and 21.3).
//
// These types are shared by the Page's frame host (frame-host.ts), which
// produces them, and by everything that drives Executions without touching
// the DOM: the Verdict_Engine (verdict/engine.ts), replay (replay.ts), the
// creature player (player.ts) and the run session (session.ts). Keeping
// them here, apart from the iframe embed, lets that logic run and be tested
// in any JavaScript runtime.

import type { Block, ButtonBlock, ExecutionRecord, JsonValue, SampleSlot } from "@its-alive/shared";
import { HARNESS_LIMITS, checkBlocks, createBlockCheckContext } from "@its-alive/shared";
import type { FrameErrorReason } from "@its-alive/shared/frame-protocol";

/** One Execution to run: setup, or on with an action and state, or view with state. */
export type ExecuteRequest =
  | { readonly mode: "setup" }
  | { readonly mode: "on"; readonly action: string; readonly state: JsonValue }
  | { readonly mode: "view"; readonly state: JsonValue };

/** The Trimmed_Samples one Execution may read, keyed by slot. */
export type ExecutionSamples = Readonly<Record<SampleSlot, JsonValue>>;

/** Why the frame could not run an Execution; "unresponsive" is the host's own backstop. */
export type FrameHostErrorReason = FrameErrorReason | "unresponsive";

/**
 * The outcome of one Execution, shaped like the Phase 0 runner's
 * SandboxExecution so the Verdict_Engine reads both the same way.
 */
export type FrameExecution =
  | {
      readonly status: "ran";
      readonly execId: number;
      readonly record: ExecutionRecord;
      /** The state view was called with, for a result; null after a fault. Feed it to the next on Execution. */
      readonly state: JsonValue | null;
    }
  | {
      readonly status: "frame-error";
      readonly execId: number;
      /** Never the creature's fault, and never a pass. */
      readonly reason: FrameHostErrorReason;
      readonly message: string;
      readonly fetchLog: readonly SampleSlot[];
      readonly elapsedMs: number;
    };

/**
 * What the Verdict_Engine, replay and the creature player need from the
 * Locked_Frame: send the Creature_Code, then run one Execution at a time.
 * The Page's FrameHost implements it; tests implement it over the real
 * frame runtime and Harness in Node.
 */
export interface ExecutionDriver {
  /** Sends the Creature_Code every later Execution runs. */
  init(creatureCode: string): void;
  /** Runs one Execution with the samples it may read. Only one runs at a time. */
  execute(request: ExecuteRequest, samples: ExecutionSamples): Promise<FrameExecution>;
}

/** True when an Execution fails check 5: any fault, or 10 s or more (R21.7). */
export function failsCheck5(record: ExecutionRecord): boolean {
  return record.faults.length > 0 || record.elapsedMs >= HARNESS_LIMITS.executionTimeoutMs;
}

/** True when `view` passes the Block_Checker against `samples` (R20, R20.7). */
export function isValidView(view: unknown, samples: ExecutionSamples): view is readonly Block[] {
  return checkBlocks(view, createBlockCheckContext([samples.A, samples.B])).ok;
}

/**
 * The button Blocks of a view, in Block order, when the view passes the
 * Block_Checker against `samples`; none otherwise (check 2 reports an
 * invalid view before any button matters).
 */
export function buttonsOf(view: unknown, samples: ExecutionSamples): readonly ButtonBlock[] {
  if (!isValidView(view, samples)) return [];
  return view.filter((block): block is ButtonBlock => block.kind === "button");
}
