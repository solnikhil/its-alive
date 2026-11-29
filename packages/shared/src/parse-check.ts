// Parse_Check (R18.3, R18.4, R19.2–R19.5, OD-1).
//
// Parses Creature_Code with acorn WITHOUT executing it and checks the
// top-level shape the Creature contract fixes (`.kiro/steering/creature-
// codegen.md`). It lives in shared code so the Phase 0 harness and the Page
// run the same check; the Page's `parse-check/` module re-exports it.
//
// Decisions (recorded in docs/kiro-log.md, task 4.13):
//
// - Script, not module, at ecmaVersion 2023. The Locked_Frame joins the
//   Harness source and the Creature_Code into ONE Blob script (R16.1), so the
//   code must be valid as a classic script. 2023 matches the repo's TS target
//   and is fully supported by current Chromium, Firefox and WebKit; newer
//   syntax is a syntax failure rather than a browser-dependent surprise.
//   Hashbangs, top-level `return`, top-level `await` and `import`/`export`
//   are rejected (a hashbang or an `export` would break the joined script).
// - Because the code shares one script scope with the Harness, the top level
//   may hold the four declarations only (R19.2). Empty statements (a stray
//   `;` after a function) are allowed: they declare and run nothing. A
//   "use strict" directive is a fifth statement and is rejected; strictness
//   belongs to the Harness.
// - `meta` must be `const meta = { name, mood }` with exactly those two
//   keys, each a static string (a string literal or a template literal with
//   no substitutions). No spread, computed key, method, getter or extra key,
//   so reading meta never runs creature code and the Bundle's name and mood
//   (R35.2) come straight from the source text.
// - `setup`, `view` and `on` must be plain function declarations; no
//   generators. `setup` is the only async function ANYWHERE in the code,
//   nested functions, arrows, methods and async generators included (R19.4).
//   Nested sync generators are allowed: they cannot escape the worker and
//   the contract does not forbid them. Parameter names are not checked; the
//   Harness calls by position.
// - Free references to the globals the Harness stubs as faults (R16.3,
//   R16.4: network, code generation, timers, the worker's global scope and
//   DOM), `import()` and `with` are rejected here so the repair prompt gets an
//   exact line and column before any Execution. The check is deliberately
//   incomplete (`(()=>{}).constructor`, `this` in sloppy functions): the
//   Harness stubs and the Frame_Policy remain the real boundary. A name is
//   only flagged when the code declares no binding of that name anywhere, so
//   a valid creature is never rejected for a local variable or a property
//   called `fetch`.
// - `Date`, `Math.random`, `performance` and `crypto` are NOT failures: the
//   Harness freezes the clock and seeds randomness (R16.6), so the runtime
//   allows them and rejecting them here would bury creatures that can pass
//   every ALIVE check. They are returned as warnings for the Phase 0 harness
//   and the repair prompt.
// - Every issue found is reported (not just the first), sorted by position,
//   with 1-based line and column. acorn's columns are 0-based; they are
//   converted so editors and the model agree. Messages are capped at
//   HARNESS_LIMITS.maxErrorMessageChars (R18.5, R22.2).
// - The check never throws: a parser crash (for example a stack overflow on
//   absurdly nested code) becomes a "syntax" failure.

import { getLineInfo, parse, type AnyNode, type Expression, type MemberExpression, type Options, type Pattern, type Program } from "acorn";

import { CREATURE_DECLARATIONS, HARNESS_LIMITS, MOODS, isMood, type CreatureName, type Mood } from "./creature-contract.ts";

/** The ECMAScript version Creature_Code is parsed at. */
export const PARSE_ECMA_VERSION = 2023;

/** The acorn options used for every Parse_Check. */
export const PARSE_OPTIONS: Readonly<Options> = Object.freeze({
  ecmaVersion: PARSE_ECMA_VERSION,
  sourceType: "script",
  allowHashBang: false,
  allowReturnOutsideFunction: false,
  allowAwaitOutsideFunction: false,
  allowImportExportEverywhere: false,
});

/** Every rule the Parse_Check can report, by id. */
export const PARSE_RULES = [
  "syntax", // the parser rejected the code (R18.4)
  "module-syntax", // import or export statements (the code is a classic script)
  "extra-statement", // a top-level statement other than the four declarations (R19.2)
  "duplicate-declaration", // one of the four names declared twice (R19.2)
  "missing-declaration", // one of the four names missing (R19.2)
  "declaration-form", // one of the four declared in the wrong form (R19.2)
  "meta-shape", // meta is not { name: string, mood } (R19.3)
  "only-setup-async", // an async function other than setup (R19.4)
  "forbidden-global", // a reference to a global the Harness stubs as a fault (R16.3, R16.4)
  "forbidden-syntax", // import() or a with statement (R16.3)
] as const;
export type ParseRule = (typeof PARSE_RULES)[number];

/** Warning rules: allowed by the runtime, discouraged by the prompt. */
export const PARSE_WARNING_RULES = ["clock-or-random"] as const;
export type ParseWarningRule = (typeof PARSE_WARNING_RULES)[number];

/**
 * Globals Creature_Code must not reference, by the reason the Harness
 * reports them (R16.3, R16.4). The Harness stubs are the real boundary; this
 * list only lets the Parse_Check say so early.
 */
export const FORBIDDEN_GLOBALS = {
  network: ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "SharedWorker", "BroadcastChannel", "navigator"],
  "code generation": ["eval", "Function"],
  timers: ["setTimeout", "setInterval", "requestAnimationFrame"],
  "the worker's global scope or the DOM": [
    "document",
    "window",
    "self",
    "globalThis",
    "location",
    "postMessage",
    "close",
    "addEventListener",
    "removeEventListener",
    "dispatchEvent",
    "onmessage",
    "onerror",
    "onunhandledrejection",
    "indexedDB",
    "caches",
    "localStorage",
    "sessionStorage",
  ],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** Globals that read the clock or randomness; warnings only (R16.6). */
export const CLOCK_OR_RANDOM_GLOBALS = ["Date", "performance", "crypto"] as const;

/** One broken rule, as plain data suitable for the repair prompt. */
export interface ParseIssue {
  readonly rule: ParseRule;
  /** The ERROR_TYPES value a Run reports for this issue (R25.4). */
  readonly errorType: "syntax" | "contract";
  readonly message: string;
  /** 1-based line in the Creature_Code. */
  readonly line: number;
  /** 1-based column (UTF-16 code units) in the Creature_Code. */
  readonly column: number;
}

/** A discouraged but runtime-allowed use, as plain data. */
export interface ParseWarning {
  readonly rule: ParseWarningRule;
  readonly message: string;
  readonly line: number;
  readonly column: number;
}

export interface ParseCheckSuccess {
  readonly ok: true;
  /** `meta` as written in the source; the only trusted name and mood. */
  readonly meta: { readonly name: string; readonly mood: Mood };
  readonly warnings: readonly ParseWarning[];
}

export interface ParseCheckFailure {
  readonly ok: false;
  /** Every broken rule, sorted by position; never empty. */
  readonly issues: readonly [ParseIssue, ...ParseIssue[]];
  readonly warnings: readonly ParseWarning[];
}

export type ParseCheckResult = ParseCheckSuccess | ParseCheckFailure;

// ---------------------------------------------------------------------------
// Public entry points

/**
 * Parses Creature_Code without executing it and checks the Creature
 * contract's top-level shape. Never throws.
 */
export function parseCheck(code: string): ParseCheckResult {
  const issues = new IssueList<ParseRule>(code);
  const warnings = new IssueList<ParseWarningRule>(code);

  let program: Program;
  try {
    program = parse(code, PARSE_OPTIONS);
  } catch (error) {
    reportParseError(code, error, issues);
    return finish(issues, warnings, undefined);
  }

  const topLevel = checkTopLevel(program, code, issues);
  const declared = collectDeclaredNames(program);
  checkBody(program, topLevel.setupNode, declared, issues, warnings);
  return finish(issues, warnings, topLevel.meta);
}

/**
 * Plain text for the repair prompt and the visitor's Tombstone: one line per
 * issue, "line L, column C: message [rule]".
 */
export function describeParseFailure(failure: ParseCheckFailure): string {
  return failure.issues.map((i) => `line ${i.line}, column ${i.column}: ${i.message} [${i.rule}]`).join("\n");
}

// ---------------------------------------------------------------------------
// Issue collection

interface Located<R extends string> {
  readonly rule: R;
  readonly message: string;
  readonly line: number;
  readonly column: number;
  readonly offset: number;
}

class IssueList<R extends string> {
  readonly items: Located<R>[] = [];
  readonly #seen = new Set<string>();
  readonly #code: string;

  constructor(code: string) {
    this.#code = code;
  }

  add(rule: R, offset: number, message: string): void {
    const key = `${rule}@${offset}@${message}`;
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    const clamped = Math.max(0, Math.min(offset, this.#code.length));
    const position = getLineInfo(this.#code, clamped);
    this.items.push({ rule, message: capMessage(message), line: position.line, column: position.column + 1, offset: clamped });
  }

  sorted(): Located<R>[] {
    return this.items.map((item, index) => ({ item, index })).sort((a, b) => a.item.offset - b.item.offset || a.index - b.index).map((e) => e.item);
  }
}

function capMessage(message: string): string {
  const max = HARNESS_LIMITS.maxErrorMessageChars;
  return message.length <= max ? message : `${message.slice(0, max - 1)}…`;
}

function finish(
  issues: IssueList<ParseRule>,
  warnings: IssueList<ParseWarningRule>,
  meta: { name: string; mood: Mood } | undefined,
): ParseCheckResult {
  const warningList: ParseWarning[] = warnings.sorted().map(({ rule, message, line, column }) => ({ rule, message, line, column }));
  const issueList: ParseIssue[] = issues.sorted().map(({ rule, message, line, column }) => ({
    rule,
    errorType: rule === "syntax" ? "syntax" : "contract",
    message,
    line,
    column,
  }));
  const [first, ...rest] = issueList;
  if (first !== undefined) return { ok: false, issues: [first, ...rest], warnings: warningList };
  if (meta === undefined) {
    // Unreachable: a missing or malformed meta always adds an issue. Kept so
    // the function stays total even if a future rule forgets to.
    return { ok: false, issues: [{ rule: "meta-shape", errorType: "contract", message: "meta could not be read", line: 1, column: 1 }], warnings: warningList };
  }
  return { ok: true, meta: { name: meta.name, mood: meta.mood }, warnings: warningList };
}

// ---------------------------------------------------------------------------
// Syntax errors (R18.4)

function reportParseError(code: string, error: unknown, issues: IssueList<ParseRule>): void {
  if (error instanceof SyntaxError) {
    const pos = (error as SyntaxError & { pos?: unknown }).pos;
    if (typeof pos === "number") {
      if (reportModuleSyntax(code, issues)) return;
      // acorn appends " (line:column)"; the position is reported separately.
      issues.add("syntax", pos, error.message.replace(/ \(\d+:\d+\)$/, ""));
      return;
    }
  }
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  issues.add("syntax", 0, `the code could not be parsed (${text})`);
}

/**
 * When the script parse fails, tries a module parse. If that succeeds and the
 * code has import or export statements, those are the real problem and get a
 * precise message instead of acorn's generic one.
 */
function reportModuleSyntax(code: string, issues: IssueList<ParseRule>): boolean {
  let program: Program;
  try {
    program = parse(code, { ...PARSE_OPTIONS, sourceType: "module" });
  } catch {
    return false;
  }
  let found = false;
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      issues.add("module-syntax", statement.start, "import statements are not allowed; the creature gets its data from alive.fetch");
      found = true;
    } else if (statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration" || statement.type === "ExportAllDeclaration") {
      issues.add("module-syntax", statement.start, "export statements are not allowed; declare meta, setup, view and on without export");
      found = true;
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Top level (R19.2, R19.3)

const DECLARATIONS = new Map<string, (typeof CREATURE_DECLARATIONS)[number]>(CREATURE_DECLARATIONS.map((d) => [d.name, d]));

function signature(name: CreatureName): string {
  const declaration = DECLARATIONS.get(name);
  if (declaration === undefined || declaration.kind === "const") return 'const meta = { name: "...", mood: "..." }';
  return `${declaration.async ? "async " : ""}function ${name}(${declaration.params.join(", ")})`;
}

function isCreatureFunctionName(name: string): name is Exclude<CreatureName, "meta"> {
  return name === "setup" || name === "view" || name === "on";
}

interface TopLevel {
  readonly setupNode: AnyNode | undefined;
  readonly meta: { name: string; mood: Mood } | undefined;
}

function checkTopLevel(program: Program, code: string, issues: IssueList<ParseRule>): TopLevel {
  const seen = new Set<CreatureName>();
  let setupNode: AnyNode | undefined;
  let meta: { name: string; mood: Mood } | undefined;

  const record = (name: CreatureName, node: AnyNode): boolean => {
    if (seen.has(name)) {
      issues.add("duplicate-declaration", node.start, `${name} is declared more than once; declare it exactly once`);
      return false;
    }
    seen.add(name);
    return true;
  };

  for (const statement of program.body) {
    switch (statement.type) {
      case "EmptyStatement":
        break;

      case "FunctionDeclaration": {
        const name = statement.id.name;
        if (!isCreatureFunctionName(name)) {
          issues.add("extra-statement", statement.start, `top-level function ${name} is not allowed; define helpers inside setup, view or on`);
          break;
        }
        const first = record(name, statement);
        if (statement.generator) {
          issues.add("declaration-form", statement.start, `${name} must not be a generator; write ${signature(name)}`);
        } else if (name === "setup" && !statement.async) {
          issues.add("declaration-form", statement.start, `setup must be async; write ${signature("setup")}`);
        }
        if (name === "setup" && first && statement.async && !statement.generator) setupNode = statement;
        break;
      }

      case "VariableDeclaration": {
        const [only, ...others] = statement.declarations;
        if (only !== undefined && others.length === 0 && only.id.type === "Identifier" && only.id.name === "meta") {
          if (statement.kind !== "const") {
            issues.add("declaration-form", statement.start, `meta must be declared with const; write ${signature("meta")}`);
          }
          if (record("meta", statement)) meta = checkMeta(only.init ?? null, only.start, issues);
          break;
        }
        for (const declarator of statement.declarations) {
          const names = patternNames(declarator.id);
          const creatureName = names.find((n): n is CreatureName => DECLARATIONS.has(n));
          if (creatureName === undefined) {
            issues.add("extra-statement", declarator.start, `top-level ${statement.kind} ${names.join(", ") || "binding"} is not allowed; keep values inside setup, view or on and in the state`);
          } else if (creatureName === "meta") {
            record("meta", declarator);
            issues.add("declaration-form", declarator.start, `meta must be declared on its own; write ${signature("meta")}`);
          } else {
            record(creatureName, declarator);
            issues.add("declaration-form", declarator.start, `${creatureName} must be a function declaration; write ${signature(creatureName)}`);
          }
        }
        break;
      }

      case "ExpressionStatement":
        if (statement.directive !== undefined) {
          issues.add("extra-statement", statement.start, `the "${statement.directive}" directive is not allowed; the top level holds only meta, setup, view and on`);
        } else {
          issues.add("extra-statement", statement.start, "top-level expressions are not allowed; the top level holds only meta, setup, view and on");
        }
        break;

      default:
        issues.add("extra-statement", statement.start, `a top-level ${describeNodeType(statement.type)} is not allowed; the top level holds only meta, setup, view and on`);
    }
  }

  for (const declaration of CREATURE_DECLARATIONS) {
    if (!seen.has(declaration.name)) {
      issues.add("missing-declaration", code.length, `${declaration.name} is missing; add ${signature(declaration.name)}`);
    }
  }

  return { setupNode, meta };
}

function describeNodeType(type: string): string {
  return type.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

const MOOD_LIST = MOODS.map((m) => `"${m}"`).join(", ");

function checkMeta(init: Expression | null, fallbackOffset: number, issues: IssueList<ParseRule>): { name: string; mood: Mood } | undefined {
  if (init?.type !== "ObjectExpression") {
    issues.add("meta-shape", init?.start ?? fallbackOffset, `meta must be an object literal; write ${signature("meta")}`);
    return undefined;
  }
  let name: string | undefined;
  let mood: Mood | undefined;
  let valid = true;
  const keys = new Set<string>();

  for (const property of init.properties) {
    if (property.type === "SpreadElement") {
      issues.add("meta-shape", property.start, "meta must not use spread; write name and mood directly");
      valid = false;
      continue;
    }
    const key = property.computed ? undefined : staticKey(property.key);
    if (key === undefined) {
      issues.add("meta-shape", property.start, "meta keys must be plain names; write name and mood directly");
      valid = false;
      continue;
    }
    if (key !== "name" && key !== "mood") {
      issues.add("meta-shape", property.start, `meta.${key} is not allowed; meta holds only name and mood`);
      valid = false;
      continue;
    }
    if (keys.has(key)) {
      issues.add("meta-shape", property.start, `meta.${key} is written more than once`);
      valid = false;
      continue;
    }
    keys.add(key);
    const value = property.kind === "init" && !property.method && !property.shorthand ? staticString(property.value) : undefined;
    if (key === "name") {
      if (value === undefined || value.trim() === "") {
        issues.add("meta-shape", property.start, "meta.name must be a non-empty string literal");
        valid = false;
      } else {
        name = value;
      }
    } else if (value === undefined || !isMood(value)) {
      issues.add("meta-shape", property.start, `meta.mood must be one of ${MOOD_LIST}`);
      valid = false;
    } else {
      mood = value;
    }
  }

  if (!keys.has("name")) {
    issues.add("meta-shape", init.start, "meta.name is missing; give the creature a name");
    valid = false;
  }
  if (!keys.has("mood")) {
    issues.add("meta-shape", init.start, `meta.mood is missing; use one of ${MOOD_LIST}`);
    valid = false;
  }
  return valid && name !== undefined && mood !== undefined ? { name, mood } : undefined;
}

function staticKey(node: AnyNode): string | undefined {
  if (node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return undefined;
}

function staticString(node: AnyNode): string | undefined {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    const cooked = node.quasis[0]?.value.cooked;
    return typeof cooked === "string" ? cooked : undefined;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Whole body (R19.4, R16.3, R16.4, R16.6)

const FORBIDDEN_REASON = new Map<string, string>(
  Object.entries(FORBIDDEN_GLOBALS).flatMap(([reason, names]) => names.map((name): [string, string] => [name, reason])),
);
const CLOCK_OR_RANDOM = new Set<string>(CLOCK_OR_RANDOM_GLOBALS);

function checkBody(
  program: Program,
  setupNode: AnyNode | undefined,
  declared: ReadonlySet<string>,
  issues: IssueList<ParseRule>,
  warnings: IssueList<ParseWarningRule>,
): void {
  for (const { node, parent, key } of walk(program)) {
    switch (node.type) {
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if (node.async && node !== setupNode) {
          const label = functionLabel(node, parent);
          issues.add("only-setup-async", node.start, `${label} must not be async; setup is the only async function`);
        }
        break;

      case "ImportExpression":
        issues.add("forbidden-syntax", node.start, "import() is not allowed; the creature gets its data from alive.fetch");
        break;

      case "WithStatement":
        issues.add("forbidden-syntax", node.start, "with statements are not allowed");
        break;

      case "Identifier": {
        if (!isReference(parent, key) || declared.has(node.name)) break;
        const reason = FORBIDDEN_REASON.get(node.name);
        if (reason !== undefined) {
          issues.add("forbidden-global", node.start, `${node.name} is not allowed (${reason}); creatures use only alive.fetch and plain JavaScript`);
        } else if (CLOCK_OR_RANDOM.has(node.name)) {
          warnings.add("clock-or-random", node.start, `${node.name} reads the clock or randomness; the lab freezes both, so it cannot change what is shown`);
        }
        break;
      }

      case "MemberExpression":
        if (node.object.type === "Identifier" && node.object.name === "Math" && !declared.has("Math") && memberName(node) === "random") {
          warnings.add("clock-or-random", node.start, "Math.random reads randomness; the lab seeds it, so it cannot change what is shown");
        }
        break;

      default:
        break;
    }
  }
}

function functionLabel(node: AnyNode, parent: AnyNode | null): string {
  if ((node.type === "FunctionDeclaration" || node.type === "FunctionExpression") && node.id) return `function ${node.id.name}`;
  if (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier") return `function ${parent.id.name}`;
  if ((parent?.type === "Property" || parent?.type === "MethodDefinition") && !parent.computed) {
    const name = staticKey(parent.key);
    if (name !== undefined) return `method ${name}`;
  }
  return node.type === "ArrowFunctionExpression" ? "an arrow function" : "an anonymous function";
}

function memberName(node: MemberExpression): string | undefined {
  if (!node.computed) return node.property.type === "Identifier" ? node.property.name : undefined;
  return node.property.type === "Literal" && typeof node.property.value === "string" ? node.property.value : undefined;
}

/**
 * Whether an Identifier at `parent[key]` reads a variable (as opposed to
 * naming a property, a method, a label or a meta property). Binding
 * positions count as references here; callers skip every name the code
 * declares anywhere, so a binding of a forbidden name is never reported.
 */
function isReference(parent: AnyNode | null, key: string): boolean {
  if (parent === null) return true;
  switch (parent.type) {
    case "MemberExpression":
      return key !== "property" || parent.computed;
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
      return key !== "key" || parent.computed;
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return key !== "label";
    case "MetaProperty":
      return false;
    default:
      return true;
  }
}

/** Every name the code binds anywhere: variables, functions, params, catch params, classes. */
function collectDeclaredNames(program: Program): Set<string> {
  const names = new Set<string>();
  const addAll = (pattern: Pattern): void => {
    for (const name of patternNames(pattern)) names.add(name);
  };
  for (const { node } of walk(program)) {
    switch (node.type) {
      case "VariableDeclarator":
        addAll(node.id);
        break;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if (node.type !== "ArrowFunctionExpression" && node.id) names.add(node.id.name);
        for (const param of node.params) addAll(param);
        break;
      case "CatchClause":
        if (node.param) addAll(node.param);
        break;
      case "ClassDeclaration":
      case "ClassExpression":
        if (node.id) names.add(node.id.name);
        break;
      default:
        break;
    }
  }
  return names;
}

/** The identifiers a binding pattern declares, iteratively. */
function patternNames(root: Pattern): string[] {
  const names: string[] = [];
  const stack: AnyNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    switch (node.type) {
      case "Identifier":
        names.push(node.name);
        break;
      case "ObjectPattern":
        for (const property of node.properties) stack.push(property.type === "RestElement" ? property.argument : property.value);
        break;
      case "ArrayPattern":
        for (const element of node.elements) if (element) stack.push(element);
        break;
      case "AssignmentPattern":
        stack.push(node.left);
        break;
      case "RestElement":
        stack.push(node.argument);
        break;
      default:
        break;
    }
  }
  return names.reverse();
}

// ---------------------------------------------------------------------------
// AST walk

interface Visit {
  readonly node: AnyNode;
  readonly parent: AnyNode | null;
  readonly key: string;
}

const NON_CHILD_KEYS = new Set(["type", "start", "end", "loc", "range"]);

function isNode(value: unknown): value is AnyNode {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}

/**
 * Visits every node in source order with its parent and the parent's key.
 * Iterative, so nesting depth cannot overflow the stack.
 */
function* walk(root: AnyNode): Generator<Visit> {
  const stack: Visit[] = [{ node: root, parent: null, key: "" }];
  for (let visit = stack.pop(); visit !== undefined; visit = stack.pop()) {
    yield visit;
    const children: Visit[] = [];
    for (const [key, value] of Object.entries(visit.node)) {
      if (NON_CHILD_KEYS.has(key)) continue;
      if (Array.isArray(value)) {
        for (const item of value as unknown[]) if (isNode(item)) children.push({ node: item, parent: visit.node, key });
      } else if (isNode(value)) {
        children.push({ node: value, parent: visit.node, key });
      }
    }
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child !== undefined) stack.push(child);
    }
  }
}
