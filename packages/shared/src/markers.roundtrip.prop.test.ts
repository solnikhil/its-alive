// Feature: its-alive, Property 6: Marker format/split round-trip
// **Validates: Requirements 14.6**
//
// For all requirements, design and code sections that contain no Marker_Line,
// splitting `formatGenerationText(sections)` returns sections equal to the
// inputs.
//
// The round-trip domain. "Contains no Marker_Line" is made exact by
// `isRepresentableSection` in markers.ts (decided in task 4.9, recorded in
// docs/kiro-log.md): no line of the section is a Marker_Line once spaces and
// tabs are trimmed, the section has no CRLF, and it does not end with "\r".
// The last two exist because the splitter reads CRLF as a line break; they
// are not a loophole, and this file checks that:
//
// 1. Round-trip. For every triple of representable sections, splitting the
//    formatted text succeeds, returns exactly the inputs and ignores nothing.
//    Inputs are drawn from a generator biased toward hard cases, and the
//    property uses `fc.pre` to skip the minority that are not representable.
//    The skip rate is measured and must stay low, and named hard cases
//    (near-marker lines, padded markers mid-line, `@@` fragments, lone "\r",
//    NBSP, astral characters, empty and newline-edged sections) must each be
//    reached, so the property cannot pass vacuously.
// 2. The domain is exactly the documented one. On a generator that produces
//    many non-representable sections, the predicate agrees with an
//    independent regex oracle of the documented rule, and the round-trip
//    holds if and only if all three sections are representable. So the
//    predicate excludes nothing that would in fact round-trip, and every
//    documented exclusion (marker line, CRLF, trailing CR) is reached and
//    really breaks the round-trip.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { MARKER_LINES, SECTIONS } from "./creature-contract.ts";
import {
  areRepresentableSections,
  formatGenerationText,
  isRepresentableSection,
  splitGenerationText,
  type GenerationSections,
} from "./markers.ts";

// ---------------------------------------------------------------------------
// Generators

/** Markers padded with characters the splitter does not trim, or with text on the same line. */
const NEAR_MARKERS: readonly string[] = MARKER_LINES.flatMap((m) => [
  `\u00a0${m}`, // NBSP is not a blank
  `${m}\u00a0`,
  `\u3000${m}`, // ideographic space
  `${m}\v`,
  `\f${m}`,
  `x${m}`, // marker text mid-line
  `${m}.`,
  `${m} x`,
  `${m}${m}`,
  m.toLowerCase(),
  m.slice(0, -1), // "@@END@" — can join a following "@" into a marker
  m.slice(1), // "@END@@"
  `@@ ${m.slice(2, -2)} @@`,
  m.slice(2, -2), // "END"
]);

/** A marker with spaces and tabs around it: a Marker_Line when alone on its line. */
const PADDED_MARKERS: readonly string[] = MARKER_LINES.flatMap((m) => [m, ` ${m}`, `${m}\t`, ` \t${m} \t`, `\t\t${m}`]);

const FRAGMENTS = ["@", "@@", "@@@", "@@@@", " ", "\t", "  \t"] as const;
const UNICODE = ["é", "名前", "😀", "𝔸", "\u00a0", "\u2028", "\u2029", "\u0085", "\ufeff", "\u200b", "\ud83d", "\udca9"] as const;

/** Integer token weights, out of the fixed tokens' 170. */
interface Weights {
  /** Exact or blank-padded markers (a Marker_Line when alone on a line). */
  readonly marker: number;
  readonly crlf: number;
  readonly cr: number;
}

/** One section: a sequence of tokens, biased toward lines that almost look like markers. */
function sectionArb(w: Weights): fc.Arbitrary<string> {
  const token = fc.oneof(
    { weight: 50, arbitrary: fc.string({ unit: "grapheme-ascii", maxLength: 6 }) },
    { weight: 40, arbitrary: fc.constantFrom(...NEAR_MARKERS) },
    { weight: 20, arbitrary: fc.constantFrom(...FRAGMENTS) },
    { weight: 20, arbitrary: fc.constantFrom(...UNICODE) },
    { weight: 40, arbitrary: fc.constant("\n") },
    { weight: w.cr, arbitrary: fc.constant("\r") },
    { weight: w.crlf, arbitrary: fc.constant("\r\n") },
    { weight: w.marker, arbitrary: fc.constantFrom(...PADDED_MARKERS) },
  );
  return fc.array(token, { maxLength: 14 }).map((tokens) => tokens.join(""));
}

function triplesArb(w: Weights): fc.Arbitrary<GenerationSections> {
  const s = sectionArb(w);
  return fc.record({ requirements: s, design: s, code: s });
}

// Mostly representable: markers and CRLF are rare, a lone "\r" is common.
const MOSTLY_REPRESENTABLE: Weights = { marker: 2, crlf: 1, cr: 5 };
// Many exclusions of every kind, to test the domain boundary.
const MIXED: Weights = { marker: 20, crlf: 10, cr: 20 };

// ---------------------------------------------------------------------------
// Oracles

/** A line that is a marker once spaces and tabs are trimmed, written as a regex independent of markers.ts. */
const MARKER_LINE_ORACLE = /(?:^|\n)[ \t]*@@(?:REQUIREMENTS|DESIGN|CODE|END)@@[ \t]*(?=\n|$)/;

type Exclusion = "marker-line" | "crlf" | "trailing-cr";

/** The documented reasons a section is outside the round-trip domain. */
function exclusionsOf(text: string): Exclusion[] {
  const out: Exclusion[] = [];
  if (MARKER_LINE_ORACLE.test(text)) out.push("marker-line");
  if (text.includes("\r\n")) out.push("crlf");
  if (text.endsWith("\r")) out.push("trailing-cr");
  return out;
}

function roundTrips(sections: GenerationSections): boolean {
  const result = splitGenerationText(formatGenerationText(sections));
  return result.ok && SECTIONS.every((s) => result.sections[s] === sections[s]);
}

/** Hard cases a representable triple can contain; each must be reached by the round-trip property. */
const HARD_CASES: Readonly<Record<string, (s: GenerationSections) => boolean>> = {
  "empty section": (s) => SECTIONS.some((k) => s[k] === ""),
  "leading newline": (s) => SECTIONS.some((k) => s[k].startsWith("\n")),
  "trailing newline": (s) => SECTIONS.some((k) => s[k].endsWith("\n")),
  "lone CR": (s) => SECTIONS.some((k) => s[k].includes("\r")),
  "NBSP-padded marker alone on a line": (s) =>
    SECTIONS.some((k) => s[k].split("\n").some((line) => MARKER_LINES.some((m) => line === `\u00a0${m}` || line === `${m}\u00a0`))),
  "marker text mid-line": (s) =>
    SECTIONS.some((k) => s[k].split("\n").some((line) => MARKER_LINES.some((m) => line.includes(m) && line.trim() !== m))),
  "padded marker joined to other text": (s) =>
    SECTIONS.some((k) => s[k].split("\n").some((line) => MARKER_LINES.some((m) => line.includes(` ${m}`) || line.includes(`${m}\t`)))),
  "@@ fragment line": (s) => SECTIONS.some((k) => s[k].split("\n").some((line) => /^[ \t]*@{1,4}[ \t]*$/.test(line))),
  "astral character": (s) => SECTIONS.some((k) => /[\ud800-\udbff][\udc00-\udfff]/.test(s[k])),
  "lone surrogate": (s) => SECTIONS.some((k) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s[k])),
};

// ---------------------------------------------------------------------------
// Properties

describe("Property 6: Marker format/split round-trip", () => {
  it("split(format(s)) succeeds with exactly s for every representable triple", () => {
    let generated = 0;
    let skipped = 0;
    const reached = new Map<string, number>(Object.keys(HARD_CASES).map((name) => [name, 0]));
    fc.assert(
      fc.property(triplesArb(MOSTLY_REPRESENTABLE), (sections) => {
        generated++;
        if (!areRepresentableSections(sections)) skipped++;
        fc.pre(areRepresentableSections(sections));
        for (const [name, test] of Object.entries(HARD_CASES)) if (test(sections)) reached.set(name, (reached.get(name) ?? 0) + 1);

        const text = formatGenerationText(sections);
        const result = splitGenerationText(text);
        if (!result.ok) expect.fail(`format failure on representable sections: ${result.failure.message}`);
        expect(result.sections).toEqual(sections);
        // The formatter writes nothing outside the markers, so nothing is ignored.
        expect(result.ignored).toEqual({ beforeRequirements: 0, afterEnd: 0 });
      }),
      { numRuns: 2000 },
    );
    // fc.pre is used sparingly: most generated triples are in the domain (about 23% are skipped).
    expect(skipped / generated, `skipped ${skipped} of ${generated} generated triples`).toBeLessThan(0.3);
    for (const [name, count] of reached) expect(count, `hard case never reached: ${name}`).toBeGreaterThan(0);
  });

  it("excludes exactly the documented sections, and only those fail to round-trip", () => {
    const reasons = new Map<Exclusion, number>([
      ["marker-line", 0],
      ["crlf", 0],
      ["trailing-cr", 0],
    ]);
    let representable = 0;
    let excluded = 0;
    fc.assert(
      fc.property(triplesArb(MIXED), (sections) => {
        for (const k of SECTIONS) {
          const found = exclusionsOf(sections[k]);
          expect(isRepresentableSection(sections[k]), JSON.stringify(sections[k])).toBe(found.length === 0);
          // Count sections excluded for one reason only, so each rule is shown to break the round-trip alone.
          if (found.length === 1 && SECTIONS.every((o) => o === k || isRepresentableSection(sections[o]))) {
            const reason = found[0];
            if (reason !== undefined) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
          }
        }
        const inDomain = areRepresentableSections(sections);
        expect(areRepresentableSections(sections)).toBe(SECTIONS.every((k) => isRepresentableSection(sections[k])));
        expect(roundTrips(sections), JSON.stringify(sections)).toBe(inDomain);
        if (inDomain) representable++;
        else excluded++;
      }),
      { numRuns: 2000 },
    );
    expect(representable).toBeGreaterThan(0);
    expect(excluded).toBeGreaterThan(0);
    for (const [reason, count] of reasons) expect(count, `exclusion never reached alone: ${reason}`).toBeGreaterThan(0);
  });
});
