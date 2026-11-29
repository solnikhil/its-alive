// The Locked_Frame runtime: the code in the frame document's one inline
// script (R15.1, R17.1).
//
// Task 13.1 ships the part the delivery depends on: the runtime holds the
// Harness source the build embedded and posts "ready" to its parent once.
// Task 19.1 adds the rest here: accepting the one transferred MessagePort,
// starting one Creature_Worker per Execution from a Blob of the Harness and
// the Creature_Code (`creatureWorkerSource`), relaying `alive.fetch`, the
// FRAME_WATCHDOG_MS watchdog and the CSP-violation fault (R16, R17, R18.2).
//
// The runtime talks to the browser only through FrameRuntimeHost, so tests
// drive it without a browser and the entry (frame-entry.ts) is the only file
// that touches `window`.

import { HARNESS_LIMITS } from "@its-alive/shared";

/** The one window message the frame sends (R17.1). */
export const FRAME_READY_MESSAGE = "ready";

/**
 * The Execution watchdog (R16.5): the frame terminates a Creature_Worker
 * that has not finished this long after it started. It is the shared
 * HARNESS_LIMITS value, the one the Phase 0 runner and the Verdict_Engine
 * use. Never lengthen or disable it (sandbox-rules.md); the frame-policy
 * guard hook blocks such an edit.
 */
export const FRAME_WATCHDOG_MS: number = HARNESS_LIMITS.executionTimeoutMs;

export interface FrameRuntimeHost {
  /** Posts a window message to the embedding Page. */
  postToParent(message: typeof FRAME_READY_MESSAGE): void;
}

export interface FrameRuntime {
  /** The Harness source embedded at build time, byte-identical to the Harness the Node runner uses. */
  readonly harnessSource: string;
  /** The Blob text for one Creature_Worker: the Harness followed by the Creature_Code, nothing else (R16.1). */
  creatureWorkerSource(creatureCode: string): string;
}

/** Starts the runtime: posts "ready" to the parent exactly once (R17.1). */
export function startFrameRuntime(host: FrameRuntimeHost, harnessSource: string): FrameRuntime {
  if (harnessSource === "") throw new Error("the Locked_Frame was built without the Harness source");
  const runtime: FrameRuntime = Object.freeze({
    harnessSource,
    creatureWorkerSource: (creatureCode: string) => harnessSource + creatureCode,
  });
  host.postToParent(FRAME_READY_MESSAGE);
  return runtime;
}
