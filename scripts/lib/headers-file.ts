// Cloudflare static-assets `_headers` files: parsing, URL matching and
// applying rules to a response, the way Cloudflare's assets service does it.
// The behaviour follows the documentation
// (developers.cloudflare.com/workers/static-assets/headers/) and, where the
// documentation is silent, Cloudflare's own implementation as shipped in
// Wrangler's Miniflare (workers-shared `utils/configuration/parseHeaders.ts`
// and `asset-worker/src/utils/{rules-engine,headers}.ts`):
//
// Parsing
// - Lines are trimmed. Blank lines and `#` lines are ignored; a line longer
//   than 2,000 characters is ignored.
// - A line that starts with `/` or `<scheme>://` is a URL pattern and opens a
//   rule (indentation does not matter). At most 100 rules; a pattern may
//   hold one `*` splat.
// - `Name: value` sets a header (the name is case-insensitive; a second line
//   with the same name in one rule is joined with ", "). `! Name` detaches.
// - A rule with no lines is invalid, as is a line with no colon, a name with
//   a space or an empty value. Two rules with the same pattern: the later
//   one's headers replace the earlier one's, at the earlier one's position.
//
// Applying, for one request
// - A pattern matches the pathname; an `https://` pattern matches
//   `https://<hostname><pathname>` (port and query ignored). `*` matches
//   anything (greedy), `:name` one path segment or one host label.
// - Every matching rule applies in file order. Within a rule its detaches
//   run first: each removes the header, whoever set it. Then its headers are
//   set: a header no earlier rule set replaces the platform's default (or is
//   added); one an earlier rule set is appended, so it reads back as the two
//   values joined with ", ".
// - `:splat` and placeholder names in a value are replaced by what matched.
// - The rules apply to every response of the assets service: assets, the
//   single-page-app fallback, redirects and 405s.
//
// Used by the build-time CSP check, `csp:update`, the frame-policy guard
// hook and the Node assets binding the smoke test serves the built Page
// through. Pure: no file system access.

export const MAX_HEADER_RULES = 100;
export const MAX_LINE_CHARS = 2_000;

export type HeaderEntry =
  | { readonly kind: "set"; readonly name: string; readonly value: string; readonly line: number }
  | { readonly kind: "detach"; readonly name: string; readonly line: number };

export interface HeaderRule {
  readonly pattern: string;
  readonly line: number;
  /** In file order. */
  readonly entries: readonly HeaderEntry[];
}

export interface HeadersFile {
  readonly rules: readonly HeaderRule[];
  /** Lines Cloudflare rejects or ignores, with their 1-based line numbers. */
  readonly problems: readonly string[];
}

const LINE_IS_A_PATH = /^([^\s]+:\/\/|\/)/;
const DETACH = "! ";

export function parseHeadersFile(text: string): HeadersFile {
  const rules: { pattern: string; line: number; entries: HeaderEntry[] }[] = [];
  const problems: string[] = [];
  let rule: { pattern: string; line: number; entries: HeaderEntry[] } | undefined;
  let skipping = false;

  const close = (): void => {
    if (rule === undefined) return;
    if (rule.entries.length === 0) problems.push(`line ${rule.line}: rule ${rule.pattern} has no headers`);
    else {
      const earlier = rules.find((candidate) => candidate.pattern === rule?.pattern);
      if (earlier === undefined) rules.push(rule);
      else {
        problems.push(`line ${rule.line}: a second rule for ${rule.pattern} (line ${earlier.line}); Cloudflare keeps only this one's headers`);
        earlier.entries = rule.entries;
      }
    }
    rule = undefined;
  };

  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = index + 1;
    const trimmed = (lines[index] ?? "").trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (trimmed.length > MAX_LINE_CHARS) {
      problems.push(`line ${line}: longer than ${MAX_LINE_CHARS} characters, ignored`);
      continue;
    }

    if (LINE_IS_A_PATH.test(trimmed)) {
      close();
      skipping = false;
      if (rules.length >= MAX_HEADER_RULES) {
        problems.push(`line ${line}: more than ${MAX_HEADER_RULES} rules; Cloudflare ignores the rest of the file`);
        break;
      }
      if (!trimmed.startsWith("/") && !trimmed.startsWith("https://")) {
        problems.push(`line ${line}: pattern ${trimmed} is neither a path nor an https URL`);
        skipping = true;
        continue;
      }
      if (trimmed.split("*").length - 1 > 1) {
        problems.push(`line ${line}: pattern ${trimmed} has more than one splat`);
        skipping = true;
        continue;
      }
      rule = { pattern: trimmed, line, entries: [] };
      continue;
    }
    if (skipping) continue;

    const colon = trimmed.indexOf(":");
    if (colon < 0) {
      if (rule !== undefined && trimmed.startsWith(DETACH)) rule.entries.push({ kind: "detach", name: trimmed.slice(DETACH.length).trim(), line });
      else problems.push(rule === undefined ? `line ${line}: header outside any rule` : `line ${line}: expected "Name: value" or "! Name", found ${trimmed}`);
      continue;
    }
    const name = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1).trim();
    if (name === "" || name.includes(" ")) problems.push(`line ${line}: "${name}" is not a header name`);
    else if (value === "") problems.push(`line ${line}: header ${name} has no value`);
    else if (rule === undefined) problems.push(`line ${line}: header outside any rule`);
    else rule.entries.push({ kind: "set", name, value, line });
  }
  close();
  return { rules, problems };
}

export interface RequestTarget {
  /** The request's hostname (a port is ignored). */
  readonly host: string;
  readonly pathname: string;
}

const ESCAPE = /[-/\\^$*+?.()|[\]{}]/g;
const HOST_PLACEHOLDER = /(?<=^https:\\\/\\\/[^/]*?):([A-Za-z]\w*)(?=\\)/g;
const PLACEHOLDER = /:([A-Za-z]\w*)/g;

/** The pattern as Cloudflare compiles it (rules-engine `generateRuleRegExp`). */
function patternRegExp(pattern: string): RegExp {
  let source = pattern
    .split("*")
    .map((part) => part.replace(ESCAPE, "\\$&"))
    .join("(?<splat>.*)");
  for (const match of [...source.matchAll(HOST_PLACEHOLDER)]) source = source.split(match[0]).join(`(?<${match[1] ?? ""}>[^/.]+)`);
  for (const match of [...source.matchAll(PLACEHOLDER)]) source = source.split(match[0]).join(`(?<${match[1] ?? ""}>[^/]+)`);
  return new RegExp(`^${source}$`);
}

/** The placeholder values when `pattern` matches the request, else undefined. */
export function matchPattern(pattern: string, target: RequestTarget): Record<string, string> | undefined {
  const tested = pattern.startsWith("https://") ? `https://${target.host.replace(/:\d+$/, "")}${target.pathname}` : target.pathname;
  const match = patternRegExp(pattern).exec(tested);
  if (match === null) return undefined;
  return { ...match.groups };
}

function substitute(value: string, values: Record<string, string>): string {
  let result = value;
  for (const [name, replacement] of Object.entries(values)) result = result.replaceAll(`:${name}`, replacement);
  return result;
}

/** A response header list: names keep the case they were set with; lookups ignore case. */
export type HeaderList = readonly (readonly [name: string, value: string])[];

/**
 * Applies every matching rule to the platform's headers for one request and
 * returns the headers the response carries.
 */
export function applyHeaderRules(rules: readonly HeaderRule[], target: RequestTarget, platformHeaders: HeaderList = []): [string, string][] {
  // lower-case name -> [name as first set, value]
  const headers = new Map<string, [string, string]>();
  for (const [name, value] of platformHeaders) {
    const existing = headers.get(name.toLowerCase());
    headers.set(name.toLowerCase(), existing === undefined ? [name, value] : [existing[0], `${existing[1]}, ${value}`]);
  }
  const setByRules = new Set<string>();
  for (const rule of rules) {
    const values = matchPattern(rule.pattern, target);
    if (values === undefined) continue;
    for (const entry of rule.entries) if (entry.kind === "detach") headers.delete(entry.name.toLowerCase());

    // One rule's lines with the same name are one header, joined in order.
    const sets = new Map<string, [string, string]>();
    for (const entry of rule.entries) {
      if (entry.kind !== "set") continue;
      const key = entry.name.toLowerCase();
      const value = substitute(entry.value, values);
      const existing = sets.get(key);
      sets.set(key, existing === undefined ? [entry.name, value] : [existing[0], `${existing[1]}, ${value}`]);
    }
    for (const [key, [name, value]] of sets) {
      const existing = headers.get(key);
      if (setByRules.has(key) && existing !== undefined) headers.set(key, [existing[0], `${existing[1]}, ${value}`]);
      else headers.set(key, [name, value]);
      setByRules.add(key);
    }
  }
  return [...headers.values()];
}

/** The value of one header in a list, case-insensitively, or undefined. */
export function headerValue(headers: HeaderList, name: string): string | undefined {
  const key = name.toLowerCase();
  return headers.find(([candidate]) => candidate.toLowerCase() === key)?.[1];
}
