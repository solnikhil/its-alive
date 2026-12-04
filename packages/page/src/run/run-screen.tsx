// The run screen (task 23.1; R31.7, R32.3). Phase 3 put the Deck (task 25)
// where the two Catalog selects were and replaces the plain panels with the
// Panels (task 26); the Locked_Frame embed stays.
//
// The Deck's two picks and its Start button start a Run: the session
// (session.ts) posts the two ids to /api/run and drives the Run_Controller
// through generate, parse, run, check and repair. The Panels
// (../panels/panels.tsx) show the REQUIREMENTS, DESIGN and CODE sections as
// they stream, written with textContent only (R32.3), and each input's
// source as it arrives. The final state,
// the Tombstone (Stage, failed check, full error text, R22.9) and the
// publish outcome are shown outside the frame, as text.
//
// The screen's own logic lives in session.ts and the pure helpers below,
// which are unit-tested in Node; this file only draws a snapshot.
//
// Test hooks: the elements the end-to-end spec and the gate script read carry
// data-testid attributes, and the status element carries the controller's
// status, Stage and Attempt as data attributes. Each repair item carries its
// Attempt, kind and failed check; the Tombstone carries its error type.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import { CreditsFooter } from "../credits/credits-footer.tsx";
import { Deck } from "../deck/deck.tsx";
import { InputSources, Panels } from "../panels/panels.tsx";
import { useReducedMotion } from "../reduced-motion.ts";
import { AliveBadge, Celebration } from "../verdict/alive-moment.tsx";
import { BurialScene } from "../verdict/burial-scene.tsx";
import { failedName, levelLabel, readScoreboard, recordVerdict, reviveLabel, type ScoreStorage, type Scoreboard as ScoreboardCounts } from "../game/game.ts";
import { Scoreboard } from "../game/scoreboard.tsx";
import { LabBench } from "./lab-bench.tsx";
import type { ControllerState, RunPair } from "./controller.ts";
import { INITIAL_STATE } from "./controller.ts";
import type { FrameHost } from "./frame-host.ts";
import { LockedFrame } from "./frame-host.ts";
import type { DecodedImage, MediaDependencies } from "./frame-host-media.ts";
import type { ServerFetch } from "./api.ts";
import type { RepairView, RunSession, SessionClock, SessionSnapshot } from "./session.ts";
import { createRunSession } from "./session.ts";
import "./run-screen.css";

// ---------------------------------------------------------------------------
// Pure helpers

/** One line describing where the Run is, in the lab's voice. */
export function describeStatus(state: ControllerState): string {
  switch (state.status) {
    case "idle":
      return "Pick two cards and press Start.";
    case "active": {
      const attempt = state.attempt === 0 ? "" : ` (repair ${String(state.attempt)})`;
      const stage: Record<typeof state.stage, string> = {
        fetch: "Fetching both inputs",
        generate: "The model is writing the creature",
        parse: "Checking the code parses",
        run: "Running the creature in the locked frame",
        check: "Checking whether it lives",
        repair: "Asking for a repair",
      };
      return `${stage[state.stage]}${attempt}…`;
    }
    case "alive":
      return `IT'S ALIVE! It passed all six checks on attempt ${String(state.attempt + 1)}.`;
    case "buried":
      return `Buried at ${state.stage}${state.check === null ? "" : `, check ${String(state.check.number)} "${state.check.name}"`}.`;
  }
}

/** The publish outcome, in words; null while there is nothing to say. */
export function describePublish(state: ControllerState, publishText: string | null): string | null {
  if (state.status !== "alive" && state.status !== "buried") return null;
  const place = state.status === "alive" ? "the Gallery" : "the Graveyard";
  switch (state.publish) {
    case "none":
      return null;
    case "sending":
      return `Publishing to ${place}…`;
    case "published":
      return `Published to ${place}.`;
    case "refused":
      return `The Server did not publish it: ${publishText ?? "refused"}`;
    case "failed":
      return `Publishing failed: ${publishText ?? "no answer"}`;
  }
}

// ---------------------------------------------------------------------------
// The screen

export interface RunScreenEnvironment {
  /** The Page's frame host for the iframe the screen renders. */
  createHost(iframe: () => HTMLIFrameElement | null): FrameHost;
  readonly fetch: ServerFetch;
  readonly media: MediaDependencies<DecodedImage>;
  readonly clock: SessionClock;
  /** Where the header's scoreboard keeps its counts (localStorage in the browser); none keeps them in memory only. */
  readonly scores?: ScoreStorage | null;
}

export interface RunScreenProps {
  readonly environment: RunScreenEnvironment;
}

const IDLE_SNAPSHOT: SessionSnapshot = {
  controller: INITIAL_STATE,
  panels: { requirements: "", design: "", code: "", active: null, label: null },
  inputs: [],
  repairs: [],
  frame: { status: "ok" },
  player: null,
  publishText: null,
};

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

function useSnapshot(session: RunSession | null): SessionSnapshot {
  const subscribe = session === null ? NO_SUBSCRIPTION : session.subscribe;
  const read = session === null ? () => IDLE_SNAPSHOT : session.snapshot;
  return useSyncExternalStore(subscribe, read, read);
}

export function RunScreen({ environment }: RunScreenProps): ReactElement {
  const iframe = useRef<HTMLIFrameElement | null>(null);
  const [host, setHost] = useState<FrameHost | null>(null);
  const [session, setSession] = useState<RunSession | null>(null);
  const snapshot = useSnapshot(session);

  useEffect(() => {
    // The host listens before the frame can announce itself (frame-host.ts).
    const created = environment.createHost(() => iframe.current);
    setHost(created);
    return () => {
      created.dispose();
    };
  }, [environment]);

  useEffect(() => () => session?.dispose(), [session]);

  const running = snapshot.controller.status === "active";
  const start = useCallback(
    (pair: RunPair) => {
      if (host === null || running || pair.a === pair.b) return;
      void host.connected.then(() => {
        const next = createRunSession({ fetch: environment.fetch, frame: host, media: environment.media, clock: environment.clock });
        setSession(next);
        next.start(pair);
      });
    },
    [environment, host, running],
  );

  const state = snapshot.controller;
  const publish = describePublish(state, snapshot.publishText);

  // The scoreboard counts each session's verdict once, when it lands.
  const scores = environment.scores ?? null;
  const [board, setBoard] = useState<ScoreboardCounts>(() => readScoreboard(scores));
  const counted = useRef<RunSession | null>(null);
  const verdict = state.status === "alive" || state.status === "buried" ? state.status : null;
  useEffect(() => {
    if (session === null || verdict === null || counted.current === session) return;
    counted.current = session;
    setBoard(recordVerdict(scores, verdict));
  }, [session, verdict, scores]);
  const reduced = useReducedMotion();
  const chamber = useRef<HTMLElement | null>(null);

  // The screen never scrolls by itself. A Run that lives offers a button
  // that brings the chamber into view, so the visitor chooses when to look.
  const meetCreature = useCallback(() => {
    const target = chamber.current;
    if (target !== null && typeof target.scrollIntoView === "function") target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  }, [reduced]);

  return (
    <main className="run-screen" data-run-status={state.status}>
      <header className="run-screen__header">
        <div className="run-screen__hud">
          <p className="run-screen__kicker lab-tag">The Frankenstein API lab</p>
          <Scoreboard board={board} />
        </div>
        <h1 className="run-screen__title">
          <span className="run-screen__bolt run-screen__bolt--left" aria-hidden="true" />
          <span className="run-screen__wordmark">IT&apos;S ALIVE!</span>
          <span className="run-screen__bolt run-screen__bolt--right" aria-hidden="true" />
        </h1>
        <p className="run-screen__tagline">Match two free APIs. The lab stitches a creature from their live data and checks whether it lives.</p>
        <ol className="run-screen__how" aria-label="How it works">
          <li>
            <span className="run-screen__how-step" aria-hidden="true">
              1
            </span>
            Pick two API cards from the Morgue
          </li>
          <li>
            <span className="run-screen__how-step" aria-hidden="true">
              2
            </span>
            A model stitches a creature from their live data
          </li>
          <li>
            <span className="run-screen__how-step" aria-hidden="true">
              3
            </span>
            Six checks: ALIVE, or buried in the Graveyard
          </li>
        </ol>
      </header>

      <Deck onStart={start} startDisabled={host === null || running} startLabel={state.status === "idle" ? "Start" : "Start another"} />

      <LabBench state={state}>
        <div className="run-screen__status-row">
          <p className="run-screen__status" data-testid="run-status" data-status={state.status} data-stage={"stage" in state ? state.stage : ""} data-attempt={"attempt" in state ? String(state.attempt) : ""} role="status">
            {describeStatus(state)}
          </p>
          {state.status === "alive" || state.status === "buried" ? (
            <button type="button" className="run-screen__meet" onClick={meetCreature}>
              {state.status === "alive" ? "Meet the creature" : "Visit the grave"}
            </button>
          ) : null}
        </div>
      </LabBench>

      <InputSources pair={state.status === "idle" ? null : state.pair} inputs={snapshot.inputs} />

      <Panels panels={snapshot.panels} />

      {snapshot.repairs.length > 0 ? <RepairList repairs={snapshot.repairs} /> : null}

      {snapshot.frame.status === "unavailable" ? (
        <p className="run-screen__alert" role="alert" data-testid="frame-unavailable">
          {snapshot.frame.message}
        </p>
      ) : null}

      {state.status === "alive" ? <Celebration key={state.runId} clock={environment.clock} /> : null}

      <section ref={chamber} className="chamber" data-chamber={state.status} aria-label="The chamber">
        <div className="chamber__verdict">
          {state.status === "alive" ? <AliveBadge attempt={state.attempt} /> : null}
          {state.status === "buried" ? <BurialScene state={state} /> : null}
          {state.status === "idle" || state.status === "active" ? <ChamberWaiting status={state.status} /> : null}

          {publish === null ? null : (
            <p className="run-screen__publish" data-testid="publish-status" data-publish={"publish" in state ? state.publish : ""}>
              {publish}
            </p>
          )}

          {snapshot.player?.status === "failed" ? <p className="run-screen__alert" role="alert">{`The creature stopped: ${snapshot.player.errorText}`}</p> : null}
        </div>

        <section className="run-screen__creature" aria-label="The creature">
          <p className="run-screen__creature-label lab-tag" aria-hidden="true">
            Specimen tank · locked, no network
          </p>
          <div className="run-screen__tank">
            <LockedFrame title="The lab's locked frame" frameRef={iframe} />
            {state.status === "alive" ? null : (
              <p className="run-screen__tank-empty" aria-hidden="true">
                {state.status === "buried" ? "Nothing woke up in here." : state.status === "active" ? "The creature wakes in here." : "The tank is empty."}
              </p>
            )}
          </div>
        </section>
      </section>

      <CreditsFooter />
    </main>
  );
}

/** What the verdict side of the chamber says before there is a verdict. */
function ChamberWaiting({ status }: { readonly status: "idle" | "active" }): ReactElement {
  return (
    <div className="chamber-waiting" data-waiting={status}>
      <p className="chamber-waiting__title">{status === "idle" ? "No creature yet" : "Hold your breath…"}</p>
      <p className="chamber-waiting__text">
        {status === "idle"
          ? "Put two cards on the slab and press Start. A creature that passes all six checks is declared ALIVE; one that fails is buried with its cause of death."
          : "The lab is stitching. When the checks are done, the verdict lands here."}
      </p>
    </div>
  );
}

/** The repairs the Run asked for, one item per repair Attempt with its kind and failed check as data attributes. */
export function RepairList({ repairs }: { readonly repairs: readonly RepairView[] }): ReactElement {
  return (
    <ol className="run-screen__repairs" data-testid="repairs" aria-label="Repairs">
      {repairs.map((repair) => (
        <li key={repair.attempt} className="game-revive" data-testid="repair" data-attempt={String(repair.attempt)} data-kind={repair.kind} data-check={repair.check === null ? "" : String(repair.check)}>
          <span className="game-revive__tag">{reviveLabel(repair)}</span>
          <span className="game-revive__failed">{`failed: ${failedName(repair)}`}</span>
          <span className="game-revive__level">{`→ ${levelLabel(repair.attempt)}`}</span>
        </li>
      ))}
    </ol>
  );
}
