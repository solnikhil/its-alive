// Feature: its-alive, Property 13: Front-matter stripping yields the body
// **Validates: Requirements 42.3**
//
// For all steering files that begin with a front-matter block, the embedded
// Creature_Codegen_Prompt equals the file's text after the closing
// front-matter delimiter.
//
// The delimiter rules are the ones documented on `splitFrontMatter`: a
// delimiter is a line that is exactly `---` apart from trailing spaces or
// tabs, a line break is `\n` or `\r\n`, an optional UTF-8 BOM before the
// opening line is ignored, and the body is every character after the closing
// line's break, untrimmed. This file checks four things:
//
// 1. Body. For generated YAML-ish front matter (flow arrays, `---` inside
//    quoted values and comments, `...`, `----`, ` ---`, block lists, blank
//    lines, arbitrary text) between delimiters with an optional BOM, LF or
//    CRLF breaks and trailing blanks, followed by an arbitrary body (bodies
//    with `---` lines, leading blank lines, CRLF, a BOM, or empty), both
//    `stripFrontMatter` and `importCreatureCodegenPrompt` return the body
//    exactly, `splitFrontMatter` returns the front-matter lines exactly, and
//    a sentinel line from the front matter never appears in the result.
//    Front-matter lines that would themselves be a delimiter are excluded:
//    YAML front matter cannot contain one, and the first such line closes
//    the block by definition.
// 2. No front matter. Text whose first line is not a delimiter is returned
//    whole. A leading BOM is the one thing dropped (decided here and
//    documented: the BOM is an encoding mark, not prompt text, and the
//    function already ignores it before the opening delimiter).
// 3. Unclosed. An opening delimiter with no closing line throws
//    `PromptImportError` with the documented reason, and the import names
//    the file.
// 4. Vacuity guard: the hard cases above are each reached.
//
// The committed generated module is checked against the real steering file
// by scripts/lib/creature-prompt.test.ts, so it is not repeated here.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { importCreatureCodegenPrompt, PromptImportError, splitFrontMatter, stripFrontMatter } from "./prompt-import.ts";

const RUNS = 500;
const UNCLOSED_REASON = "front matter opens with --- but never closes with a --- line";
const SENTINEL = "x-fm-sentinel-\u2603: present";

/** Independent oracle for "this line, followed by a line break, would be a delimiter". */
function wouldBeDelimiter(line: string): boolean {
  return line.replace(/\r$/, "").replace(/[ \t]+$/, "") === "---";
}

const eol = fc.constantFrom("\n", "\r\n");
const trailingBlanks = fc.stringMatching(/^[ \t]{0,3}$/);
const anyLine = fc.string({ unit: "grapheme", maxLength: 30 }).map((s) => s.replace(/[\r\n]/g, ""));

const frontMatterLine = fc.oneof(
  fc.constantFrom(
    "inclusion: fileMatch",
    'fileMatchPattern: ["packages/frame/**", "packages/worker/src/prompt*.ts"]',
    "tags: [a, b, 'c, d']",
    'title: "---"',
    "title: '--- x ---'",
    "note: a---b",
    "# ---",
    "...",
    "----",
    " ---",
    "- ---",
    "  - item",
    "",
    "   ",
    "key: |",
    "  literal --- text",
    "\uFEFFkey: bom-inside",
  ),
  anyLine,
).filter((line) => !wouldBeDelimiter(line));

const bodyLine = fc.oneof(
  fc.constantFrom("---", "--- ", "---\t", "", "...", "# Heading", "\uFEFF", "@@REQUIREMENTS@@", " "),
  anyLine,
);

/** A body built from lines (with `---` lines and blank leading lines) or raw full-Unicode text. */
const body = fc.oneof(
  fc.constant(""),
  fc.tuple(fc.array(fc.tuple(bodyLine, eol), { maxLength: 8 }), fc.option(anyLine, { nil: undefined })).map(
    ([lines, last]) => lines.map(([line, br]) => line + br).join("") + (last ?? ""),
  ),
  fc.string({ unit: "binary", maxLength: 60 }),
);

interface Doc {
  readonly bom: boolean;
  readonly openTrail: string;
  readonly openEol: string;
  readonly lines: readonly (readonly [string, string])[];
  readonly closeTrail: string;
  readonly closeEol: string;
  readonly body: string;
}

const doc: fc.Arbitrary<Doc> = fc
  .record({
    bom: fc.boolean(),
    openTrail: trailingBlanks,
    openEol: eol,
    lines: fc.array(fc.tuple(frontMatterLine, eol), { maxLength: 8 }),
    sentinelAt: fc.nat(),
    closeTrail: trailingBlanks,
    closeEol: eol,
    omitFinalBreak: fc.boolean(),
    body,
  })
  .map(({ lines, sentinelAt, omitFinalBreak, closeEol, ...rest }) => {
    const withSentinel = [...lines];
    withSentinel.splice(sentinelAt % (lines.length + 1), 0, [SENTINEL, "\n"] as const);
    // A closing delimiter may be the file's last line when the body is empty.
    const finalBreak = rest.body === "" && omitFinalBreak ? "" : closeEol;
    return { ...rest, lines: withSentinel, closeEol: finalBreak };
  });

function render(d: Doc): string {
  return (
    (d.bom ? "\uFEFF" : "") +
    "---" + d.openTrail + d.openEol +
    d.lines.map(([line, br]) => line + br).join("") +
    "---" + d.closeTrail + d.closeEol +
    d.body
  );
}

describe("Property 13: front-matter stripping yields the body", () => {
  it("returns exactly the text after the closing delimiter, and never front-matter text", () => {
    const reached = new Set<string>();
    fc.assert(
      fc.property(doc, (d) => {
        const text = render(d);
        if (d.bom) reached.add("bom");
        if (d.openEol === "\r\n" || d.lines.some(([, br]) => br === "\r\n")) reached.add("crlf");
        if (d.openTrail !== "" || d.closeTrail !== "") reached.add("trailing blanks");
        if (d.lines.some(([l]) => l.includes("---"))) reached.add("--- inside front matter");
        if (d.lines.some(([l]) => l.includes("["))) reached.add("flow array");
        if (d.lines.some(([l]) => l === "...")) reached.add("...");
        if (d.body === "") reached.add("empty body");
        if (/(^|\n)---[ \t]*\r?(\n|$)/.test(d.body)) reached.add("--- line in body");
        if (/^\r?\n/.test(d.body)) reached.add("leading blank line in body");

        expect(stripFrontMatter(text)).toBe(d.body);
        expect(splitFrontMatter(text)).toEqual({
          ok: true,
          frontMatter: d.lines.map(([line, br]) => line + br).join(""),
          body: d.body,
        });
        if (!d.body.includes(SENTINEL)) expect(stripFrontMatter(text)).not.toContain(SENTINEL);
        if (d.body.trim() !== "") expect(importCreatureCodegenPrompt(text)).toBe(d.body);
      }),
      { numRuns: RUNS },
    );
    expect([...reached].sort()).toEqual(
      [
        "bom",
        "crlf",
        "trailing blanks",
        "--- inside front matter",
        "flow array",
        "...",
        "empty body",
        "--- line in body",
        "leading blank line in body",
      ].sort(),
    );
  });

  it("returns text with no front matter whole (a leading BOM is dropped)", () => {
    const nearDelimiterStart = fc.constantFrom("----", " ---", "--", "---x", "--- a", "\n---\n", "-- -", "");
    const text = fc
      .tuple(nearDelimiterStart, fc.oneof(body, fc.string({ unit: "binary", maxLength: 60 })))
      .map(([start, rest]) => start + rest)
      .filter((t) => !t.startsWith("\uFEFF") && !wouldBeDelimiter(t.split("\n", 1)[0] ?? ""));
    fc.assert(
      fc.property(text, fc.boolean(), (t, bom) => {
        expect(stripFrontMatter((bom ? "\uFEFF" : "") + t)).toBe(t);
      }),
      { numRuns: RUNS },
    );
  });

  it("throws the documented error when the front matter never closes", () => {
    const unclosed = fc
      .record({
        bom: fc.boolean(),
        openTrail: trailingBlanks,
        openEol: fc.constantFrom("\n", "\r\n", ""),
        lines: fc.array(fc.tuple(frontMatterLine, eol), { maxLength: 8 }),
        last: fc.option(frontMatterLine, { nil: undefined }),
      })
      .filter((u) => u.openEol !== "" || (u.lines.length === 0 && u.last === undefined));
    fc.assert(
      fc.property(unclosed, (u) => {
        const text =
          (u.bom ? "\uFEFF" : "") + "---" + u.openTrail + u.openEol + u.lines.map(([l, br]) => l + br).join("") + (u.last ?? "");
        expect(() => stripFrontMatter(text)).toThrow(PromptImportError);
        expect(() => stripFrontMatter(text)).toThrow(UNCLOSED_REASON);
        expect(splitFrontMatter(text)).toEqual({ ok: false, reason: UNCLOSED_REASON });
        expect(() => importCreatureCodegenPrompt(text, "x/y.md")).toThrow(`x/y.md: ${UNCLOSED_REASON}`);
      }),
      { numRuns: RUNS },
    );
  });
});
