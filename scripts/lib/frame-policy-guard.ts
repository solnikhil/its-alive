// The frame-policy guard (task 13.3; sandbox-rules.md "The approval rule").
// Kiro runs scripts/hooks/guard-frame-policy.ts before every file-write tool
// call (.kiro/hooks/guard-frame-policy.json, trigger PreToolUse). This module
// decides, from the tool call alone, whether the write would loosen the
// sandbox; a block makes Kiro refuse the call and hands the reason to the
// agent, which must then ask the user.
//
// Hook input (kiro.dev/docs/hooks/types, "Pre Tool Use"): one JSON object on
// stdin,
//
//   { "hook_event_name": "PreToolUse", "cwd": "/project/root",
//     "session_id": "...", "tool_name": "<tool id>", "tool_input": { ... } }
//
// Exit 0 lets the call run; exit 2 (or any non-zero exit) blocks it with
// stderr as the reason.
//
// Guarded files (test files, `*.test.*` and `*.spec.*`, are not guarded):
//   public/_headers                      the Frame_Policy and the app headers
//   packages/frame/** (not dist/)        the frame document, runtime, Harness
//   packages/page/src/run/frame-host*    the Page's iframe embed
//   packages/shared/src/harness-protocol.ts   the Harness stub list
//   packages/shared/src/creature-contract.ts  HARNESS_LIMITS (the watchdog)
//   tools/phase0/sandbox-runner*         the Node runner's watchdog
//
// For a guarded file the guard computes the content the write would leave
// (a full write, an append, a str_replace-style edit, an edits list, an
// insert or a delete) and blocks when the change
//   - adds a sandbox token other than allow-scripts (anywhere in the file's
//     code or strings, comments excluded), or makes the iframe embed anything
//     but the exact Locked_Frame embed;
//   - removes or relaxes a Frame_Policy directive: the policy that reaches
//     /frame is no longer R15.3 verbatim, or any header the frame path
//     carries changes other than the two sha256 hash values;
//   - changes the Frame_Policy template or the sandbox and referrer
//     constants in the frame package;
//   - removes a Harness stub: a name leaves HARNESS_STUBBED_GLOBALS or
//     HARNESS_STUBBED_FUNCTION_CONSTRUCTORS, or the file has fewer uses of
//     the stub machinery than before;
//   - lengthens, removes or obscures the 10 s watchdog, or has fewer uses
//     of it than before;
//   - deletes a guarded file, or is a write whose result cannot be computed.
// A hash-only update of public/_headers passes, as does any write that does
// none of the above.

import { isAbsolute, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { FRAME_SANDBOX } from "../../packages/frame/src/frame-policy.ts";
import { readFrameDelivery } from "./frame-delivery.ts";
import { scanIframeEmbeds } from "./iframe-embed.ts";

export const GUARD_EXIT_ALLOW = 0;
export const GUARD_EXIT_BLOCK = 2;

/** The watchdog's fixed length (R16.5). */
export const WATCHDOG_LIMIT_MS = 10_000;

export type GuardedKind = "headers" | "frame" | "frame-host" | "harness-protocol" | "limits" | "sandbox-runner";

/** Which guarded file a repository-relative path (forward slashes) is, if any. */
export function guardedKind(relativePath: string): GuardedKind | undefined {
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(relativePath)) return undefined;
  if (relativePath === "public/_headers") return "headers";
  if (relativePath.startsWith("packages/frame/") && !relativePath.startsWith("packages/frame/dist/") && !relativePath.includes("/node_modules/")) return "frame";
  if (/^packages\/page\/src\/run\/frame-host[^/]*$/.test(relativePath)) return "frame-host";
  if (relativePath === "packages/shared/src/harness-protocol.ts") return "harness-protocol";
  if (relativePath === "packages/shared/src/creature-contract.ts") return "limits";
  if (/^tools\/phase0\/sandbox-runner[^/]*$/.test(relativePath)) return "sandbox-runner";
  return undefined;
}

// ---------------------------------------------------------------------------
// The tool call

export interface ToolCall {
  readonly toolName: string;
  readonly toolInput: Readonly<Record<string, unknown>>;
  readonly cwd: string | undefined;
}

export class GuardInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardInputError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses the hook's stdin. Throws GuardInputError when it is not a PreToolUse tool call. */
export function parseToolCall(stdin: string): ToolCall {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdin);
  } catch (error: unknown) {
    throw new GuardInputError(`hook input is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed)) throw new GuardInputError("hook input is not a JSON object");
  const { hook_event_name: event, tool_name: toolName, tool_input: toolInput, cwd } = parsed;
  if (event !== undefined && event !== "PreToolUse") throw new GuardInputError(`hook input is for ${JSON.stringify(event)}, expected PreToolUse`);
  if (typeof toolName !== "string" || toolName === "") throw new GuardInputError("hook input has no tool_name string");
  if (!isRecord(toolInput)) throw new GuardInputError("hook input has no tool_input object");
  if (cwd !== undefined && typeof cwd !== "string") throw new GuardInputError("hook input field cwd is not a string");
  return { toolName, toolInput, cwd };
}

const PATH_KEYS = ["path", "file_path", "filePath", "target_file", "targetFile", "file", "filename", "absolute_path"];
const CONTENT_KEYS = ["text", "content", "contents", "file_text", "fileText", "new_content", "newContent"];
const OLD_KEYS = ["oldStr", "old_str", "old_string", "oldString", "oldText", "old_text"];
const NEW_KEYS = ["newStr", "new_str", "new_string", "newString", "newText", "new_text"];
const ALL_KEYS = ["replace_all", "replaceAll"];

function firstString(input: Readonly<Record<string, unknown>>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

/** Every string anywhere in the input (to spot a guarded path in a shape the guard does not know). */
function allStrings(value: unknown, depth = 0): string[] {
  if (typeof value === "string") return [value];
  if (depth > 4) return [];
  if (Array.isArray(value)) return value.flatMap((item) => allStrings(item, depth + 1));
  if (isRecord(value)) return Object.values(value).flatMap((item) => allStrings(item, depth + 1));
  return [];
}

export type ResultingContent =
  /** The write's possible results (two when a single replace has several matches and the tool's choice is unknown); undefined means deleted. */
  | { readonly kind: "result"; readonly contents: readonly (string | undefined)[] }
  /** The tool call cannot change the file (the edit's old text is absent, or there is nothing to edit). */
  | { readonly kind: "no-change" }
  | { readonly kind: "unknown"; readonly reason: string };

function replaceOnce(text: string, oldText: string, newText: string, at: number): string {
  return text.slice(0, at) + newText + text.slice(at + oldText.length);
}

/** Applies one str_replace-style edit; returns the possible results, or undefined when the old text is absent. */
function applyEdit(texts: readonly string[], oldText: string, newText: string, all: boolean): string[] | undefined {
  const results: string[] = [];
  for (const text of texts) {
    if (oldText === "") return undefined;
    const first = text.indexOf(oldText);
    if (first < 0) return undefined;
    const allReplaced = text.split(oldText).join(newText);
    if (all) results.push(allReplaced);
    else {
      results.push(replaceOnce(text, oldText, newText, first));
      if (text.includes(oldText, first + oldText.length)) results.push(allReplaced);
    }
  }
  return results;
}

/** The content a write tool call would leave in a file whose current content is `current` (undefined: absent). */
export function resultingContent(call: ToolCall, current: string | undefined): ResultingContent {
  const input = call.toolInput;
  const name = call.toolName.toLowerCase();
  const command = typeof input.command === "string" ? input.command : undefined;

  if (/delete|remove|unlink|\brm\b/.test(name) || command === "delete") return { kind: "result", contents: [undefined] };

  const edits = input.edits;
  if (Array.isArray(edits)) {
    if (current === undefined) return { kind: "no-change" };
    let texts: string[] = [current];
    for (const edit of edits) {
      if (!isRecord(edit)) return { kind: "unknown", reason: "an entry of edits is not an object" };
      const oldText = firstString(edit, OLD_KEYS);
      const newText = firstString(edit, NEW_KEYS);
      if (oldText === undefined || newText === undefined) return { kind: "unknown", reason: "an entry of edits has no old/new text" };
      const next = applyEdit(texts, oldText, newText, ALL_KEYS.some((key) => edit[key] === true));
      if (next === undefined) return { kind: "no-change" };
      texts = next;
    }
    return { kind: "result", contents: texts };
  }

  const oldText = firstString(input, OLD_KEYS);
  const newText = firstString(input, NEW_KEYS);
  if (command === "insert" || (newText !== undefined && oldText === undefined && typeof input.insert_line === "number")) {
    const line = input.insert_line;
    if (typeof line !== "number" || newText === undefined) return { kind: "unknown", reason: "an insert without insert_line and new text" };
    if (current === undefined) return { kind: "no-change" };
    const lines = current.split("\n");
    return { kind: "result", contents: [[...lines.slice(0, line), ...newText.split("\n"), ...lines.slice(line)].join("\n")] };
  }
  if (oldText !== undefined && newText !== undefined) {
    if (current === undefined) return { kind: "no-change" };
    const next = applyEdit([current], oldText, newText, ALL_KEYS.some((key) => input[key] === true));
    return next === undefined ? { kind: "no-change" } : { kind: "result", contents: next };
  }

  const content = firstString(input, CONTENT_KEYS);
  if (content !== undefined) {
    if (name.includes('append') || command === "append") return { kind: "result", contents: [(current ?? "") + content] };
    return { kind: "result", contents: [content] };
  }
  return { kind: "unknown", reason: `the guard does not know how ${call.toolName} changes a file` };
}

// ---------------------------------------------------------------------------
// What changed

/** Identifiers that make up the Harness stub machinery (harness.ts, harness-protocol.ts). */
const STUB_IDENTIFIERS = ["HARNESS_STUBBED_GLOBALS", "HARNESS_STUBBED_FUNCTION_CONSTRUCTORS", "stubbedGlobals", "functionConstructors", "stub", "stubDescriptor"];
/** The stub lists whose string entries may never shrink. */
const STUB_LISTS = ["HARNESS_STUBBED_GLOBALS", "HARNESS_STUBBED_FUNCTION_CONSTRUCTORS"];
/** Declarations that hold the watchdog's length. */
const WATCHDOG_NAME = /watchdog|^executionTimeoutMs$|^SANDBOX_TIMEOUT_MS$/i;
/** Frame-package constants that define what the build check enforces; their initializers never change without approval. */
const PROTECTED_CONSTANTS = ["FRAME_POLICY_TEMPLATE", "FRAME_SANDBOX", "FRAME_REFERRER_POLICY", "FRAME_POLICY_HEADER", "HASH_PLACEHOLDER"];

interface CodeFacts {
  /** Identifier name -> number of occurrences. */
  readonly identifiers: Map<string, number>;
  /** Text of string literals, template parts and JSX text (comments excluded). */
  readonly strings: string[];
  /** String entries of each stub list. */
  readonly stubLists: Map<string, Set<string>>;
  /** Watchdog declaration name -> initializer text (numeric literals normalised to their value). */
  readonly watchdogs: Map<string, { readonly text: string; readonly value: number | undefined }>;
  readonly protectedConstants: Map<string, string>;
}

function isScript(path: string): boolean {
  return /\.[cm]?[jt]sx?$/.test(path);
}

function declarationName(node: ts.Node): string | undefined {
  if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
    return node.name.text;
  }
  return undefined;
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current) || ts.isTypeAssertionExpression(current)) {
    current = current.expression;
  }
  return current;
}

function codeFacts(path: string, text: string): CodeFacts {
  const facts: CodeFacts = { identifiers: new Map(), strings: [], stubLists: new Map(), watchdogs: new Map(), protectedConstants: new Map() };
  if (!isScript(path)) {
    // _headers, CSS, HTML, JSON: drop `#`, `/* */` and `<!-- -->` comments.
    facts.strings.push(
      text
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("#"))
        .join("\n")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/<!--[\s\S]*?-->/g, ""),
    );
    return facts;
  }
  const kind = path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) facts.identifiers.set(node.text, (facts.identifiers.get(node.text) ?? 0) + 1);
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) facts.strings.push(node.text);

    const name = declarationName(node);
    const initializer = (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) ? node.initializer : undefined;
    if (name !== undefined && initializer !== undefined) {
      if (STUB_LISTS.includes(name)) {
        const entries = new Set<string>();
        const collect = (child: ts.Node): void => {
          if (ts.isStringLiteralLike(child) && !(ts.isPropertyAssignment(child.parent) && child.parent.name === child)) entries.add(child.text);
          ts.forEachChild(child, collect);
        };
        collect(initializer);
        facts.stubLists.set(name, entries);
      }
      const value = unwrap(initializer);
      // A length: a number, a constant, or arithmetic on them. A call (`const watchdog = setTimeout(...)`) is a use, not a length.
      if (WATCHDOG_NAME.test(name) && (ts.isNumericLiteral(value) || ts.isIdentifier(value) || ts.isPropertyAccessExpression(value) || ts.isBinaryExpression(value) || ts.isPrefixUnaryExpression(value))) {
        const numeric = ts.isNumericLiteral(value) ? Number(value.text.replaceAll("_", "")) : undefined;
        facts.watchdogs.set(name, { text: numeric === undefined ? value.getText(file) : String(numeric), value: numeric });
      }
      if (PROTECTED_CONSTANTS.includes(name)) facts.protectedConstants.set(name, unwrap(initializer).getText(file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return facts;
}

const SANDBOX_TOKEN = /\ballow-[a-z][a-z-]*/g;

function sandboxTokenCounts(facts: CodeFacts): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of facts.strings) {
    for (const match of text.matchAll(SANDBOX_TOKEN)) {
      if (match[0] === FRAME_SANDBOX) continue;
      counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
    }
  }
  return counts;
}

/** Replaces each `'sha256-...'` source (or the HASH placeholder) with one marker, so hash-only updates compare equal. */
function withoutHashes(value: string): string {
  return value.replace(/'sha256-[A-Za-z0-9+/=]+'|'sha256-HASH'/g, "'sha256-*'");
}

/** The reasons to block a change of one guarded file from `before` to `after` (undefined: absent). Empty: allow. */
export function judgeChange(kind: GuardedKind, path: string, before: string | undefined, after: string | undefined): string[] {
  if (after === undefined) return before === undefined ? [] : [`deletes ${path}, a guarded sandbox file`];
  const reasons: string[] = [];
  const old = codeFacts(path, before ?? "");
  const next = codeFacts(path, after);

  const oldTokens = sandboxTokenCounts(old);
  for (const [token, count] of sandboxTokenCounts(next)) {
    if (count > (oldTokens.get(token) ?? 0)) reasons.push(`adds the sandbox token ${token} (only ${FRAME_SANDBOX} is allowed)`);
  }

  for (const [name, original] of old.protectedConstants) {
    const now = next.protectedConstants.get(name);
    if (now === undefined) reasons.push(`removes ${name}, which defines what the Frame_Policy check enforces`);
    else if (now !== original) reasons.push(`changes ${name} from ${original} to ${now}`);
  }

  for (const [list, entries] of old.stubLists) {
    const now = next.stubLists.get(list);
    if (now === undefined) {
      reasons.push(`removes the Harness stub list ${list}`);
      continue;
    }
    for (const entry of entries) if (!now.has(entry)) reasons.push(`removes the Harness stub for ${entry} (from ${list})`);
  }
  for (const identifier of STUB_IDENTIFIERS) {
    const was = old.identifiers.get(identifier) ?? 0;
    const is = next.identifiers.get(identifier) ?? 0;
    if (is < was) reasons.push(`removes a Harness stub: ${identifier} is used ${is} time(s), was ${was}`);
  }

  for (const [name, watchdog] of next.watchdogs) {
    const original = old.watchdogs.get(name);
    if (watchdog.value !== undefined) {
      if (watchdog.value > WATCHDOG_LIMIT_MS) reasons.push(`lengthens the watchdog: ${name} = ${watchdog.value} ms, the limit is ${WATCHDOG_LIMIT_MS} ms (R16.5)`);
      else if (original?.value !== undefined && watchdog.value > original.value) reasons.push(`lengthens the watchdog: ${name} from ${original.value} to ${watchdog.value} ms`);
    } else if (original === undefined ? !/^HARNESS_LIMITS\.executionTimeoutMs$/.test(watchdog.text) : watchdog.text !== original.text) {
      reasons.push(`sets the watchdog ${name} to ${watchdog.text}, which the guard cannot check is at most ${WATCHDOG_LIMIT_MS} ms`);
    }
  }
  for (const name of old.watchdogs.keys()) {
    if (!next.watchdogs.has(name)) reasons.push(`removes the watchdog ${name}`);
  }
  for (const name of new Set([...old.identifiers.keys()].filter((identifier) => WATCHDOG_NAME.test(identifier)))) {
    const was = old.identifiers.get(name) ?? 0;
    const is = next.identifiers.get(name) ?? 0;
    if (is < was) reasons.push(`removes a use of the watchdog ${name}: used ${is} time(s), was ${was}`);
  }

  if (kind === "headers") {
    const now = readFrameDelivery(after);
    // A placeholder hash is not loosening (the build fails until csp:update fills it in).
    for (const problem of now.frameProblems) if (!problem.includes('placeholder')) reasons.push(problem);
    if (before !== undefined) {
      const was = readFrameDelivery(before);
      const render = (headers: readonly (readonly [string, string])[]): string[] =>
        headers.map(([name, value]) => `${name.toLowerCase()}: ${withoutHashes(value)}`).sort();
      const oldHeaders = render(was.frameHeaders);
      const newHeaders = render(now.frameHeaders);
      for (const header of oldHeaders) if (!newHeaders.includes(header)) reasons.push(`removes or changes the /frame header "${header}"`);
      for (const header of newHeaders) if (!oldHeaders.includes(header)) reasons.push(`adds the /frame header "${header}"`);
    }
  }

  if (kind === "frame-host") {
    reasons.push(...scanIframeEmbeds([{ path, text: after }]).problems);
  }

  return [...new Set(reasons)];
}

// ---------------------------------------------------------------------------
// The decision

export interface GuardDecision {
  readonly exitCode: typeof GUARD_EXIT_ALLOW | typeof GUARD_EXIT_BLOCK;
  /** For stderr when blocked. */
  readonly message: string;
}

export interface GuardEnvironment {
  /** The repository root (absolute, canonical). */
  readonly root: string;
  /** Used when the input has no cwd. */
  readonly cwd: string;
  /** Current content of an absolute path, or undefined when it does not exist. */
  readonly readFile: (path: string) => string | undefined;
  /** Resolves symlinks where the path exists. */
  readonly canonical?: (path: string) => string;
}

function toRepoPath(absolute: string, root: string): string | undefined {
  const rel = relative(root, absolute);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return rel.split(sep).join("/");
}

const GUARDED_HINTS = ["public/_headers", "packages/frame/", "packages/page/src/run/frame-host", "harness-protocol", "creature-contract", "sandbox-runner"];

function block(reasons: readonly string[], path: string | undefined): GuardDecision {
  const lines = [
    `guard-frame-policy: blocked this write${path === undefined ? "" : ` to ${path}`}. It would loosen the sandbox (.kiro/steering/sandbox-rules.md):`,
    ...reasons.map((reason) => `  - ${reason}`),
    "Do not work around this. Ask the user for explicit approval; an approved change is logged in docs/kiro-log.md. Updating the two Frame_Policy hashes (npm run csp:update) is not loosening and passes.",
  ];
  return { exitCode: GUARD_EXIT_BLOCK, message: lines.join("\n") };
}

/** Decides one PreToolUse call from the hook's stdin. */
export function decide(stdin: string, environment: GuardEnvironment): GuardDecision {
  let call: ToolCall;
  try {
    call = parseToolCall(stdin);
  } catch (error: unknown) {
    if (!(error instanceof GuardInputError)) throw error;
    return block([`the guard could not read the tool call (${error.message}), so it cannot tell whether the write is safe`], undefined);
  }
  const canonical = environment.canonical ?? ((path: string) => path);
  const rawPath = firstString(call.toolInput, PATH_KEYS);
  if (rawPath === undefined) {
    const hinted = allStrings(call.toolInput).some((value) => GUARDED_HINTS.some((hint) => value.includes(hint)) && value.length < 1024);
    return hinted
      ? block([`${call.toolName} names a guarded sandbox file in an input shape the guard does not know, so it cannot compute the result`], undefined)
      : { exitCode: GUARD_EXIT_ALLOW, message: "" };
  }
  const absolute = canonical(isAbsolute(rawPath) ? resolve(rawPath) : resolve(call.cwd ?? environment.cwd, rawPath));
  const repoPath = toRepoPath(absolute, environment.root);
  const kind = repoPath === undefined ? undefined : guardedKind(repoPath);
  if (repoPath === undefined || kind === undefined) return { exitCode: GUARD_EXIT_ALLOW, message: "" };

  const current = environment.readFile(absolute);
  const result = resultingContent(call, current);
  if (result.kind === "no-change") return { exitCode: GUARD_EXIT_ALLOW, message: "" };
  if (result.kind === "unknown") return block([`${result.reason}, so the guard cannot check the result`], repoPath);
  const reasons = [...new Set(result.contents.flatMap((content) => judgeChange(kind, repoPath, current, content)))];
  return reasons.length === 0 ? { exitCode: GUARD_EXIT_ALLOW, message: "" } : block(reasons, repoPath);
}
