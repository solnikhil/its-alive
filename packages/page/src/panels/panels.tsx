// The Panels (task 26.1; R32): REQUIREMENTS, DESIGN and CODE filling with
// the model's text as it streams, and the two inputs' sources as they
// arrive. The run session (run/session.ts) owns what they show; this file
// draws it.
//
// - Side by side on screens at least 1,024 px wide, stacked below (R32.1):
//   panels.css, PANELS_SIDE_BY_SIDE_MIN_WIDTH_PX.
// - The panel receiving text is marked active (R32.2): data-active, a
//   "receiving" badge and aria-busy.
// - Panel text is written with textContent only (R32.3): writePanelText,
//   from a layout effect on an empty <pre>, so the model's text never
//   becomes markup.
// - A repair Attempt's panels carry its label, the repair number and the
//   failed check's name, and start empty (R32.4; the session clears them).
// - Each input's source, live or fossil (or the Dead_Card's failure), shows
//   as soon as /api/run answers; until then both slots say they are
//   fetching (R32.5).
//
// Test hooks: panels, panel-<section> (data-active), panel-<section>-text,
// panels-label, inputs (one li per slot, data-source).

import { useLayoutEffect, useRef, type ReactElement } from "react";
import { getCatalogEntry, type CatalogEntryId, type Section } from "@its-alive/shared";
import { CreditText } from "../credits/credit-line.tsx";
import type { InputView, PanelsView } from "../run/session.ts";
import "./panels.css";

/** The narrowest screen, in CSS pixels, that shows the three panels side by side (R32.1); panels.css uses the same number. */
export const PANELS_SIDE_BY_SIDE_MIN_WIDTH_PX = 1024;

export const PANEL_SECTIONS: readonly Section[] = ["requirements", "design", "code"];

export const PANEL_TITLES: Readonly<Record<Section, string>> = { requirements: "REQUIREMENTS", design: "DESIGN", code: "CODE" };

/** Writes panel text the only way the Page may: textContent (R32.3). */
export function writePanelText(element: { textContent: string | null }, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

export interface PanelsProps {
  readonly panels: PanelsView;
  /** Whether the Panels draw the repair label themselves; the run screen draws it on the operating table's Attempt row instead. Default true. */
  readonly showLabel?: boolean;
}

export function Panels({ panels, showLabel = true }: PanelsProps): ReactElement {
  return (
    <section className="panels" data-testid="panels" aria-label="Panels">
      {!showLabel || panels.label === null ? null : (
        <p className="panels__label" data-testid="panels-label">
          {panels.label}
        </p>
      )}
      <div className="panels__grid">
        {PANEL_SECTIONS.map((section) => (
          <TextPanel key={section} section={section} text={panels[section]} active={panels.active === section} />
        ))}
      </div>
    </section>
  );
}

function TextPanel({ section, text, active }: { section: Section; text: string; active: boolean }): ReactElement {
  const body = useRef<HTMLPreElement | null>(null);
  useLayoutEffect(() => {
    if (body.current !== null) writePanelText(body.current, text);
  }, [text]);
  const titleId = `panel-${section}-title`;
  return (
    <article className="panel" data-testid={`panel-${section}`} data-active={active ? "true" : "false"} aria-labelledby={titleId} aria-busy={active}>
      <header className="panel__header">
        <h2 className="panel__title" id={titleId}>
          {PANEL_TITLES[section]}
        </h2>
        {active ? <span className="panel__receiving">receiving</span> : null}
      </header>
      <pre ref={body} className="panel__text" data-testid={`panel-${section}-text`} tabIndex={0} />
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
