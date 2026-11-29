// Feature: its-alive, Property 7: Stream splitting is invariant to chunk boundaries
// **Validates: Requirements 14.7**
//
// For all Generation_Texts and for all ways of cutting that text into stream
// chunks, the Stream_Splitter produces the same three sections (and the same
// format-failure outcome) as when the text arrives in a single chunk.
//
// What "the same" means here. For every chunking of one stream the test
// compares four observations against the whole string fed in one chunk, and
// the final result also against `splitGenerationText` on the whole string:
//   1. the append text joined per panel (and that join equals the result's
//      sections, so the Panels show exactly what the result reports);
//   2. the ordered list of non-append events (section, end, failure), compared
//      strictly, so a failure object must match field for field;
//   3. the `ignored` counts, before @@REQUIREMENTS@@ and after @@END@@;
//   4. the final result: success with its sections, or the exact failure.
// Append events themselves may be cut differently by different chunkings
// (that is the point of streaming), so only their per-panel join is compared.
//
// Streams. Every stream starts from a valid Marker_Formatter output over
// random sections, then may be damaged: a marker dropped, repeated, moved or
// swapped; text added before or after the markers; LF turned into CRLF; blanks
// put around a marker; a final "\r"; the stream cut off mid-line. Section text
// is drawn from an alphabet chosen to sit near the splitter's decision points:
// "@", marker prefixes and whole markers inside a line, spaces, tabs, a
// non-breaking space, lone "\r", "\r\n", and astral characters (two UTF-16
// code units each). Damaged streams are not filtered: success and every kind
// of failure are all in the input space.
//
// Chunkings. Random cut points (repeats allowed, so empty chunks appear) with
// extra empty chunks, one code unit per chunk, a cut inside every surrogate
// pair, and a cut on both sides of every "\r". A separate check cuts the
// stream at every position inside every marker occurrence, plus at the "\r" /
// "\n" boundary of each line terminator. Chunks are JS string slices, so an
// astral character can be split between its two code units.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { MARKER_LINES, SECTIONS, type Section } from "./creature-contract.ts";
import {
  StreamSplitter,
  formatGenerationText,
  splitGenerationText,
  type SplitEvent,
  type SplitResult,
} from "./markers.ts";

const NUM_RUNS = 300;

// ---------------------------------------------------------------------------
// Observing one streamed split

interface Observation {
  readonly panels: Record<Section, string>;
  readonly nonAppend: readonly SplitEvent[];
  readonly result: SplitResult;
}

function observe(chunks: readonly string[]): Observation {
  const splitter = new StreamSplitter();
  const events: SplitEvent[] = [];
  for (const chunk of chunks) events.push(...splitter.push(chunk));
  const end = splitter.finish();
  events.push(...end.events);
  const panels: Record<Section, string> = { requirements: "", design: "", code: "" };
  for (const e of events) if (e.type === "append") panels[e.section] += e.text;
  return { panels, nonAppend: events.filter((e) => e.type !== "append"), result: end.result };
}

function expectSameAsWhole(text: string, chunks: readonly string[]): void {
  expect(chunks.join("")).toBe(text);
  const whole = observe([text]);
  const cut = observe(chunks);
  expect(cut.panels).toStrictEqual(whole.panels);
  expect(cut.nonAppend).toStrictEqual(whole.nonAppend);
  expect(cut.result.ignored).toStrictEqual(whole.result.ignored);
  expect(cut.result).toStrictEqual(whole.result);
  expect(cut.result).toStrictEqual(splitGenerationText(text));
  // The Panels show exactly the sections the result reports.
  expect(cut.panels).toStrictEqual({ ...cut.result.sections });
}

// ---------------------------------------------------------------------------
// Streams

const ASTRAL = ["🌋", "𝄞", "😀", "𐍈"] as const;

/** Characters and fragments near the splitter's decision points. */
const piece = fc.oneof(
  { weight: 6, arbitrary: fc.string({ unit: fc.constantFrom("a", "b", "x", "1", "{", "}", ";"), maxLength: 6 }) },
  { weight: 2, arbitrary: fc.constantFrom(" ", "\t", "\u00a0", "@", "@@", "\r", "\n", "\r\n") },
  { weight: 2, arbitrary: fc.constantFrom(...ASTRAL) },
  {
    weight: 2,
    arbitrary: fc
      .tuple(fc.constantFrom(...MARKER_LINES), fc.nat())
      .map(([m, n]) => m.slice(0, 1 + (n % m.length))),
  },
);

const sectionText = fc.array(piece, { maxLength: 12 }).map((parts) => parts.join(""));

/** A marker alone on its line, sometimes padded with spaces and tabs. */
const blanks = fc.string({ unit: fc.constantFrom(" ", "\t"), maxLength: 2 });

type Damage =
  | { readonly kind: "drop"; readonly at: number }
  | { readonly kind: "repeat"; readonly at: number }
  | { readonly kind: "move"; readonly from: number; readonly to: number }
  | { readonly kind: "pad"; readonly at: number; readonly before: string; readonly after: string }
  | { readonly kind: "inline"; readonly at: number; readonly text: string };

const damage: fc.Arbitrary<Damage> = fc.oneof(
  fc.record({ kind: fc.constant("drop" as const), at: fc.nat(3) }),
  fc.record({ kind: fc.constant("repeat" as const), at: fc.nat(3) }),
  fc.record({ kind: fc.constant("move" as const), from: fc.nat(3), to: fc.nat(3) }),
  fc.record({ kind: fc.constant("pad" as const), at: fc.nat(3), before: blanks, after: blanks }),
  fc.record({ kind: fc.constant("inline" as const), at: fc.nat(3), text: sectionText }),
);

/** The formatter's line structure, so markers can be damaged line by line. */
function formattedLines(sections: Record<Section, string>): string[] {
  const text = formatGenerationText(sections);
  return text.slice(0, -1).split("\n");
}

function applyDamage(lines: string[], d: Damage): string[] {
  const markerIdx = (n: number): number => lines.indexOf(MARKER_LINES[n] ?? "");
  const out = [...lines];
  switch (d.kind) {
    case "drop": {
      const i = markerIdx(d.at);
      if (i >= 0) out.splice(i, 1);
      return out;
    }
    case "repeat": {
      const i = markerIdx(d.at);
      if (i >= 0) out.splice(i, 0, MARKER_LINES[d.at] ?? "");
      return out;
    }
    case "move": {
      const i = markerIdx(d.from);
      if (i < 0) return out;
      const [m] = out.splice(i, 1);
      const j = markerIdx(d.to);
      out.splice(j < 0 ? out.length : j, 0, m ?? "");
      return out;
    }
    case "pad": {
      const i = markerIdx(d.at);
      if (i >= 0) out[i] = `${d.before}${out[i] ?? ""}${d.after}`;
      return out;
    }
    case "inline": {
      // A marker that shares its line with text is not a Marker_Line.
      const i = markerIdx(d.at);
      if (i >= 0) out[i] = `${d.text}${out[i] ?? ""}`;
      return out;
    }
  }
}

const generationText: fc.Arbitrary<string> = fc
  .record({
    requirements: sectionText,
    design: sectionText,
    code: sectionText,
    damages: fc.array(damage, { maxLength: 3 }),
    before: fc.option(sectionText, { nil: undefined }),
    after: fc.option(sectionText, { nil: undefined }),
    crlf: fc.boolean(),
    finalNewline: fc.boolean(),
    trailingCR: fc.boolean(),
    cutAt: fc.option(fc.nat(), { nil: undefined }),
  })
  .map((g) => {
    let lines = formattedLines({ requirements: g.requirements, design: g.design, code: g.code });
    for (const d of g.damages) lines = applyDamage(lines, d);
    if (g.before !== undefined) lines.unshift(g.before);
    if (g.after !== undefined) lines.push(g.after);
    let text = lines.join(g.crlf ? "\r\n" : "\n");
    if (g.finalNewline) text += g.crlf ? "\r\n" : "\n";
    if (g.trailingCR) text += "\r";
    // Ending the stream mid-line (or mid-marker, or between "\r" and "\n").
    if (g.cutAt !== undefined && text.length > 0) text = text.slice(0, g.cutAt % (text.length + 1));
    return text;
  });

// ---------------------------------------------------------------------------
// Chunkings

function cutAt(text: string, points: readonly number[]): string[] {
  const sorted = [...points].sort((a, b) => a - b);
  const chunks: string[] = [];
  let prev = 0;
  for (const p of sorted) {
    chunks.push(text.slice(prev, p));
    prev = p;
  }
  chunks.push(text.slice(prev));
  return chunks;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function surrogateCuts(text: string): number[] {
  const cuts: number[] = [];
  for (let i = 0; i < text.length; i++) if (isHighSurrogate(text.charCodeAt(i))) cuts.push(i + 1);
  return cuts;
}

function carriageReturnCuts(text: string): number[] {
  const cuts: number[] = [];
  for (let i = 0; i < text.length; i++) if (text[i] === "\r") cuts.push(i, i + 1);
  return cuts;
}

type Chunking =
  | { readonly kind: "random"; readonly points: readonly number[]; readonly empties: readonly number[] }
  | { readonly kind: "single" }
  | { readonly kind: "surrogates" }
  | { readonly kind: "carriage-returns" };

const chunking: fc.Arbitrary<Chunking> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant("random" as const),
      points: fc.array(fc.nat(), { maxLength: 20 }),
      empties: fc.array(fc.nat(), { maxLength: 4 }),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: "single" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "surrogates" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "carriage-returns" as const }) },
);

function chunksOf(text: string, c: Chunking): string[] {
  switch (c.kind) {
    case "single":
      return Array.from({ length: text.length }, (_, i) => text.charAt(i));
    case "surrogates":
      return cutAt(text, surrogateCuts(text));
    case "carriage-returns":
      return cutAt(text, carriageReturnCuts(text));
    case "random": {
      const chunks = cutAt(
        text,
        c.points.map((p) => p % (text.length + 1)),
      );
      // Extra empty chunks anywhere, including first and last.
      for (const e of c.empties) chunks.splice(e % (chunks.length + 1), 0, "");
      return chunks;
    }
  }
}

/** Every index at which a marker occurrence starts. */
function markerStarts(text: string): { start: number; length: number }[] {
  const found: { start: number; length: number }[] = [];
  for (const marker of MARKER_LINES) {
    let i = text.indexOf(marker);
    while (i !== -1) {
      found.push({ start: i, length: marker.length });
      i = text.indexOf(marker, i + 1);
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// The property

describe("Property 7: Stream splitting is invariant to chunk boundaries (R14.7)", () => {
  it("gives the same panels, events, ignored counts and result for every chunking", () => {
    fc.assert(
      fc.property(generationText, chunking, (text, c) => {
        expectSameAsWhole(text, chunksOf(text, c));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("gives the same outcome when a marker or a CRLF is split at every position", () => {
    fc.assert(
      fc.property(generationText, (text) => {
        for (const { start, length } of markerStarts(text)) {
          // Two chunks cut inside the marker, and three chunks around it.
          for (let k = 0; k <= length; k++) {
            expectSameAsWhole(text, cutAt(text, [start + k]));
            expectSameAsWhole(text, cutAt(text, [start, start + k, start + length]));
          }
        }
        for (let i = 0; i + 1 < text.length; i++) {
          if (text[i] === "\r" && text[i + 1] === "\n") expectSameAsWhole(text, cutAt(text, [i + 1]));
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("covers successes and every kind of failure", () => {
    // Guards the generator: if it stopped producing a class of streams the
    // property above would still pass while checking much less.
    const seen = new Set<string>();
    fc.assert(
      fc.property(generationText, (text) => {
        const r = splitGenerationText(text);
        // "missing" with a later marker found in its place, or at the end of the stream.
        if (r.ok) seen.add("ok");
        else if (r.failure.problem === "out-of-order") seen.add("out-of-order");
        else seen.add(r.failure.found === undefined ? "missing-at-end" : "missing-skipped");
        if (r.ok && SECTIONS.some((s) => r.sections[s] !== "")) seen.add("ok-with-text");
        if (r.ignored.beforeRequirements > 0) seen.add("ignored-before");
        if (r.ignored.afterEnd > 0) seen.add("ignored-after");
      }),
      { numRuns: 2000 },
    );
    expect([...seen].sort()).toEqual(
      [
        "ignored-after",
        "ignored-before",
        "missing-at-end",
        "missing-skipped",
        "ok",
        "ok-with-text",
        "out-of-order",
      ].sort(),
    );
  });
});
