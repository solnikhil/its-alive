// What `public/_headers` must say about the Locked_Frame and the Page
// (R15.3-R15.5, R15.7; design.md "Cloudflare platform configuration"), as
// pure checks over the file's text. Used by scripts/check-csp-hashes.ts (the
// build gate), scripts/update-csp-hashes.ts (`npm run csp:update`) and the
// frame-policy guard hook.

import {
  FRAME_PATH,
  FRAME_POLICY_HEADER,
  describeFramePolicyProblem,
  framePolicyFor,
  readFramePolicy,
  type FramePolicyReading,
} from "../../packages/frame/src/frame-policy.ts";
import { applyHeaderRules, headerValue, parseHeadersFile, type HeaderList } from "./headers-file.ts";

/** The path the Page is served on; every single-page-app path gets the same rules through `/*`. */
export const PAGE_PATH = "/";

/** Headers the design requires on the Page path, with the exact value where one is fixed. */
export const PAGE_REQUIRED_HEADERS: readonly (readonly [name: string, value: string | undefined])[] = [
  ["Content-Security-Policy", undefined],
  ["Cross-Origin-Opener-Policy", "same-origin"],
  ["Cross-Origin-Embedder-Policy", "require-corp"],
  ["X-Content-Type-Options", "nosniff"],
];

export interface FrameDelivery {
  /** The headers a response on FRAME_PATH carries (before the platform's own Content-Type and caching headers). */
  readonly frameHeaders: HeaderList;
  /** The headers a response on PAGE_PATH carries. */
  readonly pageHeaders: HeaderList;
  /** The Frame_Policy as served on FRAME_PATH, or undefined when no CSP reaches it. */
  readonly framePolicy: string | undefined;
  readonly reading: FramePolicyReading | undefined;
  /** Problems with what reaches FRAME_PATH (and with the file itself), one line each. */
  readonly frameProblems: readonly string[];
  /** Problems with the Page path's headers. */
  readonly pageProblems: readonly string[];
  /** frameProblems then pageProblems; empty when the file is sound. */
  readonly problems: readonly string[];
}

const HOST = "its-alive.invalid";

/** Reads `_headers` and checks the Frame_Policy on FRAME_PATH and the app headers on PAGE_PATH. */
export function readFrameDelivery(headersText: string): FrameDelivery {
  const file = parseHeadersFile(headersText);
  const problems = file.problems.map((problem) => `_headers ${problem}`);
  for (const rule of file.rules) {
    if (rule.pattern.startsWith("https://")) {
      problems.push(`_headers line ${rule.line}: absolute-URL rule ${rule.pattern}; this project uses path rules only, so the frame's headers are the same on every host`);
    }
  }

  const frameHeaders = applyHeaderRules(file.rules, { host: HOST, pathname: FRAME_PATH });
  const pageHeaders = applyHeaderRules(file.rules, { host: HOST, pathname: PAGE_PATH });

  const framePolicy = headerValue(frameHeaders, FRAME_POLICY_HEADER);
  let reading: FramePolicyReading | undefined;
  if (framePolicy === undefined) {
    problems.push(`no ${FRAME_POLICY_HEADER} reaches ${FRAME_PATH}; the Frame_Policy must be served there (R15.3)`);
  } else if (framePolicy.includes(",")) {
    problems.push(
      `more than one ${FRAME_POLICY_HEADER} reaches ${FRAME_PATH} (Cloudflare joins them with a comma): ${framePolicy}; detach the app CSP with "! ${FRAME_POLICY_HEADER}" before setting the Frame_Policy`,
    );
  } else {
    reading = readFramePolicy(framePolicy);
    for (const problem of reading.problems) problems.push(`Frame_Policy on ${FRAME_PATH}: ${describeFramePolicyProblem(problem)}`);
    if (reading.problems.length === 0 && (reading.scriptHash === undefined || reading.styleHash === undefined)) {
      problems.push(`Frame_Policy on ${FRAME_PATH} still has a 'sha256-HASH' placeholder; run \`npm run csp:update\``);
    }
  }

  const page = pageProblems(pageHeaders);
  return { frameHeaders, pageHeaders, framePolicy, reading, frameProblems: problems, pageProblems: page, problems: [...problems, ...page] };
}

function pageProblems(pageHeaders: HeaderList): string[] {
  const problems: string[] = [];
  for (const [name, value] of PAGE_REQUIRED_HEADERS) {
    const actual = headerValue(pageHeaders, name);
    if (actual === undefined) problems.push(`the Page path ${PAGE_PATH} has no ${name} header`);
    else if (value !== undefined && actual !== value) problems.push(`the Page path ${PAGE_PATH} has ${name}: ${actual}, expected ${value}`);
  }
  const csp = headerValue(pageHeaders, "Content-Security-Policy");
  if (csp !== undefined) {
    for (const token of csp.split(/[\s;,]+/)) {
      if (/^'unsafe-/i.test(token) || token === "*" || /^(https?|wss?):$/i.test(token)) {
        problems.push(`the app CSP on ${PAGE_PATH} contains ${token}; keep it strict`);
      }
    }
    if (!/(^|;)\s*frame-ancestors\s/i.test(csp)) problems.push(`the app CSP on ${PAGE_PATH} has no frame-ancestors directive`);
  }
  return problems;
}

export interface HashComparison {
  readonly expected: { readonly script: string; readonly style: string };
  readonly actual: { readonly script: string | undefined; readonly style: string | undefined };
  readonly problems: readonly string[];
}

/** Compares the hashes in the served policy with the frame document's own (R15.5): prints expected and actual. */
export function compareFrameHashes(delivery: FrameDelivery, expected: { script: string; style: string }): HashComparison {
  const actual = { script: delivery.reading?.scriptHash, style: delivery.reading?.styleHash };
  const problems: string[] = [];
  if (actual.script !== expected.script) {
    problems.push(`script-src hash drifted: expected '${expected.script}' (the frame's inline script), actual '${actual.script ?? "none"}' (public/_headers)`);
  }
  if (actual.style !== expected.style) {
    problems.push(`style-src hash drifted: expected '${expected.style}' (the frame's inline stylesheet), actual '${actual.style ?? "none"}' (public/_headers)`);
  }
  return { expected, actual, problems };
}

export class CspUpdateRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CspUpdateRefused";
  }
}

/**
 * `_headers` with the Frame_Policy's two hashes replaced and nothing else
 * changed. Refuses when the Frame_Policy line is anything but R15.3 with
 * hashes or placeholders: a loosened or broken policy is never repaired by a
 * hash update, it needs a person.
 */
export function withFrameHashes(headersText: string, hashes: { script: string; style: string }): string {
  const file = parseHeadersFile(headersText);
  const frameRules = file.rules.filter((rule) => rule.pattern === FRAME_PATH);
  if (frameRules.length !== 1 || frameRules[0] === undefined) {
    throw new CspUpdateRefused(`_headers must have exactly one ${FRAME_PATH} rule, found ${frameRules.length}`);
  }
  const sets = frameRules[0].entries.flatMap((entry) => (entry.kind === "set" && entry.name.toLowerCase() === FRAME_POLICY_HEADER.toLowerCase() ? [entry] : []));
  if (sets.length !== 1 || sets[0] === undefined) {
    throw new CspUpdateRefused(`the ${FRAME_PATH} rule must set ${FRAME_POLICY_HEADER} exactly once, found ${sets.length}`);
  }
  const entry = sets[0];
  const reading = readFramePolicy(entry.value);
  if (reading.problems.length > 0) {
    throw new CspUpdateRefused(
      `the Frame_Policy on line ${entry.line} is not R15.3; refusing to update its hashes:\n${reading.problems.map((problem) => `  - ${describeFramePolicyProblem(problem)}`).join("\n")}`,
    );
  }

  const lines = headersText.split("\n");
  const original = lines[entry.line - 1] ?? "";
  const valueStart = original.indexOf(":") + 1;
  const prefix = original.slice(0, valueStart) + (/^\s*/.exec(original.slice(valueStart))?.[0] ?? "");
  const carriageReturn = original.endsWith("\r") ? "\r" : "";
  lines[entry.line - 1] = prefix + framePolicyFor(hashes.script, hashes.style) + carriageReturn;
  const updated = lines.join("\n");

  const after = readFrameDelivery(updated);
  if (after.reading?.scriptHash !== hashes.script || after.reading.styleHash !== hashes.style) {
    throw new CspUpdateRefused(`after the update ${FRAME_PATH} does not carry the new hashes:\n${after.problems.map((problem) => `  - ${problem}`).join("\n")}`);
  }
  return updated;
}
