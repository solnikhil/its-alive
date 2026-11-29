import { describe, expect, it } from "vitest";

import { describeParseFailure, parseCheck, type ParseCheckResult, type ParseRule } from "./parse-check.ts";

// The worked example from `.kiro/steering/creature-codegen.md`, verbatim.
const TREMOR_BARD = `const meta = { name: "Tremor Bard", mood: "ominous" };
async function setup(alive) {
  const a = await alive.fetch("A");
  const b = await alive.fetch("B");
  const q = (((a && a.features) || [])[0] || {}).properties || {};
  const mag = Number(q.mag);
  const p = (Array.isArray(b) && b[0]) || {};
  const lines = (Array.isArray(p.lines) ? p.lines : []).filter(l => typeof l === "string" && l);
  return { mag: Number.isFinite(mag) ? mag : 0, lines: lines.length ? lines : ["(the poem is silent)"], page: 0 };
}
function view(state) {
  const n = Math.max(1, Math.min(6, Math.ceil(state.mag)));
  const start = state.page % state.lines.length;
  const items = state.lines.slice(start, start + n);
  return [
    { kind: "title", text: meta.name, shake: Math.max(0, Math.min(1, state.mag / 8)) },
    { kind: "stat", label: "Magnitude", value: state.mag, unit: "M" },
    { kind: "list", items: items.length ? items : ["(silence)"] },
    { kind: "text", text: "Verse " + (state.page + 1) },
    { kind: "button", label: "Next verse", action: "next" }
  ];
}
function on(action, state) {
  if (action === "next") return { ...state, page: state.page + 1 };
  return state;
}`;

const META = 'const meta = { name: "Blob", mood: "cute" };';
const SETUP = 'async function setup(alive) { const a = await alive.fetch("A"); const b = await alive.fetch("B"); return { a, b }; }';
const VIEW = 'function view(state) { return []; }';
const ON = "function on(action, state) { return state; }";

/** A minimal valid creature with one part replaced. */
function creature(parts: { meta?: string; setup?: string; view?: string; on?: string; extra?: string } = {}): string {
  return [parts.meta ?? META, parts.setup ?? SETUP, parts.view ?? VIEW, parts.on ?? ON, parts.extra ?? ""].join("\n");
}

function rules(result: ParseCheckResult): ParseRule[] {
  return result.ok ? [] : result.issues.map((i) => i.rule);
}

describe("accepts valid creatures", () => {
  it("accepts the steering file's worked example and returns its meta", () => {
    const result = parseCheck(TREMOR_BARD);
    expect(result).toEqual({ ok: true, meta: { name: "Tremor Bard", mood: "ominous" }, warnings: [] });
  });

  it("accepts the four declarations in any order, with stray semicolons", () => {
    const result = parseCheck([ON, ";", VIEW, SETUP, META, ";"].join("\n"));
    expect(result.ok).toBe(true);
  });

  it("accepts a template-literal name and quoted keys", () => {
    const result = parseCheck(creature({ meta: 'const meta = { "name": `Mold`, mood: `absurd` };' }));
    expect(result).toMatchObject({ ok: true, meta: { name: "Mold", mood: "absurd" } });
  });

  it("does not flag forbidden names used as properties, keys or local bindings", () => {
    const view = 'function view(state) { const fetch = state.fetch; const o = { eval: 1, setTimeout: fetch }; return [o.eval, state.window]; }';
    expect(parseCheck(creature({ view }))).toMatchObject({ ok: true, warnings: [] });
  });

  it("allows nested sync generators", () => {
    const view = "function view(state) { function* g() { yield 1; } return [...g()]; }";
    expect(parseCheck(creature({ view })).ok).toBe(true);
  });
});

describe("syntax errors carry the parser's message, line and column (R18.4)", () => {
  it("reports a 1-based line and column without acorn's position suffix", () => {
    const result = parseCheck(`${META}\nfunction view(state) {\n  return [;\n}`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toEqual([{ rule: "syntax", errorType: "syntax", message: "Unexpected token", line: 3, column: 11 }]);
  });

  it("rejects top-level await, return and hashbangs", () => {
    expect(rules(parseCheck(creature({ extra: 'await 1;' })))).toEqual(["syntax"]);
    expect(rules(parseCheck(creature({ extra: "return;" })))).toEqual(["syntax"]);
    expect(rules(parseCheck(`#!/usr/bin/env node\n${creature()}`))).toEqual(["syntax"]);
  });

  it("names import and export statements precisely", () => {
    const result = parseCheck(`import x from "y";\nexport ${META}\n${SETUP}\n${VIEW}\n${ON}`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((i) => [i.rule, i.line, i.column])).toEqual([
      ["module-syntax", 1, 1],
      ["module-syntax", 2, 1],
    ]);
  });

  it("never throws, even on code nested far past the parser's stack", () => {
    const deep = `function view(state) { return ${"[".repeat(200_000)}${"]".repeat(200_000)}; }`;
    const result = parseCheck(creature({ view: deep }));
    expect(result.ok).toBe(false);
    expect(rules(result)).toEqual(["syntax"]);
  });
});

describe("top level holds exactly the four declarations (R19.2)", () => {
  it("rejects helpers, extra variables, expressions and directives", () => {
    expect(rules(parseCheck(creature({ extra: "function helper() {}" })))).toEqual(["extra-statement"]);
    expect(rules(parseCheck(creature({ extra: "let x = 1;" })))).toEqual(["extra-statement"]);
    expect(rules(parseCheck(creature({ extra: "view(1);" })))).toEqual(["extra-statement"]);
    expect(rules(parseCheck(`"use strict";\n${creature()}`))).toEqual(["extra-statement"]);
    expect(rules(parseCheck(creature({ extra: "class Lab {}" })))).toEqual(["extra-statement"]);
  });

  it("reports each missing declaration at the end of the code", () => {
    const code = [META, VIEW].join("\n");
    const result = parseCheck(code);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((i) => [i.rule, i.message])).toEqual([
      ["missing-declaration", "setup is missing; add async function setup(alive)"],
      ["missing-declaration", "on is missing; add function on(action, state)"],
    ]);
    expect(result.issues[0]).toMatchObject({ line: 2, column: VIEW.length + 1 });
  });

  it("rejects a duplicate declaration", () => {
    expect(rules(parseCheck(creature({ extra: ON })))).toEqual(["duplicate-declaration"]);
  });

  it("rejects the wrong declaration form", () => {
    expect(rules(parseCheck(creature({ view: "const view = (state) => [];" })))).toEqual(["declaration-form"]);
    expect(rules(parseCheck(creature({ meta: 'let meta = { name: "a", mood: "cute" };' })))).toEqual(["declaration-form"]);
    expect(rules(parseCheck(creature({ meta: 'const meta = { name: "a", mood: "cute" }, x = 1;' })))).toEqual(["declaration-form", "extra-statement"]);
    expect(rules(parseCheck(creature({ setup: "function setup(alive) { return {}; }" })))).toEqual(["declaration-form"]);
    expect(rules(parseCheck(creature({ on: "function* on(action, state) { yield state; }" })))).toEqual(["declaration-form"]);
  });
});

describe("meta is an object literal with a string name and a valid mood (R19.3)", () => {
  const metaRules = (meta: string): ParseRule[] => rules(parseCheck(creature({ meta })));

  it("rejects non-literal, spread, computed, method, getter, shorthand and extra keys", () => {
    expect(metaRules("const meta = make();")).toEqual(["meta-shape"]);
    expect(metaRules('const meta = { ...base, name: "a", mood: "cute" };')).toEqual(["meta-shape"]);
    expect(metaRules('const meta = { ["name"]: "a", mood: "cute" };')).toEqual(["meta-shape", "meta-shape"]);
    expect(metaRules('const meta = { name() { return "a"; }, mood: "cute" };')).toEqual(["meta-shape"]);
    expect(metaRules('const meta = { get name() { return "a"; }, mood: "cute" };')).toEqual(["meta-shape"]);
    expect(metaRules('const meta = { name, mood: "cute" };')).toEqual(["meta-shape"]);
    expect(metaRules('const meta = { name: "a", mood: "cute", size: 3 };')).toEqual(["meta-shape"]);
    expect(metaRules('const meta = { name: "a", name: "b", mood: "cute" };')).toEqual(["meta-shape"]);
  });

  it("rejects a missing, empty or non-string name", () => {
    expect(metaRules('const meta = { mood: "cute" };')).toEqual(["meta-shape"]);
    expect(metaRules('const meta = { name: "  ", mood: "cute" };')).toEqual(["meta-shape"]);
    expect(metaRules('const meta = { name: 7, mood: "cute" };')).toEqual(["meta-shape"]);
    expect(metaRules('const meta = { name: `a${1}`, mood: "cute" };')).toEqual(["meta-shape"]);
  });

  it("rejects a missing or unknown mood, listing the valid moods", () => {
    expect(metaRules('const meta = { name: "a" };')).toEqual(["meta-shape"]);
    const result = parseCheck(creature({ meta: 'const meta = { name: "a", mood: "spooky" };' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0].message).toBe('meta.mood must be one of "cute", "ominous", "absurd"');
  });
});

describe("setup is the only async function (R19.4)", () => {
  it("rejects async view and on", () => {
    expect(rules(parseCheck(creature({ view: "async function view(state) { return []; }" })))).toEqual(["only-setup-async"]);
  });

  it("rejects nested async functions, arrows, methods and async generators anywhere", () => {
    const setup = 'async function setup(alive) { const f = async () => 1; const o = { async m() {} }; async function* g() {} return { a: await alive.fetch("A") }; }';
    const view = "function view(state) { return [async function () {}]; }";
    const result = parseCheck(creature({ setup, view }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((i) => [i.rule, i.message])).toEqual([
      ["only-setup-async", "function f must not be async; setup is the only async function"],
      ["only-setup-async", "method m must not be async; setup is the only async function"],
      ["only-setup-async", "function g must not be async; setup is the only async function"],
      ["only-setup-async", "an anonymous function must not be async; setup is the only async function"],
    ]);
  });
});

describe("forbidden globals and syntax get an early, located failure", () => {
  it("flags each forbidden global with its reason", () => {
    const view = 'function view(state) {\n  fetch("x");\n  return [globalThis.eval, setTimeout, document];\n}';
    const result = parseCheck(creature({ view }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((i) => [i.rule, i.line, i.column, i.message.split(" (")[0]])).toEqual([
      ["forbidden-global", 4, 3, "fetch is not allowed"],
      ["forbidden-global", 5, 11, "globalThis is not allowed"],
      ["forbidden-global", 5, 28, "setTimeout is not allowed"],
      ["forbidden-global", 5, 40, "document is not allowed"],
    ]);
    expect(result.issues[0].errorType).toBe("contract");
  });

  it("flags a shorthand property that reads a forbidden global", () => {
    expect(rules(parseCheck(creature({ view: "function view(state) { return [{ fetch }]; }" })))).toEqual(["forbidden-global"]);
  });

  it("flags import() and with", () => {
    expect(rules(parseCheck(creature({ view: 'function view(state) { import("x"); return []; }' })))).toEqual(["forbidden-syntax"]);
    expect(rules(parseCheck(creature({ view: "function view(state) { with (state) { return []; } }" })))).toEqual(["forbidden-syntax"]);
  });
});

describe("clock and randomness are warnings, not failures (R16.6)", () => {
  it("warns on Date, Math.random and Math['random'] but still accepts", () => {
    const view = 'function view(state) { return [Date.now(), Math.random(), Math["random"](), Math.floor(1)]; }';
    const result = parseCheck(creature({ view }));
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => w.message.split(" ")[0])).toEqual(["Date", "Math.random", "Math.random"]);
  });
});

describe("Parse_Check edge cases (task 4.14)", () => {
  /** The single issue of a failing check. */
  function onlyIssue(code: string) {
    const result = parseCheck(code);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("accepted");
    expect(result.issues).toHaveLength(1);
    return result.issues[0];
  }

  describe("a syntax error carries the parser's message, line and column (R18.4)", () => {
    it.each([
      ["an unterminated string", `${META}\nfunction view(state) {\n  return ["oops];\n}`, "Unterminated string constant", 3, 11],
      ["an unclosed brace at the end", `${META}\n${SETUP}\n${VIEW}\nfunction on(action, state) {\n  return state;`, "Unexpected token", 5, 16],
      // In a classic script `await` is an identifier, so acorn stops at the word after it.
      ["await outside an async function", `${META}\n${SETUP}\nfunction view(state) {\n  await state;\n  return [];\n}\n${ON}`, "Unexpected token", 4, 9],
      ["a reserved word as a name", `${META}\n${SETUP}\nfunction view(class) { return []; }\n${ON}`, "Unexpected keyword 'class'", 3, 15],
    ])("for %s", (_name, code, message, line, column) => {
      expect(onlyIssue(code)).toEqual({ rule: "syntax", errorType: "syntax", message, line, column });
    });

    it("counts lines across CRLF line endings", () => {
      const code = `${META}\r\nfunction view(state) {\r\n  return [;\r\n}`;
      expect(onlyIssue(code)).toMatchObject({ rule: "syntax", line: 3, column: 11 });
    });

    it("renders the syntax error as one located line", () => {
      const result = parseCheck(`${META}\nfunction view(state) {\n  return [;\n}`);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(describeParseFailure(result)).toBe("line 3, column 11: Unexpected token [syntax]");
    });

    it("reports only the syntax error, not contract rules the broken code would also break", () => {
      const code = `const meta = make();\nasync function view(state) { return [ }`;
      expect(rules(parseCheck(code))).toEqual(["syntax"]);
    });
  });

  describe("an extra top-level statement is named where it starts (R19.2)", () => {
    // A variable declaration is located at the name it declares.
    it.each([
      ["an if statement", "if (true) {}", 1],
      ["a for loop", "for (;;) {}", 1],
      ["a var", "var x = 1;", 5],
      ["a labelled statement", "lab: {}", 1],
      ["an assignment", "x = 1;", 1],
      ["a const arrow helper", "const helper = () => 1;", 7],
      ["a block", "{ }", 1],
    ])("rejects %s after the four declarations", (_name, extra, column) => {
      const issue = onlyIssue(creature({ extra }));
      expect(issue).toMatchObject({ rule: "extra-statement", errorType: "contract", line: 5, column });
    });

    it("names each extra statement, in order, with its line", () => {
      const result = parseCheck(`let a = 1;\n${creature({ extra: "if (a) {}" })}`);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.issues.map((i) => [i.rule, i.line, i.column])).toEqual([
        ["extra-statement", 1, 5],
        ["extra-statement", 6, 1],
      ]);
    });
  });

  describe("a second async function (R19.4)", () => {
    it("rejects a second top-level async function", () => {
      const result = parseCheck(creature({ extra: "async function load() { return 1; }" }));
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.issues.map((i) => [i.rule, i.line])).toEqual([
        ["extra-statement", 5],
        ["only-setup-async", 5],
      ]);
      expect(result.issues[1]?.message).toBe("function load must not be async; setup is the only async function");
    });

    it("rejects an async on, with its location", () => {
      const issue = onlyIssue(creature({ on: "async function on(action, state) { return state; }" }));
      expect(issue).toMatchObject({ rule: "only-setup-async", line: 4, column: 1 });
    });

    it("rejects an async function nested inside setup", () => {
      const setup = 'async function setup(alive) {\n  async function more() { return alive.fetch("B"); }\n  return { a: await alive.fetch("A"), b: await more() };\n}';
      const issue = onlyIssue(creature({ setup }));
      expect(issue).toMatchObject({ rule: "only-setup-async", line: 3, column: 3 });
    });
  });

  describe("a bad mood (R19.3)", () => {
    it.each([
      ["in the wrong case", '"Cute"'],
      ["with spaces", '" cute"'],
      ["empty", '""'],
      ["a number", "1"],
      ["a variable", "cute"],
      ["a template with a substitution", "`${'cute'}`"],
      ["a call", 'String("cute")'],
      ["null", "null"],
    ])("rejects a mood %s", (_name, mood) => {
      const issue = onlyIssue(creature({ meta: `const meta = { name: "Blob", mood: ${mood} };` }));
      expect(issue).toMatchObject({ rule: "meta-shape", errorType: "contract", line: 1 });
      expect(issue.message).toContain("meta.mood");
    });

    it("accepts each of the three moods", () => {
      for (const mood of ["cute", "ominous", "absurd"]) {
        expect(parseCheck(creature({ meta: `const meta = { name: "Blob", mood: "${mood}" };` }))).toMatchObject({ ok: true, meta: { name: "Blob", mood } });
      }
    });
  });

  describe("meta not an object literal (R19.3)", () => {
    it.each([
      ["an identifier", "const meta = base;"],
      ["a frozen literal", 'const meta = Object.freeze({ name: "a", mood: "cute" });'],
      ["an array", 'const meta = ["a", "cute"];'],
      ["a string", 'const meta = "a cute blob";'],
      ["a constructed object", "const meta = new Object();"],
      ["a conditional", 'const meta = true ? { name: "a", mood: "cute" } : {};'],
      ["a sequence", 'const meta = (0, { name: "a", mood: "cute" });'],
      ["a function", "const meta = () => ({});"],
    ])("rejects meta as %s", (_name, meta) => {
      const issue = onlyIssue(creature({ meta }));
      expect(issue).toMatchObject({ rule: "meta-shape", errorType: "contract", line: 1 });
    });

    it("rejects a meta with no initialiser as the wrong form with no literal", () => {
      expect(rules(parseCheck(creature({ meta: "let meta;" })))).toEqual(["declaration-form", "meta-shape"]);
    });
  });
});

describe("describeParseFailure", () => {
  it("renders one located line per issue", () => {
    const result = parseCheck(creature({ extra: "let x = 1;" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(describeParseFailure(result)).toBe(
      "line 5, column 5: top-level let x is not allowed; keep values inside setup, view or on and in the state [extra-statement]",
    );
  });
});
