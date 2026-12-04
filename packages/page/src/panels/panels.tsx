// The Panels (task 26.1; R32), since 5 Dec 2026 one CRT on LEVEL 2:
// REQUIREMENTS, DESIGN and CODE as three tabs over one scrollable
// plain-text viewport, filling with the model's text as it streams. The run
// session (run/session.ts) owns what they show; this file draws it.
//
// - The tab receiving text is marked active (R32.2): data-active, a
//   "receiving" badge and aria-busy on its panel.
// - Panel text is written with textContent only (R32.3): writePanelText,
//   from a layout effect on an empty <pre>, so the model's text never
//   becomes markup. All three panels stay in the document; the ones not
//   selected carry the hidden attribute.
// - Following: by default the CRT shows the tab receiving text and keeps
//   its viewport on the text's tail. Choosing a tab or scrolling up pauses
//   that; FOLLOW LIVE resumes it. Under reduced motion the viewport never
//   scrolls by itself.
// - The Left and Right arrows move between focused tabs.
// - A repair Attempt's panels carry its label (R32.4; the session clears
//   them). The run screen keeps the earlier Attempts' documents (history);
//   an attempt selector shows them, the live one by default.
// - Each input's source, live or fossil (or the Dead_Card's failure), is
//   InputSources (R32.5), drawn in the run log.
//
// Test hooks: panels, panel-tab (data-section, aria-selected),
// panel-<section> (data-active), panel-<section>-text, panels-label,
// panels-follow (aria-pressed), panels-attempt (data-attempt), inputs (one
// li per slot, data-source).

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { getCatalogEntry, type CatalogEntryId, type Section } from "@its-alive/shared";
import { CreditText } from "../credits/credit-line.tsx";
import { useReducedMotion } from "../reduced-motion.ts";
import type { InputView, PanelsView } from "../run/session.ts";
import "./panels.css";

export const PANEL_SECTIONS: readonly Section[] = ["requirements", "design", "code"];

export const PANEL_TITLES: Readonly<Record<Section, string>> = { requirements: "REQUIREMENTS", design: "DESIGN", code: "CODE" };

/** What an empty tab says. */
export const WAITING_FOR_SIGNAL = "Waiting for signal";

/** Writes panel text the only way the Page may: textContent (R32.3). */
export function writePanelText(element: { textContent: string | null }, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

/** One Attempt's three documents, kept by the run screen when the session clears its panels for a repair. */
export interface DocumentSet {
  /** 0, 1 or 2. */
  readonly attempt: number;
  readonly panels: PanelsView;
}

export interface PanelsProps {
  readonly panels: PanelsView;
  /** Whether the Panels draw the repair label themselves; the run screen draws it on the stitch meter instead. Default true. */
  readonly showLabel?: boolean;
  /** The earlier Attempts' documents, oldest first; empty for a first Attempt. */
  readonly history?: readonly DocumentSet[];
  /** The live Attempt's number. Default: one after the history. */
  readonly liveAttempt?: number;
}

const NO_HISTORY: readonly DocumentSet[] = [];

export function Panels({ panels, showLabel = true, history = NO_HISTORY, liveAttempt = history.length }: PanelsProps): ReactElement {
  const reduced = useReducedMotion();
  const [selected, setSelected] = useState<Section>(panels.active ?? "requirements");
  const [follow, setFollow] = useState(true);
  /** The Attempt on the CRT: null for the live one. */
  const [viewing, setViewing] = useState<number | null>(null);
  const tabs = useRef<Partial<Record<Section, HTMLButtonElement | null>>>({});

  // Following the stream: the tab receiving text is the tab on screen (state adjusted during render, so no frame shows the old tab).
  if (follow && viewing === null && panels.active !== null && panels.active !== selected) setSelected(panels.active);
  // A new Run or repair that removes the Attempt being viewed goes back to the live one.
  if (viewing !== null && !history.some((set) => set.attempt === viewing)) setViewing(null);

  const shown: PanelsView = viewing === null ? panels : (history.find((set) => set.attempt === viewing)?.panels ?? panels);
  const live = viewing === null;

  const choose = (section: Section): void => {
    setSelected(section);
    setFollow(false);
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, section: Section): void => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const index = PANEL_SECTIONS.indexOf(section);
    const next = PANEL_SECTIONS[(index + step + PANEL_SECTIONS.length) % PANEL_SECTIONS.length] ?? section;
    choose(next);
    tabs.current[next]?.focus();
  };

  const attempts = [...history.map((set) => set.attempt), liveAttempt];

  return (
    <section className="panels crt" data-testid="panels" aria-label="Panels" data-follow={follow && live ? "true" : "false"}>
      {!showLabel || panels.label === null ? null : (
        <p className="panels__label" data-testid="panels-label">
          {panels.label}
        </p>
      )}
      <div className="crt__tabs" role="tablist" aria-label="The model's documents">
        {PANEL_SECTIONS.map((section) => (
          <button
            key={section}
            ref={(element) => {
              tabs.current[section] = element;
            }}
            type="button"
            role="tab"
            className="crt__tab"
            id={`panel-${section}-tab`}
            data-testid="panel-tab"
            data-section={section}
            data-active={live && panels.active === section ? "true" : "false"}
            aria-selected={selected === section}
            aria-controls={`panel-${section}-body`}
            tabIndex={selected === section ? 0 : -1}
            onClick={() => {
              choose(section);
            }}
            onKeyDown={(event) => {
              onTabKeyDown(event, section);
            }}
          >
            {PANEL_TITLES[section]}
          </button>
        ))}
      </div>
      <div className="crt__screen">
        {PANEL_SECTIONS.map((section) => (
          <TextPanel
            key={section}
            section={section}
            text={shown[section]}
            active={live && panels.active === section}
            selected={selected === section}
            tail={follow && live && !reduced}
            onUserScroll={() => {
              setFollow(false);
            }}
          />
        ))}
      </div>
      <div className="crt__bar">
        {attempts.length > 1 ? (
          <div className="crt__attempts" role="group" aria-label="Attempt">
            <span className="crt__attempts-label" aria-hidden="true">
              Attempt
            </span>
            {attempts.map((attempt) => {
              const isLive = attempt === liveAttempt;
              const pressed = isLive ? viewing === null : viewing === attempt;
              return (
                <button
                  key={attempt}
                  type="button"
                  className="crt__attempt"
                  data-testid="panels-attempt"
                  data-attempt={String(attempt)}
                  aria-pressed={pressed}
                  aria-label={`Attempt ${String(attempt + 1)}${isLive ? ", the latest" : ""}`}
                  onClick={() => {
                    setViewing(isLive ? null : attempt);
                    if (!isLive) setFollow(false);
                  }}
                >
                  {String(attempt + 1)}
                </button>
              );
            })}
          </div>
        ) : null}
        <button
          type="button"
          className="crt__follow"
          data-testid="panels-follow"
          aria-pressed={follow && live}
          onClick={() => {
            setViewing(null);
            setFollow(true);
            if (panels.active !== null) setSelected(panels.active);
          }}
        >
          Follow live
        </button>
      </div>
    </section>
  );
}

interface TextPanelProps {
  readonly section: Section;
  readonly text: string;
  readonly active: boolean;
  readonly selected: boolean;
  /** Keep the viewport on the text's tail. */
  readonly tail: boolean;
  readonly onUserScroll: () => void;
}

function TextPanel({ section, text, active, selected, tail, onUserScroll }: TextPanelProps): ReactElement {
  const body = useRef<HTMLPreElement | null>(null);
  useLayoutEffect(() => {
    const element = body.current;
    if (element === null) return;
    writePanelText(element, text);
    if (tail && selected) element.scrollTop = element.scrollHeight;
  }, [text, tail, selected]);
  const titleId = `panel-${section}-title`;
  return (
    <article className="panel" id={`panel-${section}-body`} role="tabpanel" data-testid={`panel-${section}`} data-active={active ? "true" : "false"} aria-labelledby={titleId} aria-busy={active} hidden={!selected}>
      <header className="panel__header">
        <h2 className="panel__title" id={titleId}>
          {PANEL_TITLES[section]}
        </h2>
        {active ? <span className="panel__receiving">receiving</span> : null}
      </header>
      {text === "" ? (
        <p className="panel__waiting" aria-hidden="true">
          {WAITING_FOR_SIGNAL}
        </p>
      ) : null}
      <pre
        ref={body}
        className="panel__text"
        data-testid={`panel-${section}-text`}
        tabIndex={0}
        onScroll={(event) => {
          const element = event.currentTarget;
          // Scrolling up from the tail is the visitor's: it pauses following. The tail-follow itself always lands at the bottom.
          if (element.scrollTop + element.clientHeight < element.scrollHeight - 8) onUserScroll();
        }}
      />
    </article>
  );
}

// ---------------------------------------------------------------------------
// Input sources (R32.5)

export interface InputSourcesProps {
  /** The two cards of the Run, while it has them; null before a Run. */
  readonly pair: { readonly a: CatalogEntryId; readonly b: CatalogEntryId } | null;
  /** The Input_Records the Server answered with; empty while it is fetching. */
  readonly inputs: readonly InputView[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/**
 * A fetch time for people: "09:30 UTC" for a live fetch (it happened just
 * now), "1 Dec 2026, 09:30 UTC" for a Fossil, whose date matters. A value
 * that is not a timestamp is shown as it came. The full timestamp stays on
 * the <time> element's dateTime and title.
 */
export function formatFetchTime(iso: string, withDate: boolean): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return iso;
  const pad = (n: number): string => String(n).padStart(2, "0");
  const clock = `${pad(time.getUTCHours())}:${pad(time.getUTCMinutes())} UTC`;
  if (!withDate) return clock;
  return `${String(time.getUTCDate())} ${MONTHS[time.getUTCMonth()] ?? ""} ${String(time.getUTCFullYear())}, ${clock}`;
}

interface SourceWords {
  readonly before: string;
  /** The fetch time, drawn as a <time> element. */
  readonly time: { readonly iso: string; readonly text: string } | null;
  readonly after: string;
}

function sourceWords(input: InputView): SourceWords {
  switch (input.source) {
    case "live":
      return { before: "live, fetched ", time: { iso: input.at, text: formatFetchTime(input.at, false) }, after: "" };
    case "fossil":
      return { before: "fossil, saved ", time: { iso: input.at, text: formatFetchTime(input.at, true) }, after: input.errorText === null ? "" : ` (the live API failed: ${input.errorText})` };
    case "failed":
      return { before: `dead: ${input.errorText ?? "no answer"}`, time: null, after: "" };
  }
}

/** The words for one input's source. */
export function describeSource(input: InputView): string {
  const words = sourceWords(input);
  return `${words.before}${words.time?.text ?? ""}${words.after}`;
}

function SourceText({ input }: { readonly input: InputView }): ReactElement {
  const words = sourceWords(input);
  return (
    <span className="inputs__source">
      {words.before}
      {words.time === null ? null : (
        <time dateTime={words.time.iso} title={words.time.iso}>
          {words.time.text}
        </time>
      )}
      {words.after}
    </span>
  );
}

export function InputSources({ pair, inputs }: InputSourcesProps): ReactElement | null {
  if (pair === null && inputs.length === 0) return null;
  const slots = (["A", "B"] as const).map((slot) => ({ slot, input: inputs.find((candidate) => candidate.slot === slot) ?? null }));
  return (
    <ul className="inputs" data-testid="inputs" aria-label="Inputs">
      {slots.map(({ slot, input }) => {
        if (input === null) {
          const id = pair === null ? null : slot === "A" ? pair.a : pair.b;
          const name = id === null ? slot : (getCatalogEntry(id)?.name ?? id);
          return (
            <li key={slot} className="inputs__item" data-slot={slot} data-source="pending">
              <span className="inputs__name">{`${slot}: ${name}`}</span> <span className="inputs__source">fetching…</span>
            </li>
          );
        }
        return (
          <li key={slot} className="inputs__item" data-slot={slot} data-source={input.source}>
            <span className="inputs__name">{`${slot}: ${input.name}`}</span> <SourceText input={input} />
            <CreditText credit={input.creditLine} />
          </li>
        );
      })}
    </ul>
  );
}
