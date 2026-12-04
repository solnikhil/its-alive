// The run screen (task 23.1; R31.7, R32.3), since 5 Dec 2026 an arcade
// cabinet minigame that plays inside a monitor (../arcade/cabinet.css):
//
// - The cabinet: a dark room, the monitor's bezel with its IT'S ALIVE!
//   badge and power LED, and the screen, a fixed 16:9 stage that
//   letterboxes inside the bezel with no page scroll at desktop sizes (a
//   portrait cabinet that scrolls below 700 px wide or 540 px tall). The
//   <main> element is the screen; the HUD and every scene are inside it.
// - The HUD (../arcade/hud.tsx): SCORE and HI, the level markers and
//   TRY n/3 · CONTINUES n, SFX, MUSIC and CREDITS.
// - The scenes, one at a time: the attract screen; LEVEL 1, the Morgue (the
//   Deck); LEVEL 2, the operating table (the CRT with REQUIREMENTS, DESIGN
//   and CODE, written with textContent only, R32.3, and the stitch meter);
//   LEVEL 3, the jolt (the creature's tank and the six check tiles); STAGE
//   CLEAR (the certificate and the tally beside the playable tank) or GAME
//   OVER (one Tombstone and the tally). Every scene is a grid area set of
//   the screen's one grid (cabinet.css), so the chamber can sit in a scene
//   without moving in the DOM.
// - The monitor's own motion (cabinet.css .screen-fx): a power-on at load,
//   a channel switch on every scene change, a flash for a verdict and a
//   signal loss for GAME OVER. Decoration only: pointer-events none, under
//   the chamber, and none of it under reduced motion.
//
// The screen follows the Run (levels.ts runLevel) and never steers it.
// Between Runs the visitor may go back to any scene the Run has shown;
// during a Run the markers are locked. Moving to a scene focuses its
// heading; Enter on that heading (or with nothing focused) does the scene's
// default: PRESS START, Pick or Start experiment, focus the CRT's tab, PLAY
// AGAIN.
//
// The Locked_Frame embed is mounted once for the whole page session, after
// the scenes, and never moves in the DOM: the frame posts "ready" once and
// the host transfers one Port (frame-host.ts). Off the jolt and a living
// result the chamber stays laid out at full size behind the screen,
// transparent, inert and hidden from assistive tech (run-screen.css). No
// filter, blur or overlay ever sits on the iframe.
//
// Test hooks: the elements the end-to-end spec and the gate script read carry
// data-testid attributes, and the status element carries the controller's
// status, Stage and Attempt as data attributes. Each repair item carries its
// Attempt, kind and failed check; the Tombstone carries its error type. The
// main element carries the level on screen as data-level.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import { getCatalogEntry } from "@its-alive/shared";
import { ArcadeDialog } from "../arcade/dialog.tsx";
import { CreditsButton } from "../credits/credits-footer.tsx";
import { CreditText } from "../credits/credit-line.tsx";
import { DECK_HINT, DECK_TITLE, Deck } from "../deck/deck.tsx";
import { InputSources, Panels, type DocumentSet } from "../panels/panels.tsx";
import { AliveBadge, Celebration } from "../verdict/alive-moment.tsx";
import { BurialScene } from "../verdict/burial-scene.tsx";
import { describeBurial } from "../verdict/epitaph.ts";
import { attemptLabel, failedName, readHighScore, readScoreboard, recordVerdict, reviveLabel, reviveTitle, runScore, settleHighScore, type ScoreStorage, type Scoreboard as ScoreboardCounts } from "../game/game.ts";
import { HealthBar } from "../game/health-bar.tsx";
import { Scoreboard } from "../game/scoreboard.tsx";
import { ScoreTally } from "../game/tally.tsx";
import { Hud } from "../arcade/hud.tsx";
import { LevelScreen } from "../arcade/level-screen.tsx";
import { FIRST_VISITS, resultDelayMs, resultTitle, runLevel, type LevelId } from "../arcade/levels.ts";
import { useReducedMotion } from "../reduced-motion.ts";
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
import type { InputView, RepairView, RunSession, SessionClock, SessionSnapshot } from "./session.ts";
import { createRunSession } from "./session.ts";
import "../arcade/cabinet.css";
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

/** The Start button's words, the same in every state, so the status line's "Press Start experiment" always names it. */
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
 * after the creature's first view has been sent to the frame; `stopped`
 * whether that player failed.
 */
export function tankMessage(status: ControllerState["status"], drawn: boolean, stopped = false): string | null {
  switch (status) {
    case "idle":
      return "Tank empty";
    case "active":
      return "Charging…";
    case "buried":
      return "No signal";
    case "alive":
      if (stopped) return "Specimen stopped";
      return drawn ? null : PREPARING_SPECIMEN;
  }
}

/** The run-status line between a verdict landing and the result screen. */
export const VERDICT_COMING = "The verdict is coming…";

/**
 * The status line on the screen's bottom rail. On the Morgue, between Runs,
 * it says what to do rather than repeating the last Run's verdict; a
 * verdict shows here only once the result screen has appeared. (The data
 * attributes on the line always carry the controller's own status, Stage
 * and Attempt.)
 */
export function hudStatus(level: LevelId, state: ControllerState, verdictShown: boolean, picks = 0): string {
  if (level === "morgue" && state.status !== "active") return morgueStatus(picks);
  // The verdict is the result screen's to announce: until it appears, the check tiles are still lighting.
  if ((state.status === "alive" || state.status === "buried") && !verdictShown) return VERDICT_COMING;
  // The result screen's heading and certificate or Tombstone say the verdict; the line says what to do next.
  if (level === "result" && state.status === "alive") return PLAY_AGAIN_PROMPT;
  if (level === "result" && state.status === "buried") return `${describeBurial(state)} ${PLAY_AGAIN_AFTER_BURIAL}`;
  return describeStatus(state);
}

/** The status line on the result screen of a creature that lives. */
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

/** The rail's short filing words: FILING…, FILED or FILING FAILED; null while there is nothing to say. */
export function filingLabel(state: ControllerState): string | null {
  if (state.status !== "alive" && state.status !== "buried") return null;
  switch (state.publish) {
    case "none":
      return null;
    case "sending":
      return "Filing…";
    case "published":
      return "Filed";
    case "refused":
    case "failed":
      return "Filing failed";
  }
}

/** The arcade prompt beside a level's heading, from where the Run is and, on the Morgue, how many cards are on the slab. */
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
      // Once the verdict lands the check tiles say it.
      return state.status === "active" ? "Charging…" : null;
    case "result":
      // The heading alone says STAGE CLEAR or GAME OVER.
      return null;
  }
}

/** Plays one blip per passed check as the verdict lands, with the check tiles on LEVEL 3. */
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
  /** Where the scoreboard and the high score are kept (localStorage in the browser); none keeps them in memory only. */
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

/** A one-off monitor effect: n restarts its animation (a new element each time). */
interface ScreenEffect {
  readonly n: number;
  readonly kind: "switch" | "alive" | "buried";
}

export function RunScreen({ environment }: RunScreenProps): ReactElement {
  const iframe = useRef<HTMLIFrameElement | null>(null);
  const [host, setHost] = useState<FrameHost | null>(null);
  const [session, setSession] = useState<RunSession | null>(null);
  const snapshot = useSnapshot(session);
  const sound = useSound(environment.sound?.host ?? null, environment.sound?.storage ?? null);
  const { engine } = sound;
  const reduced = useReducedMotion();

  // A layout effect, so the host listens before the frame can announce itself
  // (frame-host.ts): it runs in the same task as the commit that puts the
  // iframe in the document, and the frame's "ready" is a later task. A
  // passive effect can run after that "ready", which the host then never
  // sees (kiro-log, 5 Dec 2026).
  useLayoutEffect(() => {
    const created = environment.createHost(() => iframe.current);
    setHost(created);
    return () => {
      created.dispose();
    };
  }, [environment]);

  useEffect(() => () => session?.dispose(), [session]);

  // --- Levels -------------------------------------------------------------

  const [level, setLevel] = useState<LevelId>("title");
  /** How many cards are on the Deck's slab, as the Deck reports it: the Morgue's prompt and status line follow it. */
  const [picks, setPicks] = useState(0);
  const [visited, setVisited] = useState<ReadonlySet<LevelId>>(FIRST_VISITS);
  const headings = useRef<Headings>({});
  const shown = useRef<LevelId>("title");
  const resultTimer = useRef<unknown>(null);
  const { clock } = environment;
  /** The monitor's last channel switch or verdict flash. */
  const [effect, setEffect] = useState<ScreenEffect | null>(null);
  const effects = useRef(0);
  const play = useCallback((kind: ScreenEffect["kind"]) => {
    effects.current += 1;
    setEffect({ n: effects.current, kind });
  }, []);

  // --- The verdict's announcement -----------------------------------------
  //
  // A verdict is announced when the result screen first shows it, after the
  // check tiles on LEVEL 3: then the status line says it, the scoreboard
  // counts it, the score settles against the high score and the celebration
  // plays. It stays announced for the session. All of it happens in the
  // handlers that move the screen (go, start), never in an effect.

  /** The session on screen, for the handlers. */
  const current = useRef<RunSession | null>(null);
  const [announced, setAnnounced] = useState<RunSession | null>(null);
  const scores = environment.scores ?? null;
  const [board, setBoard] = useState<ScoreboardCounts>(() => readScoreboard(scores));
  const counted = useRef<RunSession | null>(null);
  const [high, setHigh] = useState(() => readHighScore(scores));
  const best = useRef(high);
  const settled = useRef<RunSession | null>(null);
  const [record, setRecord] = useState<RunSession | null>(null);

  /** Counts a session's verdict on the scoreboard and settles its score against the high score, once each. */
  const count = useCallback(
    (which: RunSession | null) => {
      if (which === null) return;
      const now = which.snapshot();
      const status = now.controller.status;
      if (status !== "alive" && status !== "buried") return;
      if (counted.current !== which) {
        counted.current = which;
        setBoard(recordVerdict(scores, status));
      }
      // A cabinet fault skips the scoring.
      if (settled.current !== which && now.frame.status === "ok") {
        settled.current = which;
        const score = runScore(now.controller);
        if (score !== null) {
          const update = settleHighScore(scores, best.current, score.total);
          best.current = update.high;
          setHigh(update.high);
          if (update.record) setRecord(which);
        }
      }
    },
    [scores],
  );

  /** The session whose verdict cue has played: once, on the result screen's first showing. */
  const cued = useRef<RunSession | null>(null);

  const go = useCallback(
    (next: LevelId) => {
      if (shown.current !== next) play("switch");
      setLevel(next);
      setVisited((before) => (before.has(next) ? before : new Set([...before, next])));
      const which = current.current;
      if (next === "result" && which !== null) {
        const now = which.snapshot();
        const status = now.controller.status;
        if (status === "alive" || status === "buried") {
          setAnnounced(which);
          count(which);
          if (cued.current !== which && now.frame.status === "ok") {
            cued.current = which;
            playVerdictCue(engine, now.controller);
            play(status);
          }
        }
      }
    },
    [count, engine, play],
  );

  const clearResultTimer = useCallback(() => {
    if (resultTimer.current !== null) clock.clearTimer(resultTimer.current);
    resultTimer.current = null;
  }, [clock]);

  useEffect(() => clearResultTimer, [clearResultTimer]);

  // A new level on screen: focus on its heading. The screen never scrolls the page while a scene is on it.
  useEffect(() => {
    if (shown.current === level) return;
    shown.current = level;
    headings.current[level]?.focus({ preventScroll: true });
  }, [level]);

  const headingRef = useCallback(
    (id: LevelId) => (element: HTMLHeadingElement | null) => {
      headings.current[id] = element;
    },
    [],
  );
  const currentHeading = useCallback((): HTMLElement | null => headings.current[shown.current] ?? null, []);

  // --- The CRT's earlier documents and the REVIVE flash ---------------------

  const [history, setHistory] = useState<readonly DocumentSet[]>([]);
  /** Counts Runs, so the CRT starts each one following the stream. */
  const [runNumber, setRunNumber] = useState(0);
  const [flash, setFlash] = useState<RepairView | null>(null);
  const flashTimer = useRef<unknown>(null);
  const clearFlash = useCallback(() => {
    if (flashTimer.current !== null) clock.clearTimer(flashTimer.current);
    flashTimer.current = null;
    setFlash(null);
  }, [clock]);
  const showFlash = useCallback(
    (repair: RepairView) => {
      if (flashTimer.current !== null) clock.clearTimer(flashTimer.current);
      setFlash(repair);
      flashTimer.current = clock.setTimer(() => {
        flashTimer.current = null;
        setFlash(null);
      }, REVIVE_FLASH_MS);
    },
    [clock],
  );
  useEffect(
    () => () => {
      if (flashTimer.current !== null) clock.clearTimer(flashTimer.current);
    },
    [clock],
  );

  // --- Starting a Run -----------------------------------------------------

  const running = snapshot.controller.status === "active";
  /** Latched from the Start press until the session exists, so a double press spends one Run. */
  const starting = useRef(false);
  /** The CABINET FAULT for a frame host that never connected; a session's own frame fault comes from its snapshot. */
  const [connectFault, setConnectFault] = useState<string | null>(null);
  const connectTimer = useRef<unknown>(null);
  useEffect(
    () => () => {
      if (connectTimer.current !== null) clock.clearTimer(connectTimer.current);
    },
    [clock],
  );
  const start = useCallback(
    (pair: RunPair) => {
      if (host === null || running || starting.current || pair.a === pair.b) return;
      starting.current = true;
      engine.play("start");
      // A frame that never answers ends the press with the cabinet fault and releases Start; a late answer does not start this press's Run.
      let waiting = true;
      const timer = environment.clock.setTimer(() => {
        if (!waiting) return;
        waiting = false;
        connectTimer.current = null;
        starting.current = false;
        setConnectFault(FRAME_NEVER_ANSWERED);
      }, FRAME_CONNECT_WAIT_MS);
      connectTimer.current = timer;
      void host.connected.then(() => {
        if (!waiting) return;
        waiting = false;
        environment.clock.clearTimer(timer);
        connectTimer.current = null;
        setConnectFault(null);
        const next = createRunSession({ fetch: environment.fetch, frame: host, media: environment.media, clock: environment.clock });
        clearResultTimer();
        setVisited(FIRST_VISITS);
        setHistory([]);
        setRunNumber((n) => n + 1);
        clearFlash();
        // The screen follows the Run's level, and the sound its repairs and verdict.
        let at: LevelId | null = null;
        let repairs = 0;
        // The CRT keeps each earlier Attempt's documents: when the session clears its panels for a repair, the last text before that is kept.
        let docAttempt = 0;
        let lastPanels = next.snapshot().panels;
        next.subscribe(() => {
          const now = next.snapshot();
          const nowAttempt = documentAttempt(now);
          if (nowAttempt !== docAttempt) {
            const kept: DocumentSet = { attempt: docAttempt, panels: lastPanels };
            setHistory((before) => [...before.filter((set) => set.attempt !== kept.attempt), kept].slice(-2));
            docAttempt = nowAttempt;
          }
          lastPanels = now.panels;
          if (now.repairs.length > repairs) {
            repairs = now.repairs.length;
            engine.play("revive");
            const repair = now.repairs.at(-1);
            if (repair !== undefined) showFlash(repair);
          }
          const level = runLevel(now.controller);
          if (level === at) return;
          const landedOnJolt = at === "jolt";
          at = level;
          if (level === "result") {
            // The blips go with the check tiles; the verdict's cue waits for the result screen (go).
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
        starting.current = false;
        setSession(next);
        next.start(pair);
      });
    },
    [environment, host, running, engine, clearResultTimer, go, count, reduced, clearFlash, showFlash],
  );

  const [causeOpen, setCauseOpen] = useState(false);
  const openCause = useCallback(() => {
    setCauseOpen(true);
  }, []);
  const closeCause = useCallback(() => {
    setCauseOpen(false);
  }, []);
  const [logOpen, setLogOpen] = useState(false);
  const openLog = useCallback(() => {
    setLogOpen(true);
  }, []);
  const closeLog = useCallback(() => {
    setLogOpen(false);
  }, []);

  const playAgain = useCallback(() => {
    engine.play("coin");
    go("morgue");
  }, [engine, go]);

  const pressStart = useCallback(() => {
    engine.play("coin");
    go("morgue");
  }, [engine, go]);

  const state = snapshot.controller;
  const publish = describePublish(state, snapshot.publishText);
  const filing = filingLabel(state);

  const verdict = state.status === "alive" || state.status === "buried" ? state.status : null;
  const verdictShown = verdict !== null && session !== null && announced === session;
  const score = runScore(state);
  // SCORE: zero during a Run, the earned check points once the verdict lands on LEVEL 3, the total on the result.
  const hudScore = score === null ? 0 : verdictShown ? score.total : level === "jolt" ? score.checks : 0;

  const onDeckMove = useCallback(
    (move: "pick" | "skip" | "put-back") => {
      engine.play(move === "pick" ? "pick" : "skip");
    },
    [engine],
  );

  // --- Enter: the scene's default, only from its heading or with nothing focused ---

  const defaultAction = useRef<(() => void) | null>(null);
  /** What the Deck does on Enter: Pick, or Start experiment once the pair is ready (deck.tsx). */
  const deckEnter = useRef<(() => void) | null>(null);
  const deckDefault = useCallback(() => {
    deckEnter.current?.();
  }, []);
  /** LEVEL 2's default: focus the CRT's selected tab. */
  const tableDefault = useCallback(() => {
    document.querySelector<HTMLElement>('[data-testid="screen-table"] [role="tab"][aria-selected="true"]')?.focus();
  }, []);
  const sceneDefault = level === "title" ? pressStart : level === "morgue" ? deckDefault : level === "table" ? tableDefault : level === "result" && verdictShown ? playAgain : null;
  useEffect(() => {
    defaultAction.current = sceneDefault;
  }, [sceneDefault]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Enter" || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (document.querySelector("dialog[open]") !== null) return;
      const target = event.target;
      if (target !== document.body && target !== headings.current[shown.current]) return;
      const action = defaultAction.current;
      if (action === null) return;
      event.preventDefault();
      action();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  // The creature is on show on LEVEL 3 and, once it lives, on the result screen.
  const tankShown = level === "jolt" || (level === "result" && state.status === "alive");
  const playable = tankShown && state.status === "alive";
  // The overlay stays until the creature is drawn, so the tank is never an empty box while the tiles light.
  const tank = tankMessage(state.status, snapshot.player !== null, snapshot.player?.status === "failed");
  const fault = snapshot.frame.status === "unavailable" ? snapshot.frame.message : connectFault;
  const attempt = state.status === "idle" ? null : state.attempt;

  return (
    <div className="cabinet">
      <div className="cabinet__monitor">
        <p className="cabinet__badge" aria-hidden="true">
          <svg className="cabinet__badge-bolt" viewBox="0 0 12 20" focusable="false">
            <path d="M7 0 0 11h5l-2 9 9-12H7z" />
          </svg>
          IT&apos;S ALIVE!
          <svg className="cabinet__badge-bolt cabinet__badge-bolt--right" viewBox="0 0 12 20" focusable="false">
            <path d="M7 0 0 11h5l-2 9 9-12H7z" />
          </svg>
        </p>
        <div className="cabinet__glass">
          <main className="run-screen arcade screen" data-run-status={state.status} data-level={level} data-tone={verdict ?? undefined}>
            <Hud
              score={hudScore}
              high={high}
              level={level}
              visited={visited}
              locked={running}
              attempt={attempt}
              onGo={go}
              sound={sound.settings}
              onToggleSound={sound.toggleSound}
              onToggleMusic={sound.toggleMusic}
              credits={
                <CreditsButton level={level} fallbackFocus={currentHeading}>
                  <div className="credits-extra">
                    <Scoreboard board={board} />
                    <RunCredits inputs={snapshot.inputs} />
                  </div>
                </CreditsButton>
              }
            />

            <div className="screens">
              <TitleScreen current={level === "title"} headingRef={headingRef("title")} onStart={pressStart} />

              <LevelScreen id="morgue" current={level === "morgue"} headingRef={headingRef("morgue")} title={DECK_TITLE} prompt={levelPrompt("morgue", state, picks)} promptBlinks={!running} intro={<p>{morgueIntro(state, picks)}</p>}>
                <Deck onStart={start} onMove={onDeckMove} onPicksChange={setPicks} startDisabled={host === null || running} startLabel={START_LABEL} current={level === "morgue"} enterRef={deckEnter} />
              </LevelScreen>

              <LevelScreen
                id="table"
                current={level === "table"}
                headingRef={headingRef("table")}
                prompt={levelPrompt("table", state)}
                promptBlinks={running}
                intro={<p>{tableIntro(state)}</p>}
                action={verdictShown ? <BackToResult testId="back-to-result" label="Back to result" onGo={go} /> : null}
              >
                <div className="scene-crt">
                  <Panels key={String(runNumber)} panels={snapshot.panels} showLabel={false} history={history} liveAttempt={documentAttempt(snapshot)} />
                </div>
                <aside className="scene-side" aria-label="The stitch meter">
                  <LabBench state={state} revive={snapshot.panels.label === null ? null : reviveOf(snapshot.repairs, snapshot.panels.label)} inputs={snapshot.inputs} flash={flash} />
                </aside>
                <div className="scene-rail">
                  <RunLogButton onOpen={openLog} />
                </div>
              </LevelScreen>

              <LevelScreen
                id="jolt"
                current={level === "jolt"}
                headingRef={headingRef("jolt")}
                prompt={levelPrompt("jolt", state)}
                promptBlinks={running}
                intro={<p>It wakes in the tank with no network. Six checks decide whether it lives.</p>}
                action={verdictShown ? <BackToResult testId="see-result" label="See result" onGo={go} /> : null}
              >
                <div className="scene-gate">
                  <HealthBar state={state} current={level === "jolt"} />
                </div>
                <div className="scene-rail">
                  <p className="scene-rail__note">Automatic check: the lab decides, never the creature.</p>
                </div>
              </LevelScreen>

              <LevelScreen id="result" current={level === "result"} headingRef={headingRef("result")} title={resultTitle(state)} prompt={levelPrompt("result", state)} tone={verdict}>
                {state.status === "alive" ? (
                  <div className="scene-info">
                    <AliveBadge attempt={state.attempt} pair={state.pair} current={level === "result"} fallbackFocus={currentHeading}>
                      {/* Plays once over the pair's line, when the result screen first shows a living creature, and then leaves (it stays mounted, empty, so a revisit does not replay it). */}
                      {verdictShown ? <Celebration key={state.runId} clock={environment.clock} /> : null}
                    </AliveBadge>
                    {score === null ? null : <ScoreTally score={score} record={record === session} runKey={state.runId} current={level === "result"} tone="alive" />}
                  </div>
                ) : null}
                {state.status === "buried" ? (
                  <>
                    <div className="scene-stone">
                      <BurialScene state={state} current={level === "result"} causeOpen={causeOpen} onCloseCause={closeCause} fallbackFocus={currentHeading} />
                    </div>
                    <div className="scene-tally">{score === null ? null : <ScoreTally score={score} record={record === session} runKey={state.runId ?? `buried-${String(state.endedAt)}`} current={level === "result"} tone="buried" />}</div>
                  </>
                ) : null}
                <div className="scene-rail result__bar">
                  <div className="result__actions">
                    <button type="button" className="arcade-button arcade-button--go" data-testid="play-again" onClick={playAgain}>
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
                      Lab notes
                    </button>
                    {state.status === "buried" ? (
                      <button type="button" className="arcade-button" data-testid="open-cause" aria-haspopup="dialog" onClick={openCause}>
                        Cause of death
                      </button>
                    ) : null}
                  </div>
                  <RunLogButton onOpen={openLog} />
                  {filing === null ? null : (
                    // The short word on the rail; the Server's whole sentence is read out with it and shown in full in the run log.
                    <p className="run-screen__publish" data-testid="publish-status" data-publish={"publish" in state ? state.publish : ""}>
                      <span aria-hidden="true">{filing}</span>
                      <span className="lab-sr-only">{publish}</span>
                    </p>
                  )}
                </div>
              </LevelScreen>
            </div>

            <section className="chamber" data-chamber={state.status} data-shown={tankShown ? "true" : "false"} data-scene={level} aria-label="The chamber" aria-hidden={tankShown ? undefined : true} inert={!playable}>
              <section className="tank" aria-label="The creature">
                <p className="tank__label" aria-hidden="true">
                  <span className="tank__name">{level === "result" ? "Play your creature" : "Specimen tank"}</span>
                  <span className="tank__note">locked · no network</span>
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

            {fault === null ? null : (
              <section className="cabinet-fault" aria-labelledby="cabinet-fault-title">
                <h2 className="cabinet-fault__title" id="cabinet-fault-title">
                  Cabinet fault
                </h2>
                <p className="cabinet-fault__message" role="alert" data-testid="frame-unavailable">
                  {fault}
                </p>
                <button
                  type="button"
                  className="arcade-button arcade-button--go"
                  data-testid="reload-cabinet"
                  onClick={() => {
                    window.location.reload();
                  }}
                >
                  Reload cabinet
                </button>
              </section>
            )}

            <ArcadeDialog open={logOpen} onClose={closeLog} title="Run log" testId="run-log" keepMounted fallbackFocus={currentHeading}>
              <RunLog snapshot={snapshot} publish={publish} />
            </ArcadeDialog>

            <p className="screen-status run-screen__status" data-testid="run-status" data-status={state.status} data-stage={"stage" in state ? state.stage : ""} data-attempt={"attempt" in state ? String(state.attempt) : ""} role="status">
              {hudStatus(level, state, verdictShown, picks)}
            </p>

            <div className="screen-fx" aria-hidden="true">
              <span className="screen-fx__power screen-fx__power--top" />
              <span className="screen-fx__power screen-fx__power--bottom" />
              <span className="screen-fx__line" />
              {effect === null ? null : <span key={effect.n} className={`screen-fx__${effect.kind === "switch" ? "switch" : effect.kind === "alive" ? "flash" : "signal"}`} />}
            </div>
          </main>
        </div>
        <div className="cabinet__panel" aria-hidden="true">
          <span className="cabinet__grille" />
          <span className="cabinet__led" data-on="true" />
          <span className="cabinet__power">Power</span>
        </div>
      </div>
    </div>
  );
}

/** The RUN LOG button on a scene's rail. */
function RunLogButton({ onOpen }: { readonly onOpen: () => void }): ReactElement {
  return (
    <button type="button" className="arcade-button" data-testid="open-run-log" aria-haspopup="dialog" onClick={onOpen}>
      Run log
    </button>
  );
}

/**
 * The RUN LOG: the inputs' sources with their credits and raw errors, the
 * REVIVEs, the full filing outcome and a stopped creature's error, all as
 * text. Always in the document (the gate's reader reads the repairs here).
 */
function RunLog({ snapshot, publish }: { readonly snapshot: SessionSnapshot; readonly publish: string | null }): ReactElement {
  const state = snapshot.controller;
  const player = snapshot.player;
  return (
    <div className="run-log">
      <section className="run-log__section" aria-label="Inputs">
        <h3 className="run-log__title">Inputs</h3>
        {state.status === "idle" && snapshot.inputs.length === 0 ? <p className="run-log__empty">No Run yet. Pick two cards in the Morgue.</p> : <InputSources pair={state.status === "idle" ? null : state.pair} inputs={snapshot.inputs} />}
      </section>
      <section className="run-log__section" aria-label="Revives">
        <h3 className="run-log__title">Revives</h3>
        {snapshot.repairs.length > 0 ? <RepairList repairs={snapshot.repairs} /> : <p className="run-log__empty">No revive used.</p>}
      </section>
      {publish === null ? null : (
        <section className="run-log__section" aria-label="Filing">
          <h3 className="run-log__title">Filing</h3>
          <p className="run-log__text" data-testid="run-log-publish">
            {publish}
          </p>
        </section>
      )}
      {player?.status === "failed" ? (
        <section className="run-log__section" aria-label="Specimen stopped">
          <h3 className="run-log__title">Specimen stopped</h3>
          <pre className="run-log__error" data-testid="player-error">
            {player.errorText}
          </pre>
        </section>
      ) : null}
    </div>
  );
}

/** The current Run's two input credits, for the credits dialog. */
function RunCredits({ inputs }: { readonly inputs: readonly InputView[] }): ReactElement | null {
  if (inputs.length === 0) return null;
  return (
    <ul className="credits-extra__inputs" aria-label="This Run's inputs">
      {inputs.map((input) => (
        <li key={input.slot}>
          {`${input.slot}: ${getCatalogEntry(input.entryId)?.name ?? input.name} · `}
          <CreditText credit={input.creditLine} />
        </li>
      ))}
    </ul>
  );
}

/** How long CONTINUE USED · REVIVE n stays over the stitch meter after a repair is asked for. */
export const REVIVE_FLASH_MS = 700;

/** How long a Start press waits for the Locked_Frame's handshake before the cabinet fault shows. */
export const FRAME_CONNECT_WAIT_MS = 4_000;

/** The cabinet fault when the Locked_Frame never answered the Page. */
export const FRAME_NEVER_ANSWERED = "The lab's locked frame never answered, so the creature has nowhere to wake. Reload the cabinet to try again.";

/** The Attempt whose documents the session's panels hold: 0, or the repair whose label they carry. */
export function documentAttempt(snapshot: Pick<SessionSnapshot, "panels" | "repairs">): number {
  const { label } = snapshot.panels;
  if (label === null) return 0;
  return snapshot.repairs.find((repair) => repair.label === label)?.attempt ?? snapshot.repairs.length;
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
      className="arcade-button arcade-button--go arcade-button--small"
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
