// Marker_Formatter and Stream_Splitter (R14).
//
// The model writes four Marker_Lines, in order, each alone on its own line
// (`.kiro/steering/creature-codegen.md`, "Output format"):
//
//   @@REQUIREMENTS@@ / requirements / @@DESIGN@@ / design / @@CODE@@ / code / @@END@@
//
// The Stream_Splitter turns that text into three panel sections as it streams
// in. The Marker_Formatter is its exact inverse for every representable
// section (see `isRepresentableSection`). Both run in the Page, the Phase 0
// harness and, for read-time extraction, the Gallery viewer. Pure, no
// platform APIs.
//
// Line rules, decided here and recorded in docs/kiro-log.md:
//
// - Line terminators. "\n" ends a line. A "\r" immediately before "\n" is part
//   of the terminator (CRLF), so CRLF text splits exactly like LF text and the
//   panel text uses "\n" only. A "\r" anywhere else is ordinary text. A single
//   "\r" at the very end of the stream is treated as a cut-off CRLF and dropped.
// - Marker recognition (R14.2). A line is a Marker_Line when, after removing
//   leading and trailing spaces and tabs, it equals one of the four markers.
//   Any other character on the line (including a lone "\r" or a non-breaking
//   space) makes it ordinary text. A marker is never recognised inside a line.
// - Section text (R14.1, R14.3). A section is the text between the line
//   terminator that ends one Marker_Line and the line terminator that begins
//   the next. Marker_Lines and those two terminators never reach a panel.
// - Text before @@REQUIREMENTS@@ and after @@END@@ is ignored, not a failure.
//   R14.4 makes only missing or out-of-order markers a "format" failure, and a
//   repair costs a model call from the 150/day quota; a stray "Here you go:" or
//   a closing fence outside the markers cannot reach a panel or the
//   Parse_Check. The amount of non-whitespace text ignored is reported so the
//   Page and the Phase 0 harness can log it. Everything after @@END@@,
//   including further Marker_Lines, is ignored.
// - Failures (R14.4, OD-12). The splitter expects the markers in order. On a
//   Marker_Line that is not the expected one it fails at once:
//     * a later marker (one was skipped) names the expected marker as missing;
//     * an earlier marker or a repeat names that marker as out of order.
//   If the stream ends before @@END@@, the next expected marker is missing.
//   The first failure is final: later text is not shown or counted.
// - A stream ending mid-line. The partial last line is judged as a complete
//   line, so a final "@@END@@" with no newline still ends the output.
//
// Streaming cost. Text that cannot be a Marker_Line goes to its panel at once,
// so panels fill token by token. The splitter holds back only (a) the start of
// a line while it could still become a Marker_Line (at most the leading
// whitespace plus 16 characters) and (b) the last line terminator, until the
// next line shows it is not a Marker_Line. Consecutive appends to one panel
// within a single `push` are merged into one event.

import { MARKER_LINES, SECTIONS, isMarkerLine, type MarkerLine, type Section } from "./creature-contract.ts";

/** The three panel sections of one Generation_Text. */
export type GenerationSections = Readonly<Record<Section, string>>;

/** Why a Generation_Text has the wrong shape (R14.4). */
export interface FormatFailure {
  readonly kind: "format";
  /** The first missing or out-of-order Marker_Line. */
  readonly marker: MarkerLine;
  readonly problem: "missing" | "out-of-order";
  /** For a missing marker that was skipped: the later marker found in its place. */
  readonly found?: MarkerLine;
  /** 1-based line of the Generation_Text where the failure was detected. */
  readonly line: number;
  /** One sentence for the visitor, the Tombstone and the repair prompt. */
  readonly message: string;
}

/** Counts of non-whitespace characters ignored outside the markers. */
export interface IgnoredText {
  readonly beforeRequirements: number;
  readonly afterEnd: number;
}

export type SplitResult =
  | { readonly ok: true; readonly sections: GenerationSections; readonly ignored: IgnoredText }
  | {
      readonly ok: false;
      readonly failure: FormatFailure;
      /** The text each panel received before the failure. */
      readonly sections: GenerationSections;
      readonly ignored: IgnoredText;
    };

/** One change the Page applies to the Panels. */
export type SplitEvent =
  /** A section's Marker_Line arrived; its panel is now the active one (R32.2). */
  | { readonly type: "section"; readonly section: Section }
  /** Text to append to a panel with textContent (R14.1, R32.3). */
  | { readonly type: "append"; readonly section: Section; readonly text: string }
  /** @@END@@ arrived; the output is complete. */
  | { readonly type: "end" }
  /** The output has the wrong shape; nothing more is shown. */
  | { readonly type: "failure"; readonly failure: FormatFailure };

export interface SplitFinish {
  /** Events produced by flushing the held text and closing the stream. */
  readonly events: readonly SplitEvent[];
  readonly result: SplitResult;
}

const MARKER_END = MARKER_LINES[3];

/** Splitter phases: before the first marker, inside one of the three sections, done, failed. */
const BEFORE = 0;
const DONE = 4;
const FAILED = 5;
type InSection = 1 | 2 | 3;
type Phase = typeof BEFORE | InSection | typeof DONE | typeof FAILED;
/** A phase in which the splitter still expects a marker: MARKER_LINES[phase] is next. */
type Expecting = typeof BEFORE | InSection;

/** The panel that receives text in each section phase. */
const PANEL_OF_PHASE = { 1: "requirements", 2: "design", 3: "code" } as const satisfies Record<InSection, Section>;
/** The phase entered when the expected marker of a phase arrives. */
const NEXT_PHASE = { 0: 1, 1: 2, 2: 3, 3: DONE } as const satisfies Record<Expecting, Phase>;

const LEADING_BLANKS = /^[ \t]+/;
const ONLY_BLANKS = /^[ \t]*$/;
const WHITESPACE = /\s/g;

/**
 * Returns the Marker_Line a complete line (without its terminator) represents,
 * or undefined when the line is ordinary text. Surrounding spaces and tabs are
 * allowed; nothing else is.
 */
export function markerOfLine(line: string): MarkerLine | undefined {
  const t = trimBlanks(line);
  return isMarkerLine(t) ? t : undefined;
}

function trimBlanks(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && (s[start] === " " || s[start] === "\t")) start++;
  while (end > start && (s[end - 1] === " " || s[end - 1] === "\t")) end--;
  return s.slice(start, end);
}

/**
 * True while the start of a line could still turn out to be a Marker_Line.
 * `held` is the line so far; a final "\r" may be the start of a CRLF.
 */
function couldBeMarker(held: string): boolean {
  const s = held.endsWith("\r") ? held.slice(0, -1) : held;
  const t = s.replace(LEADING_BLANKS, "");
  if (t === "") return true;
  for (const marker of MARKER_LINES) {
    if (marker.startsWith(t)) return true;
    if (t.startsWith(marker) && ONLY_BLANKS.test(t.slice(marker.length))) return true;
  }
  return false;
}

/**
 * True when `text` survives formatting then splitting unchanged: no line of
 * it is a Marker_Line, it contains no CRLF (the splitter reads CRLF as a line
 * break and shows "\n"), and it does not end with "\r" (that "\r" would join
 * the formatter's "\n" into a CRLF). Every other string is representable,
 * including the empty string and text with leading or trailing newlines.
 */
export function isRepresentableSection(text: string): boolean {
  if (text.includes("\r\n") || text.endsWith("\r")) return false;
  for (const line of text.split("\n")) {
    if (markerOfLine(line) !== undefined) return false;
  }
  return true;
}

/** True when all three sections are representable (the round-trip domain of R14.6). */
export function areRepresentableSections(sections: GenerationSections): boolean {
  return SECTIONS.every((section) => isRepresentableSection(sections[section]));
}

/**
 * Marker_Formatter (R14.5): joins the three sections into Generation_Text with
 * each Marker_Line alone on its own line, LF line endings, nothing before the
 * first marker and nothing after the final "@@END@@\n". For representable
 * sections, `splitGenerationText(formatGenerationText(s))` returns `s` (R14.6).
 */
export function formatGenerationText(sections: GenerationSections): string {
  return (
    `${MARKER_LINES[0]}\n${sections.requirements}\n` +
    `${MARKER_LINES[1]}\n${sections.design}\n` +
    `${MARKER_LINES[2]}\n${sections.code}\n` +
    `${MARKER_END}\n`
  );
}

/**
 * Stream_Splitter (R14.1–R14.4): an incremental splitter fed arbitrary chunks
 * of one Generation_Text. Call `push` for each chunk and `finish` once at the
 * end. The concatenated append text per panel, the order of section, end and
 * failure events, and the final result do not depend on how the text was cut
 * into chunks (R14.7).
 */
export class StreamSplitter {
  #phase: Phase = BEFORE;
  #sections: Record<Section, string> = { requirements: "", design: "", code: "" };
  #ignoredBefore = 0;
  #ignoredAfter = 0;
  #failure: FormatFailure | undefined;
  #finished = false;

  /** 1-based number of the line being read. */
  #line = 1;
  /** Start of the current line, held while it could still be a Marker_Line. */
  #held = "";
  /** The current line is known to be ordinary text and streams straight through. */
  #decided = false;
  /** A "\r" ending the last chunk of a decided line; dropped if "\n" follows. */
  #pendingCR = false;
  /** The previous line's terminator, shown only if the current line is not a Marker_Line. */
  #pendingNewline = false;

  #events: SplitEvent[] = [];

  /** Feeds one chunk and returns the events it produced, in order. */
  push(chunk: string): readonly SplitEvent[] {
    if (this.#finished) throw new Error("StreamSplitter.push called after finish");
    this.#events = [];
    let i = 0;
    while (i < chunk.length && this.#phase !== FAILED) {
      const nl = chunk.indexOf("\n", i);
      this.#feedLinePart(nl === -1 ? chunk.slice(i) : chunk.slice(i, nl));
      if (nl === -1) break;
      this.#endLine();
      i = nl + 1;
    }
    return this.#events;
  }

  /** Ends the stream: judges the partial last line and reports any missing marker. */
  finish(): SplitFinish {
    if (this.#finished) throw new Error("StreamSplitter.finish called twice");
    this.#finished = true;
    this.#events = [];
    if (this.#phase !== FAILED) {
      // A "\r" at the very end is a cut-off CRLF terminator, never panel text.
      this.#pendingCR = false;
      if (!this.#decided && this.#held !== "") {
        const content = this.#held.endsWith("\r") ? this.#held.slice(0, -1) : this.#held;
        this.#held = "";
        this.#judgeLine(content);
      }
      this.#pendingNewline = false;
      // Re-read the phase: judging the last line may have ended or failed the output.
      const phase = this.#currentPhase();
      if (phase !== DONE && phase !== FAILED) {
        const expected = MARKER_LINES[phase];
        this.#fail({
          kind: "format",
          marker: expected,
          problem: "missing",
          line: this.#line,
          message: `The output ended on line ${this.#line} before the ${expected} marker line.`,
        });
      }
    }
    return { events: this.#events, result: this.result() };
  }

  /** The result so far; final once `finish` has been called. */
  result(): SplitResult {
    const sections: GenerationSections = { ...this.#sections };
    const ignored: IgnoredText = { beforeRequirements: this.#ignoredBefore, afterEnd: this.#ignoredAfter };
    return this.#failure === undefined
      ? { ok: true, sections, ignored }
      : { ok: false, failure: this.#failure, sections, ignored };
  }

  #currentPhase(): Phase {
    return this.#phase;
  }

  /** Text of the current line with no "\n" in it. */
  #feedLinePart(part: string): void {
    if (part === "") return;
    if (this.#decided) {
      this.#emitLineText(part);
      return;
    }
    this.#held += part;
    if (couldBeMarker(this.#held)) return;
    const text = this.#held;
    this.#held = "";
    this.#decided = true;
    this.#emitLineText(text);
  }

  /** Emits text of a line known not to be a Marker_Line, holding a final "\r". */
  #emitLineText(part: string): void {
    let text = this.#pendingCR ? `\r${part}` : part;
    this.#pendingCR = text.endsWith("\r");
    if (this.#pendingCR) text = text.slice(0, -1);
    this.#emitContent(text);
  }

  /** A "\n" arrived: the current line is complete. */
  #endLine(): void {
    if (this.#decided) {
      // A held "\r" was the first half of a CRLF terminator.
      this.#pendingCR = false;
      this.#pendingNewline = true;
    } else {
      const content = this.#held.endsWith("\r") ? this.#held.slice(0, -1) : this.#held;
      this.#held = "";
      this.#judgeLine(content);
    }
    this.#decided = false;
    this.#line++;
  }

  /** Judges a complete line that was held back because it could be a Marker_Line. */
  #judgeLine(content: string): void {
    const marker = markerOfLine(content);
    if (marker === undefined) {
      this.#emitContent(content);
      this.#pendingNewline = true;
      return;
    }
    this.#pendingNewline = false;
    this.#onMarker(marker);
  }

  #onMarker(marker: MarkerLine): void {
    const phase = this.#phase;
    if (phase === FAILED) return;
    if (phase === DONE) {
      this.#ignoredAfter += marker.length;
      return;
    }
    const expected = MARKER_LINES[phase];
    if (marker === expected) {
      const next = NEXT_PHASE[phase];
      this.#phase = next;
      this.#events.push(next === DONE ? { type: "end" } : { type: "section", section: PANEL_OF_PHASE[next] });
      return;
    }
    const line = this.#line;
    if (MARKER_LINES.indexOf(marker) > phase) {
      this.#fail({
        kind: "format",
        marker: expected,
        problem: "missing",
        found: marker,
        line,
        message: `The ${expected} marker line is missing: ${marker} came first, on line ${line}.`,
      });
    } else {
      this.#fail({
        kind: "format",
        marker,
        problem: "out-of-order",
        line,
        message: `The ${marker} marker line on line ${line} is out of order: ${expected} was expected next.`,
      });
    }
  }

  #fail(failure: FormatFailure): void {
    this.#phase = FAILED;
    this.#failure = failure;
    this.#held = "";
    this.#pendingCR = false;
    this.#pendingNewline = false;
    this.#events.push({ type: "failure", failure });
  }

  /** Sends text of a non-marker line to the current panel, or counts it as ignored. */
  #emitContent(text: string): void {
    const phase = this.#phase;
    const newline = this.#pendingNewline;
    this.#pendingNewline = false;
    if (phase === BEFORE || phase === DONE) {
      const count = text.replace(WHITESPACE, "").length;
      if (phase === BEFORE) this.#ignoredBefore += count;
      else this.#ignoredAfter += count;
      return;
    }
    if (phase === FAILED) return;
    const out = newline ? `\n${text}` : text;
    if (out === "") return;
    const section = PANEL_OF_PHASE[phase];
    this.#sections[section] += out;
    const last = this.#events.at(-1);
    if (last?.type === "append" && last.section === section) {
      this.#events[this.#events.length - 1] = { type: "append", section, text: last.text + out };
    } else {
      this.#events.push({ type: "append", section, text: out });
    }
  }
}

/** Splits a complete Generation_Text in one go. */
export function splitGenerationText(text: string): SplitResult {
  const splitter = new StreamSplitter();
  splitter.push(text);
  return splitter.finish().result;
}
