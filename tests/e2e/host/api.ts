// The surface the end-to-end host page (main.ts) exposes on
// `window.__itsAliveE2E`, shared by the page and the Playwright specs.
// Everything crossing it is plain data, because Playwright serialises
// page.evaluate arguments and results.

import type { ExecutionFault, JsonValue, Mood } from "@its-alive/shared";
import type { ExecuteRequest, FetchLogEntry, FrameExecution } from "../../../packages/page/src/run/frame-host.ts";
import type { BundleReplay } from "../../../packages/page/src/run/replay.ts";

export const E2E_API_KEY = "__itsAliveE2E";

export interface E2eSamples {
  readonly A: JsonValue;
  readonly B: JsonValue;
}

/** What a forged Port saw: the messages the frame sent back on it. */
export interface ForgedPortReport {
  readonly replies: readonly unknown[];
}

export interface E2eApi {
  /**
   * The production order: the host listens first, then the real LockedFrame
   * is rendered, the frame posts its one "ready" and gets the Port. Resolves
   * when the Port is transferred, or rejects after `timeoutMs`.
   */
  open(timeoutMs: number): Promise<void>;
  /** Renders the LockedFrame with no host and resolves on the iframe's load event, so the frame's own "ready" goes unanswered. */
  mountFrameOnly(): Promise<void>;
  /** Starts a host for the already-loaded frame; it waits for a "ready" from the frame's window. */
  attachHost(): void;
  /** Ports the host has transferred so far. */
  transfers(): number;
  isConnected(): boolean;
  /** Sends the Creature_Code and runs one Execution. */
  run(creatureCode: string, request: ExecuteRequest, samples: E2eSamples): Promise<FrameExecution>;
  /** Runs one more Execution of the Creature_Code already sent. */
  execute(request: ExecuteRequest, samples: E2eSamples): Promise<FrameExecution>;
  /** Draws blocks in the Locked_Frame in the given mood (R33.7). */
  render(blocks: readonly unknown[], images: Readonly<Record<string, string>>, mood: Mood): void;
  actions(): readonly string[];
  idleFaults(): readonly ExecutionFault[];
  fetchLog(): readonly FetchLogEntry[];
  /** The iframe's attributes, name → value, as the browser holds them. */
  iframeAttributes(): Readonly<Record<string, string>>;
  /**
   * Posts a second "port" message to the frame window with a fresh
   * MessageChannel, sends init and exec on it, and reports what came back
   * within `waitMs`. The frame must ignore it (R17.4).
   */
  forgePortToFrame(creatureCode: string, waitMs: number): Promise<ForgedPortReport>;
  /** Posts "ready" to this window from this window (wrong source, wrong origin). */
  postReadyFromPage(): void;
  /**
   * Loads a Bundle from its stored text with the shared loader and replays
   * it in the real Locked_Frame through the real frame host
   * (packages/page/src/run/replay.ts replayBundle), comparing with the
   * Bundle's expected Result. Property 10 (replay.prop.spec.ts).
   */
  replay(bundleText: string): Promise<BundleReplay>;
}

export type { BundleReplay };
