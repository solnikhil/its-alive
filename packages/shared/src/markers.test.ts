import { describe, expect, it } from "vitest";

import type { Section } from "./creature-contract.ts";
import {
  StreamSplitter,
  formatGenerationText,
  isRepresentableSection,
  markerOfLine,
  splitGenerationText,
  type GenerationSections,
  type SplitEvent,
  type SplitResult,
} from "./markers.ts";

const sections: GenerationSections = {
  requirements: "WHEN the page loads THE SYSTEM SHALL show the quake 🌋.\nWHEN pressed THE SYSTEM SHALL turn the page.",
  design: "Magnitude from A sets how many lines of B are listed.",
  code: 'const meta = { name: "Tremor Bard", mood: "ominous" };\n\nfunction view(state) {\n  return [];\n}',
};

function ok(result: SplitResult): GenerationSections {
  if (!result.ok) throw new Error(`expected ok, got: ${result.failure.message}`);
  return result.sections;
}

function failure(result: SplitResult) {
  if (result.ok) throw new Error(`expected a failure, got ${JSON.stringify(result.sections)}`);
  return result.failure;
}

/** Feeds `chunks` and returns every event plus the result. */
function stream(chunks: readonly string[]): { events: SplitEvent[]; result: SplitResult } {
  const splitter = new StreamSplitter();
  const events: SplitEvent[] = [];
  for (const chunk of chunks) events.push(...splitter.push(chunk));
  const end = splitter.finish();
  events.push(...end.events);
  return { events, result: end.result };
}

function appended(events: readonly SplitEvent[]): Record<Section, string> {
  const out: Record<Section, string> = { requirements: "", design: "", code: "" };
  for (const e of events) if (e.type === "append") out[e.section] += e.text;
  return out;
}

describe("Marker_Formatter (R14.5)", () => {
  it("puts each marker alone on its own line, in order, with nothing around them", () => {
    expect(formatGenerationText({ requirements: "r", design: "d", code: "c" })).toBe(
      "@@REQUIREMENTS@@\nr\n@@DESIGN@@\nd\n@@CODE@@\nc\n@@END@@\n",
    );
  });

  it("round-trips representable sections, including empty and newline-edged ones", () => {
    for (const s of [sections, { requirements: "", design: "\n", code: "\nx\n\n" }]) {
      expect(ok(splitGenerationText(formatGenerationText(s)))).toEqual(s);
    }
  });
});

describe("isRepresentableSection", () => {
  it("rejects marker lines, CRLF and a trailing CR, and accepts everything else", () => {
    expect(isRepresentableSection("")).toBe(true);
    expect(isRepresentableSection("a\rb\n@@CODE@@x\n x @@END@@")).toBe(true);
    expect(isRepresentableSection("a\n  @@CODE@@\t\nb")).toBe(false);
    expect(isRepresentableSection("a\r\nb")).toBe(false);
    expect(isRepresentableSection("a\r")).toBe(false);
  });
});

describe("markerOfLine (R14.2)", () => {
  it("allows surrounding spaces and tabs only", () => {
    expect(markerOfLine(" \t@@DESIGN@@  ")).toBe("@@DESIGN@@");
    expect(markerOfLine("@@DESIGN@@.")).toBeUndefined();
    expect(markerOfLine("\u00a0@@DESIGN@@")).toBeUndefined();
    expect(markerOfLine("@@design@@")).toBeUndefined();
  });
});

describe("Stream_Splitter (R14.1–R14.4)", () => {
  const text = formatGenerationText(sections);

  it("emits section, append and end events and leaves markers out of panel text", () => {
    const { events, result } = stream([text]);
    expect(ok(result)).toEqual(sections);
    expect(events.filter((e) => e.type !== "append")).toEqual([
      { type: "section", section: "requirements" },
      { type: "section", section: "design" },
      { type: "section", section: "code" },
      { type: "end" },
    ]);
    expect(appended(events)).toEqual(sections);
    for (const e of events) if (e.type === "append") expect(e.text).not.toContain("@@");
  });

  it("gives the same sections and events when fed one UTF-16 code unit at a time", () => {
    const whole = stream([text]);
    const units = stream(Array.from({ length: text.length }, (_, i) => text.charAt(i)));
    expect(units.result).toEqual(whole.result);
    expect(appended(units.events)).toEqual(appended(whole.events));
    expect(units.events.filter((e) => e.type !== "append")).toEqual(whole.events.filter((e) => e.type !== "append"));
  });

  it("recognises a marker split across chunks, including a split CRLF", () => {
    const { result } = stream(["@@REQ", "UIREMENTS@@\r", "\nr\r\n@@DE", "SIGN@", "@\r\nd\n@@CODE@@\nc\n@@END@@"]);
    expect(ok(result)).toEqual({ requirements: "r", design: "d", code: "c" });
  });

  it("streams ordinary text before its line ends, holding back only a possible marker", () => {
    const splitter = new StreamSplitter();
    splitter.push("@@REQUIREMENTS@@\n");
    expect(splitter.push("WHEN the")).toEqual([{ type: "append", section: "requirements", text: "WHEN the" }]);
    expect(splitter.push("\n@@DES")).toEqual([]);
    expect(splitter.push("K")).toEqual([{ type: "append", section: "requirements", text: "\n@@DESK" }]);
  });

  it("normalises CRLF to LF but keeps a lone CR as text", () => {
    const crlf = "@@REQUIREMENTS@@\r\na\r\nb\rc\r\n@@DESIGN@@\r\n\r\n@@CODE@@\r\nx\r\n@@END@@\r\n";
    expect(ok(splitGenerationText(crlf))).toEqual({ requirements: "a\nb\rc", design: "", code: "x" });
  });

  it("tolerates spaces and tabs around a marker but not other text on its line", () => {
    const loose = "  @@REQUIREMENTS@@\t\nr\n@@DESIGN@@ \nsee @@CODE@@ below\n@@CODE@@\nc\n\t@@END@@";
    expect(ok(splitGenerationText(loose))).toEqual({ requirements: "r", design: "see @@CODE@@ below", code: "c" });
  });

  it("ignores text before the first marker and after @@END@@, and counts it", () => {
    const result = splitGenerationText(`Here you go:\n\n${text}\`\`\`\n@@DESIGN@@\nmore`);
    expect(ok(result)).toEqual(sections);
    expect(result.ignored).toEqual({ beforeRequirements: 10, afterEnd: 3 + 10 + 4 });
  });

  it("accepts a final @@END@@ with no newline after it", () => {
    expect(ok(splitGenerationText("@@REQUIREMENTS@@\nr\n@@DESIGN@@\nd\n@@CODE@@\nc\n@@END@@"))).toEqual({
      requirements: "r",
      design: "d",
      code: "c",
    });
  });

  it("names the expected marker as missing when the stream ends early", () => {
    const f = failure(splitGenerationText("@@REQUIREMENTS@@\nr\n@@DESIGN@@\nd\n@@CODE@@\nconst x = 1;"));
    expect(f).toMatchObject({ kind: "format", marker: "@@END@@", problem: "missing", line: 6 });
    expect(f.message).toContain("@@END@@");
    expect(failure(splitGenerationText(""))).toMatchObject({ marker: "@@REQUIREMENTS@@", problem: "missing" });
  });

  it("names a skipped marker as missing and a repeated marker as out of order", () => {
    expect(failure(splitGenerationText("@@REQUIREMENTS@@\nr\n@@CODE@@\nc\n@@END@@\n"))).toEqual({
      kind: "format",
      marker: "@@DESIGN@@",
      problem: "missing",
      found: "@@CODE@@",
      line: 3,
      message: "The @@DESIGN@@ marker line is missing: @@CODE@@ came first, on line 3.",
    });
    expect(failure(splitGenerationText("@@REQUIREMENTS@@\nr\n@@DESIGN@@\nd\n@@DESIGN@@\n"))).toMatchObject({
      marker: "@@DESIGN@@",
      problem: "out-of-order",
      line: 5,
    });
    expect(failure(splitGenerationText("@@DESIGN@@\n"))).toMatchObject({ marker: "@@REQUIREMENTS@@", problem: "missing" });
  });

  it("stops showing text after the first failure and keeps what came before", () => {
    const { events, result } = stream(["@@REQUIREMENTS@@\nr\n@@REQUIREMENTS@@\nlater\n@@DESIGN@@\n"]);
    expect(result.ok).toBe(false);
    expect(result.sections).toEqual({ requirements: "r", design: "", code: "" });
    expect(events.filter((e) => e.type === "failure")).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("failure");
  });

  it("refuses use after finish", () => {
    const splitter = new StreamSplitter();
    splitter.finish();
    expect(() => splitter.push("x")).toThrow();
    expect(() => splitter.finish()).toThrow();
  });
});
