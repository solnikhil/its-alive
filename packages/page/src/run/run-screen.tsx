// The minimal run screen (task 23.1; R31.7, R32.3). Phase 3 replaces the
// selects with the Deck (task 25) and the plain panels with the Panels
// (task 26); the Locked_Frame embed stays.
//
// Two Catalog selects and a Start button start a Run: the session
// (session.ts) posts the two ids to /api/run and drives the Run_Controller
// through generate, parse, run, check and repair. The three panels show the
// REQUIREMENTS, DESIGN and CODE sections as they stream; their text is
// written with textContent only (R32.3), never as markup. The final state,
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

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import { ALIVE_CHECK_NAMES, CATALOG, type CatalogEntryId, type Section } from "@its-alive/shared";
import type { ControllerState } from "./controller.ts";
import { INITIAL_STATE } from "./controller.ts";
import type { FrameHost } from "./frame-host.ts";
import { LockedFrame } from "./frame-host.ts";
import type { DecodedImage, MediaDependencies } from "./frame-host-media.ts";
import type { ServerFetch } from "./api.ts";
import type { PanelsView, RepairView, RunSession, SessionClock, SessionSnapshot } from "./session.ts";
import { createRunSession } from "./session.ts";

// ---------------------------------------------------------------------------
// Pure helpers

/** The Catalog entries the selects offer, in Catalog order. */
export const PICKABLE: readonly { readonly id: CatalogEntryId; readonly label: string }[] = CATALOG.map((entry) => ({
  id: entry.id,
  label: entry.alive ? entry.name : `${entry.name} (dead)`,
}));

/** The first two Live_Cards: the selects' starting picks. */
export function defaultPair(): { readonly a: CatalogEntryId; readonly b: CatalogEntryId } {
  const live = CATALOG.filter((entry) => entry.alive);
  const [a, b] = live;
  if (a === undefined || b === undefined) throw new Error("the Catalog needs two Live_Cards");
  return { a: a.id, b: b.id };
}

export const PANEL_TITLES: Readonly<Record<Section, string>> = { requirements: "REQUIREMENTS", design: "DESIGN", code: "CODE" };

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

/** Writes panel text the only way the Page may: textContent (R32.3). */
export function writePanelText(element: { textContent: string | null }, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

// ---------------------------------------------------------------------------
// The screen

export interface RunScreenEnvironment {
  /** The Page's frame host for the iframe the screen renders. */
  createHost(iframe: () => HTMLIFrameElement | null): FrameHost;
  readonly fetch: ServerFetch;
  readonly media: MediaDependencies<DecodedImage>;
  readonly clock: SessionClock;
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
  const [pair, setPair] = useState(defaultPair);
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
  const start = useCallback(() => {
    if (host === null || running || pair.a === pair.b) return;
    void host.connected.then(() => {
      const next = createRunSession({ fetch: environment.fetch, frame: host, media: environment.media, clock: environment.clock });
      setSession(next);
      next.start(pair);
    });
  }, [environment, host, pair, running]);

  const state = snapshot.controller;
  const publish = describePublish(state, snapshot.publishText);
  return (
    <main className="run-screen">
      <h1>IT&apos;S ALIVE!</h1>
      <section className="run-screen__picks" aria-label="Pick two cards">
        <PairSelect label="Card A" testId="pick-a" value={pair.a} disabled={running} onChange={(a) => {
            setPair((current) => ({ ...current, a }));
          }} />
        <PairSelect label="Card B" testId="pick-b" value={pair.b} disabled={running} onChange={(b) => {
            setPair((current) => ({ ...current, b }));
          }} />
        <button type="button" data-testid="start" disabled={host === null || running || pair.a === pair.b} onClick={start}>
          {state.status === "idle" ? "Start" : "Start another"}
        </button>
        {pair.a === pair.b ? <p role="alert">Pick two different cards.</p> : null}
      </section>

      <p data-testid="run-status" data-status={state.status} data-stage={"stage" in state ? state.stage : ""} data-attempt={"attempt" in state ? String(state.attempt) : ""} role="status">
        {describeStatus(state)}
      </p>

      {snapshot.inputs.length > 0 ? (
        <ul className="run-screen__inputs" data-testid="inputs">
          {snapshot.inputs.map((input) => (
            <li key={input.slot} data-source={input.source}>
              {`${input.slot}: ${input.name} — ${input.source} (${input.at})${input.errorText === null ? "" : `; ${input.errorText}`}`}
              <span className="run-screen__credit">{` ${input.creditLine.text}`}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <Panels panels={snapshot.panels} />

      {snapshot.repairs.length > 0 ? <RepairList repairs={snapshot.repairs} /> : null}

      {snapshot.frame.status === "unavailable" ? (
        <p role="alert" data-testid="frame-unavailable">
          {snapshot.frame.message}
        </p>
      ) : null}

      {state.status === "alive" ? (
        <section data-testid="alive" aria-label="ALIVE">
          <h2>ALIVE</h2>
          <ol>
            {Object.values(ALIVE_CHECK_NAMES).map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ol>
        </section>
      ) : null}

      {state.status === "buried" ? (
        <section data-testid="tombstone" data-error-type={state.errorType} data-check={state.check === null ? "" : String(state.check.number)} aria-label="Tombstone">
          <h2>Here lies {state.runId === null ? "a creature that never began" : "a creature"}</h2>
          <p data-testid="tombstone-stage">{`Stage: ${state.stage}`}</p>
          {state.check === null ? null : <p data-testid="tombstone-check">{`Failed check ${String(state.check.number)}: ${state.check.name}`}</p>}
          <pre data-testid="tombstone-error">{state.errorText}</pre>
        </section>
      ) : null}

      {publish === null ? null : (
        <p data-testid="publish-status" data-publish={"publish" in state ? state.publish : ""}>
          {publish}
        </p>
      )}

      {snapshot.player?.status === "failed" ? <p role="alert">{`The creature stopped: ${snapshot.player.errorText}`}</p> : null}

      <LockedFrame title="The lab's locked frame" frameRef={iframe} />
    </main>
  );
}

function PairSelect(props: { label: string; testId: string; value: CatalogEntryId; disabled: boolean; onChange: (id: CatalogEntryId) => void }): ReactElement {
  return (
    <label>
      {props.label}{" "}
      <select
        data-testid={props.testId}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      >
        {PICKABLE.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The repairs the Run asked for, one item per repair Attempt with its kind and failed check as data attributes. */
export function RepairList({ repairs }: { readonly repairs: readonly RepairView[] }): ReactElement {
  return (
    <ol className="run-screen__repairs" data-testid="repairs" aria-label="Repairs">
      {repairs.map((repair) => (
        <li key={repair.attempt} data-testid="repair" data-attempt={String(repair.attempt)} data-kind={repair.kind} data-check={repair.check === null ? "" : String(repair.check)}>
          {repair.label}
        </li>
      ))}
    </ol>
  );
}

function Panels({ panels }: { panels: PanelsView }): ReactElement {
  return (
    <section className="run-screen__panels" aria-label="Panels">
      {panels.label === null ? null : <p data-testid="panels-label">{panels.label}</p>}
      {(["requirements", "design", "code"] as const).map((section) => (
        <TextPanel key={section} section={section} text={panels[section]} active={panels.active === section} />
      ))}
    </section>
  );
}

function TextPanel({ section, text, active }: { section: Section; text: string; active: boolean }): ReactElement {
  const body = useRef<HTMLPreElement | null>(null);
  useLayoutEffect(() => {
    if (body.current !== null) writePanelText(body.current, text);
  }, [text]);
  return (
    <article className="run-screen__panel" data-testid={`panel-${section}`} data-active={active ? "true" : "false"}>
      <h2>{PANEL_TITLES[section]}</h2>
      <pre ref={body} data-testid={`panel-${section}-text`} />
    </article>
  );
}
