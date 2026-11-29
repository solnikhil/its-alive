import { describe, expect, it } from "vitest";
import { CREATURE_CODEGEN_PROMPT } from "./generated/creature-codegen.prompt.ts";
import {
  CREATURE_CODEGEN_PROMPT_PATH,
  importCreatureCodegenPrompt,
  PromptImportError,
  renderCreatureCodegenPromptModule,
  splitFrontMatter,
  stripFrontMatter,
} from "./prompt-import.ts";

describe("stripFrontMatter", () => {
  it("returns the text after the closing delimiter line, byte for byte", () => {
    const text = '---\ninclusion: fileMatch\nfileMatchPattern: ["a/**", "b/**"]\n---\n\nBody line\n  indented\n';
    expect(stripFrontMatter(text)).toBe("\nBody line\n  indented\n");
  });

  it("handles CRLF line breaks, a BOM and trailing spaces on delimiters", () => {
    expect(stripFrontMatter("\uFEFF--- \r\nkey: v\r\n---\t\r\nBody\r\n")).toBe("Body\r\n");
  });

  it("ends front matter at the first closing line; later --- lines stay in the body", () => {
    expect(stripFrontMatter("---\na: 1\n---\nx\n---\ny")).toBe("x\n---\ny");
  });

  it("does not treat --- inside a line as a delimiter", () => {
    expect(stripFrontMatter("---\nk: a---b\n----\n---\nB")).toBe("B");
  });

  it("returns the whole text when there is no front matter", () => {
    expect(stripFrontMatter("Just a body\n---\n")).toBe("Just a body\n---\n");
    expect(splitFrontMatter("Just a body")).toEqual({ ok: true, frontMatter: null, body: "Just a body" });
  });

  it("gives an empty body when the closing delimiter is the last line", () => {
    expect(stripFrontMatter("---\na: 1\n---")).toBe("");
  });

  it("throws when the front matter never closes", () => {
    expect(() => stripFrontMatter("---\ninclusion: always\nBody")).toThrow(PromptImportError);
  });
});

describe("importCreatureCodegenPrompt", () => {
  it("fails naming the file when it is missing", () => {
    expect(() => importCreatureCodegenPrompt(undefined)).toThrow(`${CREATURE_CODEGEN_PROMPT_PATH}: the creature-codegen steering file is missing`);
  });

  it("fails naming the file when the body is empty or whitespace", () => {
    for (const text of ["---\na: 1\n---\n", "---\na: 1\n---\n \n\t\n", ""]) {
      expect(() => importCreatureCodegenPrompt(text)).toThrow(`${CREATURE_CODEGEN_PROMPT_PATH}: the creature-codegen steering file has an empty body`);
    }
  });

  it("fails naming the file when the front matter never closes", () => {
    expect(() => importCreatureCodegenPrompt("---\na: 1\nBody", "x/y.md")).toThrow(/^x\/y\.md: front matter opens/);
  });

  it("returns the body", () => {
    expect(importCreatureCodegenPrompt("---\na: 1\n---\nWrite a creature.\n")).toBe("Write a creature.\n");
  });
});

describe("renderCreatureCodegenPromptModule", () => {
  it("embeds the prompt as a string literal that evaluates back to the prompt", () => {
    const prompt = 'Line "one"\n`two` ${three} \\ \u2028 end';
    const source = renderCreatureCodegenPromptModule(prompt);
    const literal = /export const CREATURE_CODEGEN_PROMPT = (.*);\n$/su.exec(source)?.[1];
    expect(literal).toBeDefined();
    expect(JSON.parse(literal ?? "")).toBe(prompt);
  });
});

describe("the generated module", () => {
  it("embeds a non-empty prompt with no front matter", () => {
    expect(CREATURE_CODEGEN_PROMPT.trim()).not.toBe("");
    expect(CREATURE_CODEGEN_PROMPT).not.toMatch(/fileMatchPattern|inclusion:/);
    expect(CREATURE_CODEGEN_PROMPT).toContain("@@REQUIREMENTS@@");
  });
});
