// The run screen (task 23.1; R31.7, R32.3), since 4 Dec 2026 the Monster
// Lab Arcade: one level at a time, each replacing the last (../arcade/).
//
// - The HUD, always on top: the wordmark, the scoreboard, the sound
//   switches, the level indicator and the run-status line.
// - The title screen: the pitch, the how-to and PRESS START.
// - LEVEL 1, the Morgue: the Deck (task 25). Its two picks and its Start
//   button start a Run: the session (session.ts) posts the two ids to
//   /api/run and drives the Run_Controller through generate, parse, run,
//   check and repair.
// - LEVEL 2, the operating table: the Attempt, the Panels (task 26) showing
//   REQUIREMENTS, DESIGN and CODE as they stream, written with textContent
//   only (R32.3), then the inputs' sources with their credits, and the
//   REVIVEs.
// - LEVEL 3, the jolt: the HP bar over the creature in the Locked_Frame.
// - The result: STAGE CLEAR with the ALIVE badge and the creature still
//   playable, or GAME OVER with the Tombstone (Stage, failed check, full
//   error text, R22.9); the publish outcome; PLAY AGAIN.
//
// The screen follows the Run (levels.ts runLevel) and never steers it; the
// visitor may go back to any level the Run has shown through the level
// indicator. Moving to a level moves focus to its heading.
//
// The Locked_Frame embed is mounted once for the whole page session, after
// the levels, and never moves in the DOM: the frame posts "ready" once and
// the host transfers one Port (frame-host.ts). On levels that do not show
// the creature the chamber stays laid out at full size behind the page,
// transparent, inert and hidden from assistive tech (run-screen.css).
//
// The screen's own logic lives in session.ts and the pure helpers below,
// which are unit-tested in Node; this file only draws a snapshot.
//
// Test hooks: the elements the end-to-end spec and the gate script read carry
// data-testid attributes, and the status element carries the controller's
// status, Stage and Attempt as data attributes. Each repair item carries its
// Attempt, kind and failed check; the Tombstone carries its error type. The
// main element carries the level on screen as data-level.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import { CreditsFooter } from "../credits/credits-footer.tsx";
import { DECK_HINT, DECK_TITLE, Deck } from "../deck/deck.tsx";
import { InputSources, Panels } from "../panels/panels.tsx";
import { AliveBadge, Celebration } from "../verdict/alive-moment.tsx";
import { BurialScene } from "../verdict/burial-scene.tsx";
import { describeBurial } from "../verdict/epitaph.ts";
import { attemptLabel, failedName, readScoreboard, recordVerdict, reviveLabel, reviveTitle, type ScoreStorage, type Scoreboard as ScoreboardCounts } from "../game/game.ts";
import { HealthBar } from "../game/health-bar.tsx";
import { Scoreboard } from "../game/scoreboard.tsx";
import { LevelIndicator } from "../arcade/level-indicator.tsx";
import { LevelScreen } from "../arcade/level-screen.tsx";
import { FIRST_VISITS, resultDelayMs, resultTitle, runLevel, type LevelId } from "../arcade/levels.ts";
import { useReducedMotion } from "../reduced-motion.ts";
import { SoundControls } from "../arcade/sound-controls.tsx";
import type { AudioHost, SoundEngine, SoundStorage } from "../arcade/sound.ts";
import { TitleScreen } from "../arcade/title-screen.tsx";
import { useSound } from "../arcade/use-sound.ts";
import { LabBench } from "./lab-bench.tsx";
import type { ControllerState, RunPair } from "./controller.ts";
import { INITIAL_STATE } from "./controller.ts";
import type { FrameHost } from "./frame-host.ts";
import { LockedFrame } from "./frame-host.ts";
import type { DecodedImage, MediaDependencies } from "./frame-host-media.ts";
import type { ServerFetch } from "./api.ts";
import type { RepairView, RunSession, SessionClock, SessionSnapshot } from "./session.ts";
import { createRunSession } from "./session.ts";
import "../arcade/arcade.css";
import "./run-screen.css";

// ---------------------------------------------------------------------------
// Pure helpers

/**
 * What the Morgue asks for, by how many cards are on the slab: Pick and
 * Skip until there are two, then Start experiment (which shows only then).
 */
export function morgueStatus(picks: number): string {
  if (picks >= 2) return "Pair ready. Press Start experiment.";
  if (picks === 1) return "One card on the slab. Pick one more: swipe right or press Pick, swipe left or press Skip.";
  return "Pick two cards: swipe right or press Pick, swipe left or press Skip.";
}

/** The Start button's words, the same in every state, so the HUD's "Press Start experiment" always names it. */
export const START_LABEL = "Start experiment";

/** LEVEL 1's intro once two cards are on the slab: the swipe tutorial is done with. */
export const PAIR_READY_HINT = "Press Start experiment. Replace B swaps the second card.";

/** LEVEL 1's intro, by how many cards are on the slab, beside the prompt (levelPrompt). */
export function morgueIntro(state: ControllerState, picks: number): string {
  return state.status !== "active" && picks >= 2 ? PAIR_READY_HINT : DECK_HINT;
}

/** LEVEL 2's intro: what to watch while the Run is under way, the lab notes in the past tense once it has ended. */
export function tableIntro(state: ControllerState): string {
  return state.status === "alive" || state.status === "buried" ? "What the model wrote. A failed attempt earned a REVIVE." : "Watch the model write it. A failed attempt earns a REVIVE.";
}

/** One line describing where the Run is, in the lab's voice. */
export function describeStatus(state: ControllerState): string {
  switch (state.status) {
    case "idle":
      return morgueStatus(0);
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
      return describeBurial(state);
  }
}

/** Over the tank between an ALIVE verdict and the creature being drawn (its images load first, session.ts play). */
export const PREPARING_SPECIMEN = "Preparing specimen…";

/**
 * The words over the specimen tank, or null once the creature is drawn in
 * it: `drawn` is whether the session's player exists, which it does only
 * after the creature's first view has been sent to the frame.
 */
export function tankMessage(status: ControllerState["status"], drawn: boolean): string | null {
  switch (status) {
    case "idle":
      return "The tank is empty.";
    case "active":
      return "The creature wakes in here.";
    case "buried":
      return "Nothing woke up in here.";
    case "alive":
      return drawn ? null : PREPARING_SPECIMEN;
  }
}

/** The run-status line between a verdict landing and the result screen. */
export const VERDICT_COMING = "The verdict is coming…";

/**
 * The HUD's run-status line. On the Morgue, between Runs, it says what to do
 * rather than repeating the last Run's verdict; a verdict shows here only
 * once the result screen has appeared. (The data attributes on the line
 * always carry the controller's own status, Stage and Attempt.)
 */
export function hudStatus(level: LevelId, state: ControllerState, verdictShown: boolean, picks = 0): string {
  if (level === "morgue" && state.status !== "active") return morgueStatus(picks);
  // The verdict is the result screen's to announce: until it appears, the HP bar is still filling or flatlining.
  if ((state.status === "alive" || state.status === "buried") && !verdictShown) return VERDICT_COMING;
  // The result screen's heading and certificate or Tombstone say the verdict; the HUD says what to do next.
  if (level === "result" && state.status === "alive") return PLAY_AGAIN_PROMPT;
  if (level === "result" && state.status === "buried") return `${describeBurial(state)} ${PLAY_AGAIN_AFTER_BURIAL}`;
  return describeStatus(state);
}

/** The HUD's line on the result screen of a creature that lives. */
export const PLAY_AGAIN_PROMPT = "Press PLAY AGAIN to stitch another pair.";
/** After a burial's epitaph on the result screen. */
export const PLAY_AGAIN_AFTER_BURIAL = "Press PLAY AGAIN to try another pair.";

/**
 * The publish outcome, in words; null while there is nothing to say. The
 * Page has no Gallery or Graveyard page yet, so it promises none: a published
 * Run is filed in the lab's records.
 */
export function describePublish(state: ControllerState, publishText: string | null): string | null {
  if (state.status !== "alive" && state.status !== "buried") return null;
  switch (state.publish) {
    case "none":
      return null;
    case "sending":
      return "Filing it in the lab's records…";
    case "published":
      return "Filed in the lab's records.";
    case "refused":
      return `The lab did not file it: ${publishText ?? "refused"}`;
    case "failed":
      return `Filing failed: ${publishText ?? "no answer"}`;
  }
}

/** The result screen's line for a publish that was refused or failed; describePublish's sentence sits behind it. */
export const PUBLISH_FAILED_LINE = "The lab could not file this one.";

/** The arcade prompt under a level's heading, from where the Run is and, on the Morgue, how many cards are on the slab. */
export function levelPrompt(level: LevelId, state: ControllerState, picks = 0): string | null {
  switch (level) {
    case "title":
      return null;
    case "morgue":
      if (state.status === "active") return "Experiment under way";
      return picks >= 2 ? "Pair ready" : picks === 1 ? "Insert one more specimen" : "Insert two specimens";
    case "table":
      return state.status === "active" ? (state.stage === "repair" ? "Revive!" : "Stitching…") : "Lab notes";
    case "jolt":
      // Once the verdict lands the HP bar says it, after its fill has finished (health-bar.tsx).
      return state.status === "active" ? "Jolt!" : null;
    case "result":
      // The heading alone says STAGE CLEAR or GAME OVER.
      return null;
  }
}

/** Plays one blip per passed check as the verdict lands, with the HP bar's fill on LEVEL 3. */
export function playCheckBlips(sound: Pick<SoundEngine, "playChecks">, state: ControllerState): void {
  if (state.status === "alive") sound.playChecks(6, null);
  else if (state.status === "buried") sound.playChecks(state.check === null ? 0 : state.check.number - 1, null);
}

/** Plays the ALIVE fanfare or GAME OVER, when the result screen first shows the verdict. */
export function playVerdictCue(sound: Pick<SoundEngine, "play">, state: ControllerState): void {
  if (state.status === "alive") sound.play("alive");
  else if (state.status === "buried") sound.play("gameover");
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
  /** Web Audio and where the sound choice is kept; none means a silent screen. */
  readonly sound?: { readonly host: AudioHost | null; readonly storage: SoundStorage | null } | null;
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

type Headings = Partial<Record<LevelId, HTMLHeadingElement | null>>;

export function RunScreen({ environment }: RunScreenProps): ReactElement {
  const iframe = useRef<HTMLIFrameElement | null>(null);
  const [host, setHost] = useState<FrameHost | null>(null);
  const [session, setSession] = useState<RunSession | null>(null);
  const snapshot = useSnapshot(session);
  const sound = useSound(environment.sound?.host ?? null, environment.sound?.storage ?? null);
  const { engine } = sound;
  const reduced = useReducedMotion();

  useEffect(() => {
    // The host listens before the frame can announce itself (frame-host.ts).
    const created = environment.createHost(() => iframe.current);
    setHost(created);
    return () => {
      created.dispose();
    };
  }, [environment]);

  useEffect(() => () => session?.dispose(), [session]);

  // --- Levels -------------------------------------------------------------

  const [level, setLevel] = useState<LevelId>("title");
  /** How many cards are on the Deck's slab, as the Deck reports it: the Morgue's prompt and HUD line follow it. */
  const [picks, setPicks] = useState(0);
  const [visited, setVisited] = useState<ReadonlySet<LevelId>>(FIRST_VISITS);
  const headings = useRef<Headings>({});
  const shown = useRef<LevelId>("title");
  const resultTimer = useRef<unknown>(null);
  const { clock } = environment;

  // --- The verdict's announcement -----------------------------------------
  //
  // A verdict is announced when the result screen first shows it, after the
  // HP bar on LEVEL 3: then the HUD's status line says it, the scoreboard
  // counts it and the celebration plays. It stays announced for the session.
  // Both happen in the handlers that move the screen (go, start), never in
  // an effect.

  /** The session on screen, for the handlers. */
  const current = useRef<RunSession | null>(null);
  const [announced, setAnnounced] = useState<RunSession | null>(null);
  const scores = environment.scores ?? null;
  const [board, setBoard] = useState<ScoreboardCounts>(() => readScoreboard(scores));
  const counted = useRef<RunSession | null>(null);

  /** Counts a session's verdict on the scoreboard, once. */
  const count = useCallback(
    (which: RunSession | null) => {
      if (which === null || counted.current === which) return;
      const status = which.snapshot().controller.status;
      if (status !== "alive" && status !== "buried") return;
      counted.current = which;
      setBoard(recordVerdict(scores, status));
    },
    [scores],
  );

  /** The session whose verdict cue has played: once, on the result screen's first showing. */
  const cued = useRef<RunSession | null>(null);

  const go = useCallback(
    (next: LevelId) => {
      setLevel(next);
      setVisited((before) => (before.has(next) ? before : new Set([...before, next])));
      const which = current.current;
      if (next === "result" && which !== null) {
        const now = which.snapshot().controller;
        if (now.status === "alive" || now.status === "buried") {
          setAnnounced(which);
          count(which);
          if (cued.current !== which) {
            cued.current = which;
            playVerdictCue(engine, now);
          }
        }
      }
    },
    [count, engine],
  );

  const clearResultTimer = useCallback(() => {
    if (resultTimer.current !== null) clock.clearTimer(resultTimer.current);
    resultTimer.current = null;
  }, [clock]);

  useEffect(() => clearResultTimer, [clearResultTimer]);

  // A new level on screen: back to the top, focus on its heading.
  useEffect(() => {
    if (shown.current === level) return;
    shown.current = level;
    if (typeof window.scrollTo === "function") window.scrollTo(0, 0);
    headings.current[level]?.focus({ preventScroll: true });
  }, [level]);

  const headingRef = useCallback(
    (id: LevelId) => (element: HTMLHeadingElement | null) => {
      headings.current[id] = element;
    },
    [],
  );

  // --- Starting a Run -----------------------------------------------------

  const running = snapshot.controller.status === "active";
  const start = useCallback(
    (pair: RunPair) => {
      if (host === null || running || pair.a === pair.b) return;
      engine.play("start");
      void host.connected.then(() => {
        const next = createRunSession({ fetch: environment.fetch, frame: host, media: environment.media, clock: environment.clock });
        clearResultTimer();
        setVisited(FIRST_VISITS);
        // The screen follows the Run's level, and the sound its repairs and verdict.
        let at: LevelId | null = null;
        let repairs = 0;
        next.subscribe(() => {
          const now = next.snapshot();
          if (now.repairs.length > repairs) {
            repairs = now.repairs.length;
            engine.play("revive");
          }
          const level = runLevel(now.controller);
          if (level === at) return;
          const landedOnJolt = at === "jolt";
          at = level;
          if (level === "result") {
            // The blips go with the HP bar's fill; the verdict's cue waits for the result screen (go).
            if (landedOnJolt) playCheckBlips(engine, now.controller);
            clearResultTimer();
            resultTimer.current = environment.clock.setTimer(() => {
              resultTimer.current = null;
              go("result");
            }, resultDelayMs(landedOnJolt, reduced));
          } else if (level !== null) {
            go(level);
          }
        });
        // A Run started before the last one's result screen appeared still counts the last verdict.
        count(current.current);
        current.current = next;
        setSession(next);
        next.start(pair);
      });
    },
    [environment, host, running, engine, clearResultTimer, go, count, reduced],
  );

  const state = snapshot.controller;
  const publish = describePublish(state, snapshot.publishText);

  const verdict = state.status === "alive" || state.status === "buried" ? state.status : null;
  const verdictShown = verdict !== null && session !== null && announced === session;

  const onDeckMove = useCallback(
    (move: "pick" | "skip" | "put-back") => {
      engine.play(move === "pick" ? "pick" : "skip");
    },
    [engine],
  );

  // The creature is on show on LEVEL 3 and, once it lives, on the result screen.
  const tankShown = level === "jolt" || (level === "result" && state.status === "alive");
  // The overlay stays until the creature is drawn, so the tank is never an empty box while the HP bar fills.
  const tank = tankMessage(state.status, snapshot.player !== null);

  return (
    <main className="run-screen arcade" data-run-status={state.status} data-level={level}>
      <header className="hud">
        <div className="hud__bar">
          <h1 className="hud__brand">IT&apos;S ALIVE!</h1>
          <Scoreboard board={board} />
          <SoundControls settings={sound.settings} onToggleSound={sound.toggleSound} onToggleMusic={sound.toggleMusic} />
        </div>
        <LevelIndicator level={level} visited={visited} onGo={go} />
        <p className="hud__status run-screen__status" data-testid="run-status" data-status={state.status} data-stage={"stage" in state ? state.stage : ""} data-attempt={"attempt" in state ? String(state.attempt) : ""} role="status">
          {hudStatus(level, state, verdictShown, picks)}
        </p>
      </header>

      {snapshot.frame.status === "unavailable" ? (
        <p className="run-screen__alert" role="alert" data-testid="frame-unavailable">
          {snapshot.frame.message}
        </p>
      ) : null}

      <div className="screens">
        <TitleScreen
          current={level === "title"}
          headingRef={headingRef("title")}
          onStart={() => {
            engine.play("coin");
            go("morgue");
          }}
        />

        <LevelScreen id="morgue" current={level === "morgue"} headingRef={headingRef("morgue")} title={DECK_TITLE} prompt={levelPrompt("morgue", state, picks)} promptBlinks={!running} intro={<p>{morgueIntro(state, picks)}</p>}>
          <Deck onStart={start} onMove={onDeckMove} onPicksChange={setPicks} startDisabled={host === null || running} startLabel={START_LABEL} current={level === "morgue"} />
        </LevelScreen>

        <LevelScreen
          id="table"
          current={level === "table"}
          headingRef={headingRef("table")}
          prompt={levelPrompt("table", state)}
          intro={<p>{tableIntro(state)}</p>}
          action={verdictShown ? <BackToResult testId="back-to-result" label="Back to result" onGo={go} /> : null}
        >
          {/* The repair Attempt's label sits on the Attempt's row, so the panels start higher. */}
          <LabBench state={state} revive={snapshot.panels.label === null ? null : reviveOf(snapshot.repairs, snapshot.panels.label)} />
          {/* The streaming text first: it is what this level is about; the inputs' sources and credits follow. */}
          <Panels panels={snapshot.panels} showLabel={false} />
          <InputSources pair={state.status === "idle" ? null : state.pair} inputs={snapshot.inputs} />
          {snapshot.repairs.length > 0 ? <RepairList repairs={snapshot.repairs} /> : null}
        </LevelScreen>

        <LevelScreen
          id="jolt"
          current={level === "jolt"}
          headingRef={headingRef("jolt")}
          prompt={levelPrompt("jolt", state)}
          intro={<p>It wakes below, with no network. Each of the six checks it passes fills a bar of HP.</p>}
          action={verdictShown ? <BackToResult testId="see-result" label="See result" onGo={go} /> : null}
        >
          <HealthBar state={state} current={level === "jolt"} />
        </LevelScreen>

        <LevelScreen id="result" current={level === "result"} headingRef={headingRef("result")} title={resultTitle(state)} prompt={levelPrompt("result", state)} tone={verdict}>
          <div className="result">
            {/* The verdict, then straight away what to do next; the Tombstone's long text comes after the actions. */}
            {state.status === "alive" ? <AliveBadge attempt={state.attempt} pair={state.pair} current={level === "result"} /> : null}
            {state.status === "alive" ? <p className="result__play">Your creature lives in the specimen tank. Press its buttons to play with it.</p> : null}
            {/* The actions and the publish badge share one compact row; from 1,024 px a burial's row sits beside the GAME OVER heading (arcade.css). */}
            <div className="result__bar">
              <div className="result__actions">
                <button
                  type="button"
                  className="arcade-button arcade-button--go"
                  data-testid="play-again"
                  onClick={() => {
                    engine.play("coin");
                    go("morgue");
                  }}
                >
                  Play again
                </button>
                <button
                  type="button"
                  className="arcade-button"
                  data-testid="read-notes"
                  onClick={() => {
                    go("table");
                  }}
                >
                  Read the lab notes
                </button>
              </div>
              {publish === null ? null : "publish" in state && (state.publish === "refused" || state.publish === "failed") ? (
                // A short line in the lab's voice; the Server's own sentence stays one press away.
                <div className="run-screen__publish" data-testid="publish-status" data-publish={state.publish}>
                  <details className="run-screen__publish-details">
                    <summary>{PUBLISH_FAILED_LINE}</summary>
                    <span>{publish}</span>
                  </details>
                </div>
              ) : (
                <p className="run-screen__publish" data-testid="publish-status" data-publish={"publish" in state ? state.publish : ""}>
                  {publish}
                </p>
              )}
            </div>
            {snapshot.player?.status === "failed" ? <p className="run-screen__alert" role="alert">{`The creature stopped: ${snapshot.player.errorText}`}</p> : null}
            {state.status === "buried" ? <BurialScene state={state} current={level === "result"} /> : null}
          </div>
        </LevelScreen>
      </div>

      <section className="chamber" data-chamber={state.status} data-shown={tankShown ? "true" : "false"} aria-label="The chamber" aria-hidden={tankShown ? undefined : true} inert={!tankShown}>
        <section className="run-screen__creature" aria-label="The creature">
          <p className="run-screen__creature-label lab-tag" aria-hidden="true">
            Specimen tank · locked, no network
          </p>
          <div className="run-screen__tank">
            <LockedFrame title="The lab's locked frame" frameRef={iframe} />
            {tank === null ? null : (
              <p className="run-screen__tank-empty" data-testid="tank-message" aria-hidden="true">
                {tank}
              </p>
            )}
          </div>
        </section>
      </section>

      {/* Plays once, when the result screen first shows a living creature, and then leaves the page (it stays mounted, empty, so a revisit does not replay it). */}
      {state.status === "alive" && verdictShown ? <Celebration key={state.runId} clock={environment.clock} /> : null}

      <CreditsFooter level={level} />
    </main>
  );
}

/**
 * The panels' repair label in the arcade's words, "REVIVE 1 · PARSE CHECK",
 * from the last repair the session made (whose label the panels carry); the
 * session's own label when there is no such repair.
 */
export function reviveOf(repairs: readonly RepairView[], label: string): string {
  const last = repairs.at(-1);
  return last?.label === label ? reviveTitle(last) : label;
}

/** On a level revisited after the verdict: one press back to the result screen. */
function BackToResult({ testId, label, onGo }: { readonly testId: string; readonly label: string; readonly onGo: (level: LevelId) => void }): ReactElement {
  return (
    <button
      type="button"
      className="arcade-button arcade-button--go"
      data-testid={testId}
      onClick={() => {
        onGo("result");
      }}
    >
      <span aria-hidden="true">★ </span>
      {label}
    </button>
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
          <span className="game-revive__level">{`→ ${attemptLabel(repair.attempt)}`}</span>
        </li>
      ))}
    </ol>
  );
}
