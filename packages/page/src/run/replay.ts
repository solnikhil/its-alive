// Replay from a Bundle (task 22.5; R30.2-R30.5, R30.7, R21.8;
// design.md "Bundle (R30) and versioning" and "Replay").
//
// A Bundle is everything a creature needs to come back to life with no model
// call, no upstream API request and no Server request other than the Bundle
// and its image bytes (R30.3). Replay is used twice:
//
// - ALIVE check 6 (verdict/engine.ts): the live Run's Bundle, serialised and
//   loaded back, is replayed through the same Locked_Frame and compared with
//   the live Result (R21.8).
// - The Gallery (task 28.2): a stored Bundle is loaded with `loadBundle`,
//   its images with `loadBundleImages`, and `replayBundle` compares the
//   replay with the Bundle's expected Result (R30.4). On a mismatch or a
//   fault the Page shows the creature as "failed to replay" with a
//   gravestone badge outside the Locked_Frame (R30.5, replay-badge.tsx).
//   Button presses then run `on` in a new Execution exactly as in a live Run
//   (R30.7, player.ts).
//
// What a replay runs. `init` with the Bundle's Creature_Code; the first
// Execution (setup with the Bundle's two Trimmed_Samples, then view); and,
// when that view passes the Block_Checker, one `on` Execution per button of
// it, in Block order, each from the replay's own setup state. The samples
// reach the frame only through the frame host's Fetch_Log (R17.5). The
// Harness freezes the clock and seeds Math.random identically for every
// Execution (R16.6), so a Bundle replays to the same Result every time
// (Property 10).
//
// Server requests (R30.3). Exactly these, all same-origin GETs:
//
//   GET /api/bundle?runId=<Run_Id>                    the Bundle's JSON text
//   GET /api/bundle/image?runId=<Run_Id>&key=<bytesKey>  one stored image's bytes
//
// Both endpoints are implemented with the Gallery (task 28.1); the paths are
// fixed here so the loader and the Server share one contract. `bytesKey` is
// the image's upstream URL (the Bundle_Store keys stored images by
// `(runId, url)`, design.md "/api/publish"), so the key parameter is that URL,
// percent-encoded. The loader takes an injected fetch and never builds any
// other URL.

import {
  BundleError,
  UnsupportedBundleSchema,
  compareReplay,
  parseBundle,
  type Block,
  type Bundle,
  type ButtonExecution,
  type ExecutionRecord,
  type JsonValue,
  type ReplayRecord,
  type Result,
  type VerdictFailure,
} from "@its-alive/shared";
import type { ExecutionDriver, ExecutionSamples, FrameHostErrorReason } from "./execution.ts";
import { buttonsOf, failsCheck5 } from "./execution.ts";
import type { DecodedImage, MediaDependencies, MediaImages } from "./frame-host-media.ts";
import { loadImages } from "./frame-host-media.ts";
import type { CreaturePlayer, CreatureSurface, PlayerStatus } from "./player.ts";
import { startCreaturePlayer } from "./player.ts";

// ---------------------------------------------------------------------------
// The Server contract (R30.3)

/** The one request for a Bundle. */
export function bundleRequestPath(runId: string): string {
  return `/api/bundle?runId=${encodeURIComponent(runId)}`;
}

/** The one request for a stored image's bytes. */
export function bundleImageRequestPath(runId: string, bytesKey: string): string {
  return `/api/bundle/image?runId=${encodeURIComponent(runId)}&key=${encodeURIComponent(bytesKey)}`;
}

/** The Page's fetch, used only for the two same-origin paths above. */
export type ReplayFetch = (path: string, init: RequestInit) => Promise<Response>;

const GET: RequestInit = Object.freeze({ method: "GET", credentials: "same-origin", cache: "no-store" });

// ---------------------------------------------------------------------------
// Loading

export type BundleLoad =
  | { readonly ok: true; readonly bundle: Bundle }
  | {
      readonly ok: false;
      /** network: no answer; http: an error status; format: not a version 1 Bundle; schema: a version this Page cannot read. */
      readonly reason: "network" | "http" | "format" | "schema";
      readonly detail: string;
    };

/** Loads one Bundle with one Server request and validates it with the shared loader. Never throws. */
export async function loadBundle(runId: string, fetch: ReplayFetch): Promise<BundleLoad> {
  const path = bundleRequestPath(runId);
  let response: Response;
  try {
    response = await fetch(path, GET);
  } catch (error: unknown) {
    return { ok: false, reason: "network", detail: error instanceof Error ? error.message : String(error) };
  }
  if (!response.ok) return { ok: false, reason: "http", detail: `the Server answered ${String(response.status)} for ${path}` };
  let text: string;
  try {
    text = await response.text();
  } catch (error: unknown) {
    return { ok: false, reason: "network", detail: error instanceof Error ? error.message : String(error) };
  }
  try {
    return { ok: true, bundle: parseBundle(text) };
  } catch (error: unknown) {
    if (error instanceof UnsupportedBundleSchema) return { ok: false, reason: "schema", detail: error.message };
    if (error instanceof BundleError) return { ok: false, reason: "format", detail: error.message };
    throw error;
  }
}

/** Loads, scales and encodes the Bundle's stored images, one Server request each (R30.3, R12.5). */
export function loadBundleImages<I extends DecodedImage>(bundle: Bundle, deps: MediaDependencies<I>): Promise<MediaImages> {
  return loadImages(
    bundle.images.map((image) => ({ src: image.src, path: bundleImageRequestPath(bundle.runId, image.bytesKey) })),
    deps,
  );
}

// ---------------------------------------------------------------------------
// Running

/** The Bundle's Trimmed_Samples, by slot: the only samples a replay reads. */
export function bundleSamples(bundle: Bundle): ExecutionSamples {
  return { A: bundle.inputs[0].sample, B: bundle.inputs[1].sample };
}

export type ReplayExecutions =
  | {
      readonly status: "ran";
      readonly record: Extract<ReplayRecord, { kind: "ran" }>;
      /** The replay's setup state, for button presses; null when the first Execution faulted. */
      readonly setupState: JsonValue | null;
    }
  | { readonly status: "frame-error"; readonly reason: FrameHostErrorReason; readonly message: string }
  | { readonly status: "halted" };

export interface ReplayOptions {
  /** Checked before every Execution; once aborted, nothing more starts. */
  readonly signal?: AbortSignal;
}

/**
 * Runs a Bundle's Executions from the Bundle alone: the first Execution, then
 * one `on` per button of its view from its setup state. Stops at the first
 * Execution that fails check 5, which decides the comparison on its own.
 */
export async function replayBundleExecutions(driver: ExecutionDriver, bundle: Bundle, options: ReplayOptions = {}): Promise<ReplayExecutions> {
  const samples = bundleSamples(bundle);
  if (isAborted(options)) return HALTED;
  driver.init(bundle.creatureCode);
  const first = await driver.execute({ mode: "setup" }, samples);
  if (first.status === "frame-error") return { status: "frame-error", reason: first.reason, message: first.message };
  const buttons: ButtonExecution[] = [];
  const state = first.state;
  if (!failsCheck5(first.record) && state !== null) {
    for (const { action } of buttonsOf(first.record.view?.value, samples)) {
      if (isAborted(options)) return HALTED;
      const pressed = await driver.execute({ mode: "on", action, state }, samples);
      if (pressed.status === "frame-error") return { status: "frame-error", reason: pressed.reason, message: pressed.message };
      buttons.push({ action, execution: pressed.record });
      if (failsCheck5(pressed.record)) break;
    }
  }
  return { status: "ran", record: { kind: "ran", base: first.record, buttons }, setupState: state };
}

/** The visitor-facing words for a replay that does not match (R30.5). */
export const FAILED_TO_REPLAY = "failed to replay";

export type BundleReplay =
  | {
      readonly status: "replayed";
      /** The replayed Result: equal to the Bundle's expected Result. */
      readonly result: Result;
      /** The first view, equal to the Bundle's expected first view. */
      readonly view: readonly Block[];
      /** The state button presses start from. */
      readonly state: JsonValue;
    }
  | {
      readonly status: "failed-to-replay";
      /** Why, in the check 6 wording: the first difference or fault. */
      readonly failure: VerdictFailure;
    }
  | { readonly status: "frame-error"; readonly reason: FrameHostErrorReason; readonly message: string }
  | { readonly status: "halted" };

/**
 * Replays a Bundle and compares it with the Bundle's expected Result
 * (R30.4): every Block list equal (images by src, R21.10), every Execution
 * fault-free and within 10 s. A mismatch or a fault is `failed-to-replay`
 * (R30.5).
 */
export async function replayBundle(driver: ExecutionDriver, bundle: Bundle, options: ReplayOptions = {}): Promise<BundleReplay> {
  const replayed = await replayBundleExecutions(driver, bundle, options);
  if (replayed.status !== "ran") return replayed;
  const failure = compareReplay(bundle.expectedResult, bundleSamples(bundle), replayed.record);
  if (failure !== undefined) return { status: "failed-to-replay", failure };
  const views = [replayed.record.base, ...replayed.record.buttons.map((button) => button.execution)].map(viewOf);
  const [view] = views;
  if (view === undefined || replayed.setupState === null || views.some((entry) => entry === undefined)) throw new Error("a matching replay has a view for every Execution and a setup state");
  return { status: "replayed", result: views as Result, view, state: replayed.setupState };
}

function viewOf(record: ExecutionRecord): readonly Block[] | undefined {
  return record.view === null ? undefined : (record.view.value as readonly Block[]);
}

// ---------------------------------------------------------------------------
// The whole replay of a stored creature (R30.2-R30.5, R30.7)

export interface ReplayDependencies<I extends DecodedImage> {
  /** The Page's fetch, for the Bundle. */
  readonly fetch: ReplayFetch;
  /** Fetch, decode and canvas for the stored images (frame-host-media.ts). */
  readonly media: MediaDependencies<I>;
  /** The Locked_Frame. */
  readonly surface: CreatureSurface;
  readonly signal?: AbortSignal;
  /** Called on every change of the player's status after the replay matched. */
  readonly onPlayerChange?: (status: PlayerStatus) => void;
}

export type StoredReplay =
  /** The Bundle could not be loaded: nothing ran. */
  | { readonly status: "unavailable"; readonly load: Extract<BundleLoad, { ok: false }> }
  /** The replay matched; the creature is drawn and its buttons are live. */
  | { readonly status: "replayed"; readonly bundle: Bundle; readonly images: MediaImages; readonly player: CreaturePlayer }
  /** A mismatch or fault: show FAILED_TO_REPLAY with a gravestone badge outside the frame (R30.5). */
  | { readonly status: "failed-to-replay"; readonly bundle: Bundle; readonly failure: VerdictFailure }
  | { readonly status: "frame-error"; readonly bundle: Bundle; readonly reason: FrameHostErrorReason; readonly message: string }
  | { readonly status: "halted" };

/**
 * Replays a stored creature from its Bundle alone: one request for the
 * Bundle, one per stored image, nothing else (R30.3). When the replay
 * matches the expected Result, draws the first view and hands button
 * presses to the creature player, which runs each in a new Execution
 * (R30.7).
 */
export async function replayStoredCreature<I extends DecodedImage>(runId: string, deps: ReplayDependencies<I>): Promise<StoredReplay> {
  const load = await loadBundle(runId, deps.fetch);
  if (!load.ok) return { status: "unavailable", load };
  const { bundle } = load;
  const images = await loadBundleImages(bundle, deps.media);
  const replayed = await replayBundle(deps.surface, bundle, deps.signal === undefined ? {} : { signal: deps.signal });
  switch (replayed.status) {
    case "halted":
      return HALTED;
    case "frame-error":
      return { status: "frame-error", bundle, reason: replayed.reason, message: replayed.message };
    case "failed-to-replay":
      return { status: "failed-to-replay", bundle, failure: replayed.failure };
    case "replayed": {
      const player = startCreaturePlayer(deps.surface, {
        creatureCode: bundle.creatureCode,
        samples: bundleSamples(bundle),
        view: replayed.view,
        state: replayed.state,
        images: images.images,
        mood: bundle.creature.mood,
        ...(deps.onPlayerChange === undefined ? {} : { onChange: deps.onPlayerChange }),
      });
      return { status: "replayed", bundle, images, player };
    }
  }
}

const HALTED = Object.freeze({ status: "halted" }) satisfies ReplayExecutions & BundleReplay;

/** Read through a call, so a signal aborted during an await is seen. */
function isAborted(options: ReplayOptions): boolean {
  return options.signal?.aborted === true;
}
