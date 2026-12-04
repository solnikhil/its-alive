// One Run on the run screen (task 23.1; R22, R23, R31.7, R32.3, R40.3).
//
// The session is the Run_Controller's host. It holds the controller's state,
// carries out each effect the reducer returns and reports what it observed
// back as an event, with the clock's time:
//
//   createRun     POST /api/run with the two Catalog ids (R31.7) -> runCreated
//                 (with the sides that have no Input_Record), runRefused or
//                 connectionLost
//   armDeadline   a timer that delivers `tick` at the Run's deadline (R23.2)
//   generate      POST /api/generate -> generationStarted or generationRefused;
//                 then the SSE body is decoded with the shared
//                 decodeOpenRouterStream and its text deltas are fed to the
//                 shared StreamSplitter, whose events fill the three panels
//                 (shown with textContent only, R32.3) -> generated or
//                 generationFailed; a stream the Page stopped receiving is
//                 connectionLost
//   parse         the splitter's result (a format failure) and the
//                 Verdict_Engine's Parse_Check -> parsed or parseFailed
//   execute       the Verdict_Engine's Executions in the Locked_Frame -> executed
//   check         checks 1-6, the replay included -> checked or checkFailed
//   halt          stops every request, stream and Execution of the Run (R23.3)
//   publish       POST /api/publish -> publishSettled; the same request is
//                 sent again, PUBLISH_RETRY_DELAY_MS apart and at most
//                 PUBLISH_ATTEMPTS times, while the Server answers 409
//                 no-generation-text (in-progress), its copy still being stored
//
// After ALIVE the creature is drawn in the frame with its images (fetched
// through the Media_Proxy and scaled, frame-host-media.ts) and its buttons
// run `on` in new Executions (player.ts).
//
// A frame error (the frame, not the creature, could not run an Execution)
// ends the session without a verdict and without a publish: the screen
// says the creature cannot wake up in this browser (design departure 5),
// and the Server's sweep marks the unpublished Run abandoned after 300 s
// (R23.5). Burying the creature for the browser's fault would put a false
// Tombstone in the shared Graveyard.
//
// Everything outside the Page's own logic is injected: the Server's fetch,
// the Locked_Frame, the media dependencies and the clock, so the whole Run
// is testable in Node.

import {
  ALIVE_CHECK_NAMES,
  StreamSplitter,
  decodeOpenRouterStream,
  getCatalogEntry,
  type AliveCheckNumber,
  type CatalogEntryId,
  type CreditLine,
  type GenerateRequestBody,
  type InputOutcome,
  type IsoTimestamp,
  type PublishRequest,
  type RepairFailure,
  type Result,
  type Section,
  type SplitEvent,
  type SplitResult,
} from "@its-alive/shared";
import { checkCreature, judgeAttempt, runExecutions, type AttemptRun, type CheckedCreature, type FrameUnavailable, type LiveRunFacts } from "../verdict/engine.ts";
import { createRun, publishRun, startGeneration, type PublishAnswer, type ServerFetch } from "./api.ts";
import type { ControllerEffect, ControllerEvent, ControllerState, MissingInput, RunPair } from "./controller.ts";
import { INITIAL_STATE, reduce } from "./controller.ts";
import type { DecodedImage, MediaDependencies } from "./frame-host-media.ts";
import { imageSources, loadFrameImages } from "./frame-host-media.ts";
import type { CreaturePlayer, CreatureSurface, PlayerStatus } from "./player.ts";
import { startCreaturePlayer } from "./player.ts";

// ---------------------------------------------------------------------------
// What the screen shows

export interface PanelsView {
  readonly requirements: string;
  readonly design: string;
  readonly code: string;
  /** The panel receiving text now (R32.2), or null. */
  readonly active: Section | null;
  /** For a repair Attempt, its number and the failed check's name (R32.4); null for Attempt 0. */
  readonly label: string | null;
}

export interface InputView {
  readonly slot: "A" | "B";
  readonly entryId: CatalogEntryId;
  /** The Catalog name of the entry. */
  readonly name: string;
  /** "live" or "fossil" (R32.5), or "failed" for a Dead_Card that answered with an error. */
  readonly source: InputOutcome["source"];
  readonly at: IsoTimestamp;
  /** The real upstream error, when there was one. */
  readonly errorText: string | null;
  readonly creditLine: CreditLine;
}

export type FrameView = { readonly status: "ok" } | { readonly status: "unavailable"; readonly message: string };

/** One repair the Run asked for: which Attempt, and what the previous Attempt failed (R22.1, R32.4). */
export interface RepairView {
  readonly attempt: 1 | 2;
  readonly kind: RepairFailure["kind"];
  /** The failed ALIVE check, for a check repair; null for a format or parse repair. */
  readonly check: AliveCheckNumber | null;
  /** The panels' label for that Attempt, e.g. "Repair 1: Buttons do something". */
  readonly label: string;
}

export interface SessionSnapshot {
  readonly controller: ControllerState;
  readonly panels: PanelsView;
  readonly inputs: readonly InputView[];
  /** Every repair asked for so far, in Attempt order. */
  readonly repairs: readonly RepairView[];
  readonly frame: FrameView;
  /** The creature on screen after ALIVE, or null. */
  readonly player: PlayerStatus | null;
  /** Why the Server refused the publish, when it did. */
  readonly publishText: string | null;
}

/** The words the screen shows when this browser cannot run the Locked_Frame (design departure 5). */
export const CANNOT_WAKE_UP = "This creature can't wake up in this browser.";

/**
 * POST /api/publish is sent at most this many times while the Server answers
 * 409 `no-generation-text` (`in-progress`): its copy of the stream is still
 * being stored. Every other answer settles the publish at once.
 */
export const PUBLISH_ATTEMPTS = 8;
/** The wait between two of those requests, on the session's clock: 7 waits, 4.9 s in all. */
export const PUBLISH_RETRY_DELAY_MS = 700;

/** The Server refused the publish only because its copy of the stream is not stored yet. */
function isStillStoring(answer: PublishAnswer): boolean {
  return answer.kind === "refused" && answer.refusal.code === "no-generation-text" && answer.refusal.reason === "in-progress";
}

// ---------------------------------------------------------------------------
// The session

export interface SessionClock {
  now(): number;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface SessionDependencies<I extends DecodedImage> {
  readonly fetch: ServerFetch;
  /** The Locked_Frame: the Page's FrameHost, connected. */
  readonly frame: CreatureSurface;
  readonly media: MediaDependencies<I>;
  readonly clock: SessionClock;
}

export interface RunSession {
  readonly snapshot: () => SessionSnapshot;
  /** Calls `listener` after every change; returns the unsubscribe function. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Starts the Run with the visitor's two picks. Only the first call starts anything. */
  start(pair: RunPair): void;
  /** Resolves when no request, stream or Execution of the session is in flight. */
  settled(): Promise<void>;
  /** Stops everything; the session changes no more. */
  dispose(): void;
}

const EMPTY_PANELS: PanelsView = Object.freeze({ requirements: "", design: "", code: "", active: null, label: null });

export function createRunSession<I extends DecodedImage>(deps: SessionDependencies<I>): RunSession {
  const listeners = new Set<() => void>();
  const pending = new Set<Promise<void>>();
  const abort = new AbortController();
  const splits = new Map<number, SplitResult>();
  const creatures = new Map<number, CheckedCreature>();
  const runs = new Map<number, AttemptRun>();

  let controller: ControllerState = INITIAL_STATE;
  let panels: PanelsView = EMPTY_PANELS;
  let inputs: readonly InputView[] = [];
  let repairs: readonly RepairView[] = [];
  let frame: FrameView = { status: "ok" };
  let player: CreaturePlayer | null = null;
  let publishText: string | null = null;
  let facts: LiveRunFacts | null = null;
  let deadline: unknown;
  /** Ends the publish retry's wait early (dispose), while one is waiting. */
  let cancelRetry: (() => void) | null = null;
  let ended = false;
  let snapshot: SessionSnapshot = build();
  /** Read through a call: the signal can abort during any await. */
  const halted = (): boolean => abort.signal.aborted;

  function build(): SessionSnapshot {
    return Object.freeze({ controller, panels, inputs, repairs, frame, player: player?.status() ?? null, publishText });
  }

  function changed(): void {
    snapshot = build();
    for (const listener of [...listeners]) listener();
  }

  function track(work: () => Promise<void>): void {
    const promise = Promise.resolve()
      .then(work)
      .catch((error: unknown) => {
        // A bug in the Page, not the creature: stop rather than guess.
        ended = true;
        abort.abort();
        frame = { status: "unavailable", message: `The lab's Page failed: ${error instanceof Error ? error.message : String(error)}` };
        changed();
      });
    pending.add(promise);
    void promise.finally(() => pending.delete(promise));
  }

  function at(): number {
    return deps.clock.now();
  }

  function dispatch(event: ControllerEvent): void {
    if (ended) return;
    const { state, effects } = reduce(controller, event);
    controller = state;
    changed();
    for (const effect of effects) perform(effect);
  }

  function perform(effect: ControllerEffect): void {
    switch (effect.type) {
      case "createRun":
        track(() => doCreateRun(effect.pair));
        return;
      case "armDeadline":
        deadline = deps.clock.setTimer(
          () => {
            dispatch({ type: "tick", at: at() });
          },
          Math.max(0, effect.at - at()),
        );
        return;
      case "generate":
        track(() => doGenerate(effect.request));
        return;
      case "parse":
        track(() => {
          doParse(effect.attempt);
          return Promise.resolve();
        });
        return;
      case "execute":
        track(() => doExecute(effect.attempt));
        return;
      case "check":
        track(() => doCheck(effect.attempt));
        return;
      case "halt":
        abort.abort();
        deps.clock.clearTimer(deadline);
        return;
      case "publish":
        track(() => doPublish(effect.request));
        return;
    }
  }

  // createRun -------------------------------------------------------------

  async function doCreateRun(pair: RunPair): Promise<void> {
    const answer = await createRun(deps.fetch, pair, abort.signal);
    if (halted()) return;
    if (answer.kind === "lost") {
      dispatch({ type: "connectionLost", at: at() });
      return;
    }
    if (answer.kind === "refused") {
      dispatch({ type: "runRefused", at: at(), errorType: answer.errorType, errorText: answer.refusal.text });
      return;
    }
    const { run } = answer;
    const [a, b] = run.inputs;
    inputs = [inputView("A", a), inputView("B", b)];
    const missing: MissingInput[] = [];
    for (const [slot, side] of [
      ["A", a],
      ["B", b],
    ] as const) {
      if (side.record.source === "failed") missing.push({ slot, entryId: side.record.entryId, errorText: side.record.errorText });
      else if (side.secondSample === null) missing.push({ slot, entryId: side.record.entryId, errorText: "the Server sent no Second_Sample for this input" });
    }
    if (missing.length === 0 && a.record.source !== "failed" && b.record.source !== "failed" && a.secondSample !== null && b.secondSample !== null) {
      facts = {
        runId: run.runId,
        pair: [pair.a, pair.b],
        inputs: [a.record, b.record],
        secondSamples: [a.secondSample, b.secondSample],
        creditLines: [a.creditLine, b.creditLine],
      };
    }
    dispatch({ type: "runCreated", at: at(), runId: run.runId, missing });
  }

  // generate --------------------------------------------------------------

  async function doGenerate(request: GenerateRequestBody): Promise<void> {
    const attempt = request.attempt;
    if (request.attempt === 0) {
      panels = EMPTY_PANELS;
    } else {
      const repair = repairView(request);
      repairs = [...repairs, repair];
      panels = { ...EMPTY_PANELS, label: repair.label };
    }
    changed();
    const answer = await startGeneration(deps.fetch, request, abort.signal);
    if (halted()) return;
    if (answer.kind === "lost") {
      dispatch({ type: "connectionLost", at: at() });
      return;
    }
    if (answer.kind === "refused") {
      dispatch({ type: "generationRefused", at: at(), attempt, errorType: answer.errorType, errorText: answer.refusal.text });
      return;
    }
    dispatch({ type: "generationStarted", at: at(), attempt });
    const splitter = new StreamSplitter();
    const reading = { lost: false };
    for await (const event of decodeOpenRouterStream(chunks(answer.body, reading))) {
      if (halted()) return;
      if (event.type === "text") {
        show(splitter.push(event.text));
      } else if (event.type === "done") {
        const finish = splitter.finish();
        show(finish.events);
        splits.set(attempt, finish.result);
        dispatch({ type: "generated", at: at(), attempt });
        return;
      } else if (event.type === "error") {
        if (reading.lost || event.failure.errorType === "lost-connection") dispatch({ type: "connectionLost", at: at() });
        else dispatch({ type: "generationFailed", at: at(), attempt, errorType: event.failure.errorType, errorText: event.failure.message });
        return;
      }
    }
  }

  function show(events: readonly SplitEvent[]): void {
    if (events.length === 0) return;
    let next = panels;
    for (const event of events) {
      if (event.type === "section") next = { ...next, active: event.section };
      else if (event.type === "append") next = { ...next, [event.section]: next[event.section] + event.text };
      else next = { ...next, active: null };
    }
    panels = next;
    changed();
  }

  // parse -----------------------------------------------------------------

  function doParse(attempt: number): void {
    const split = splits.get(attempt);
    if (split === undefined) throw new Error(`no Generation_Text for Attempt ${String(attempt)}`);
    const typed = attemptOf(attempt);
    if (!split.ok) {
      dispatch({ type: "parseFailed", at: at(), attempt: typed, errorType: "format", errorText: split.failure.message });
      return;
    }
    const checked = checkCreature(split.sections.code);
    if (!checked.ok) {
      dispatch({ type: "parseFailed", at: at(), attempt: typed, errorType: checked.errorType, errorText: checked.errorText });
      return;
    }
    creatures.set(attempt, checked.creature);
    dispatch({ type: "parsed", at: at(), attempt: typed });
  }

  // execute and check -----------------------------------------------------

  async function doExecute(attempt: number): Promise<void> {
    const creature = creatures.get(attempt);
    if (creature === undefined || facts === null) throw new Error(`Attempt ${String(attempt)} has no checked creature or no Run facts`);
    const outcome = await runExecutions(deps.frame, creature, facts, { signal: abort.signal });
    if (outcome.status === "halted" || halted()) return;
    if (outcome.status === "frame-error") {
      unavailable(outcome);
      return;
    }
    runs.set(attempt, outcome.run);
    dispatch({ type: "executed", at: at(), attempt: attemptOf(attempt) });
  }

  async function doCheck(attempt: number): Promise<void> {
    const run = runs.get(attempt);
    const split = splits.get(attempt);
    if (run === undefined || facts === null || split?.ok !== true) throw new Error(`Attempt ${String(attempt)} has not run`);
    const text = { requirementsText: split.sections.requirements, designText: split.sections.design };
    const judged = await judgeAttempt(deps.frame, run, facts, text, { signal: abort.signal });
    if (judged.status === "halted" || halted()) return;
    if (judged.status === "frame-error") {
      unavailable(judged);
      return;
    }
    const { verdict } = judged;
    if (!verdict.alive) {
      dispatch({ type: "checkFailed", at: at(), attempt: attemptOf(attempt), check: verdict.check.number, errorType: verdict.errorType, errorText: verdict.errorText });
      return;
    }
    const expectedResult = judged.expectedResult;
    if (expectedResult === null) throw new Error("an ALIVE verdict carries its Result");
    dispatch({ type: "checked", at: at(), attempt: attemptOf(attempt), expectedResult });
    if (controller.status === "alive") await play(run, expectedResult, facts.runId);
  }

  async function play(run: AttemptRun, result: Result, runId: string): Promise<void> {
    const [view] = result;
    if (view === undefined || run.setupState === null) return;
    const images = await loadFrameImages(runId, imageSources(result.flat()), deps.media);
    if (ended) return;
    player = startCreaturePlayer(deps.frame, {
      creatureCode: run.creature.code,
      samples: run.samples.first,
      view,
      state: run.setupState,
      images: images.images,
      mood: run.creature.meta.mood,
      onChange: changed,
    });
    changed();
  }

  function unavailable(problem: FrameUnavailable): void {
    ended = true;
    abort.abort();
    deps.clock.clearTimer(deadline);
    frame = { status: "unavailable", message: `${CANNOT_WAKE_UP} (${problem.reason}: ${problem.message})` };
    changed();
  }

  // publish ---------------------------------------------------------------

  async function doPublish(request: PublishRequest): Promise<void> {
    let answer = await publishRun(deps.fetch, request);
    // The Server stores its copy of the stream in ctx.waitUntil, after the Page's branch ends: a
    // quick verdict can publish before that copy is complete. Ask again, the same request, a little later.
    for (let attempt = 1; attempt < PUBLISH_ATTEMPTS && isStillStoring(answer); attempt++) {
      await waitForRetry();
      if (ended) return;
      answer = await publishRun(deps.fetch, request);
    }
    if (ended) return;
    if (answer.kind === "refused") publishText = answer.refusal.text;
    if (answer.kind === "failed") publishText = answer.detail;
    dispatch({ type: "publishSettled", at: at(), outcome: answer.kind });
  }

  /** Resolves after PUBLISH_RETRY_DELAY_MS on the session's clock, or at once when the session is disposed. */
  function waitForRetry(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (ended) {
        resolve();
        return;
      }
      const handle = deps.clock.setTimer(() => {
        cancelRetry = null;
        resolve();
      }, PUBLISH_RETRY_DELAY_MS);
      cancelRetry = () => {
        deps.clock.clearTimer(handle);
        cancelRetry = null;
        resolve();
      };
    });
  }

  return {
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(pair) {
      if (controller.status !== "idle" || ended) return;
      dispatch({ type: "start", at: at(), pair });
    },
    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
      await player?.idle();
    },
    dispose() {
      ended = true;
      abort.abort();
      deps.clock.clearTimer(deadline);
      cancelRetry?.();
      player?.stop();
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers

function attemptOf(attempt: number): 0 | 1 | 2 {
  if (attempt === 0 || attempt === 1 || attempt === 2) return attempt;
  throw new Error(`Attempt ${String(attempt)} is not 0, 1 or 2`);
}

function repairView(request: Extract<GenerateRequestBody, { attempt: 1 | 2 }>): RepairView {
  const { repair } = request;
  const failed = repair.kind === "check" ? ALIVE_CHECK_NAMES[repair.check] : repair.kind === "format" ? "format" : "parse check";
  return { attempt: request.attempt, kind: repair.kind, check: repair.kind === "check" ? repair.check : null, label: `Repair ${String(request.attempt)}: ${failed}` };
}

function inputView(slot: "A" | "B", side: { readonly record: InputOutcome; readonly creditLine: CreditLine }): InputView {
  const { record } = side;
  const name = getCatalogEntry(record.entryId)?.name ?? record.entryId;
  if (record.source === "failed") return { slot, entryId: record.entryId, name, source: "failed", at: record.attemptedAt, errorText: record.errorText, creditLine: side.creditLine };
  const errorText = record.source === "fossil" ? (record.errorText ?? null) : null;
  return { slot, entryId: record.entryId, name, source: record.source, at: record.fetchedAt, errorText, creditLine: side.creditLine };
}

/** The SSE body as an async iterable; notes in `reading.lost` when reading itself failed (the connection dropped). */
async function* chunks(body: ReadableStream<Uint8Array>, reading: { lost: boolean }): AsyncGenerator<Uint8Array, void, undefined> {
  const reader = body.getReader();
  try {
    for (;;) {
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await reader.read();
      } catch (error: unknown) {
        reading.lost = true;
        throw error;
      }
      if (result.done) return;
      yield result.value;
    }
  } finally {
    reader.releaseLock();
    await body.cancel().catch(() => undefined);
  }
}
