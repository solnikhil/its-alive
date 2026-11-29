// The Locked_Frame's delivery contract (R15): where it is served, how the
// Page embeds it, and the Frame_Policy header it is served with.
//
// Everything here is pure string logic (plus WebCrypto for the hash), so the
// same code runs in the frame build, the build-time CSP check
// (scripts/check-csp-hashes.ts), the frame-policy guard hook
// (scripts/guard-frame-policy.ts), `npm run csp:update` and the deployed smoke
// script (tools/smoke.ts).
//
// The Frame_Policy text is R15.3 verbatim, and `.kiro/steering/sandbox-rules.md`
// repeats it. Never loosen it: no extra directive, token, host, scheme,
// nonce, hash or `'unsafe-*'` keyword. The only part that changes is the two
// `sha256-` hashes, which must equal the SHA-256 of the frame's own inline
// script and inline stylesheet (R15.4).

/** The path the Locked_Frame is served on. The Page's iframe `src` points here. */
export const FRAME_PATH = "/frame";

/**
 * The file in the static assets directory that is served on FRAME_PATH.
 * Cloudflare's default `html_handling` ("auto-trailing-slash") serves
 * `frame.html` at `/frame` and answers `/frame.html` with a 307 to `/frame`.
 */
export const FRAME_ASSET_FILE = "frame.html";

/** The one sandbox token the Page's iframe carries (R15.2, R15.6). */
export const FRAME_SANDBOX = "allow-scripts";

/** The iframe's referrer policy (R15.2). */
export const FRAME_REFERRER_POLICY = "no-referrer";

/** The response header that carries the Frame_Policy. */
export const FRAME_POLICY_HEADER = "Content-Security-Policy";

/** Stands for one hash in the template, exactly as R15.3 writes it. */
export const HASH_PLACEHOLDER = "'sha256-HASH'";

/** R15.3, verbatim. The first HASH is the inline script's, the second the inline stylesheet's. */
export const FRAME_POLICY_TEMPLATE =
  "sandbox allow-scripts; default-src 'none'; script-src 'sha256-HASH'; script-src-attr 'none'; style-src 'sha256-HASH'; img-src data:; connect-src 'none'; worker-src blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; media-src 'none'";

/** A CSP source hash: `sha256-` and the base64 of 32 bytes. */
const HASH_PATTERN = /^sha256-[A-Za-z0-9+/]{43}=$/;
const QUOTED_HASH_PATTERN = /^'sha256-[A-Za-z0-9+/]{43}='$/;

/** The directives of the template, in order, with their tokens. */
export const FRAME_POLICY_DIRECTIVES: readonly (readonly [name: string, tokens: readonly string[]])[] = splitPolicy(FRAME_POLICY_TEMPLATE).map(
  (directive) => [directive.name, directive.tokens] as const,
);

/** The directives whose single HASH token is a hash, in template order: script first, style second. */
const HASHED_DIRECTIVES = ["script-src", "style-src"] as const;

export function isCspHash(value: string): boolean {
  return HASH_PATTERN.test(value);
}

/** The Frame_Policy for the frame whose inline script and stylesheet have these hashes (`sha256-...`, unquoted). */
export function framePolicyFor(scriptHash: string, styleHash: string): string {
  for (const hash of [scriptHash, styleHash]) {
    if (!isCspHash(hash)) throw new Error(`not a CSP sha256 hash: ${JSON.stringify(hash)}`);
  }
  const first = FRAME_POLICY_TEMPLATE.indexOf(HASH_PLACEHOLDER);
  const second = FRAME_POLICY_TEMPLATE.indexOf(HASH_PLACEHOLDER, first + HASH_PLACEHOLDER.length);
  return (
    FRAME_POLICY_TEMPLATE.slice(0, first) +
    `'${scriptHash}'` +
    FRAME_POLICY_TEMPLATE.slice(first + HASH_PLACEHOLDER.length, second) +
    `'${styleHash}'` +
    FRAME_POLICY_TEMPLATE.slice(second + HASH_PLACEHOLDER.length)
  );
}

/** The CSP source hash of `text` as the browser computes it: SHA-256 of its UTF-8 bytes, base64, `sha256-` prefix. */
export async function cspSha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return `sha256-${btoa(binary)}`;
}

// ---------------------------------------------------------------------------
// Reading a served or written policy

export type FramePolicyProblem =
  | { readonly kind: "extra-directive"; readonly directive: string }
  | { readonly kind: "missing-directive"; readonly directive: string }
  | { readonly kind: "duplicate-directive"; readonly directive: string }
  | { readonly kind: "extra-token"; readonly directive: string; readonly token: string }
  | { readonly kind: "missing-token"; readonly directive: string; readonly token: string }
  | { readonly kind: "not-verbatim"; readonly expected: string };

export interface FramePolicyReading {
  /** The script hash (`sha256-...`, unquoted) when script-src holds exactly one hash. */
  readonly scriptHash: string | undefined;
  /** The stylesheet hash when style-src holds exactly one hash. */
  readonly styleHash: string | undefined;
  /** Empty when the value is R15.3 verbatim with two well-formed hashes. */
  readonly problems: readonly FramePolicyProblem[];
}

interface Directive {
  readonly name: string;
  readonly tokens: readonly string[];
}

function splitPolicy(value: string): Directive[] {
  const directives: Directive[] = [];
  for (const part of value.split(";")) {
    const words = part.trim().split(/\s+/).filter((word) => word !== "");
    const [name, ...tokens] = words;
    if (name === undefined) continue;
    directives.push({ name: name.toLowerCase(), tokens });
  }
  return directives;
}

/**
 * Compares a Content-Security-Policy value with the Frame_Policy, token by
 * token, so every difference can be named (R15.7): directives that are
 * extra, missing or repeated, and tokens that are extra or missing. A value
 * with no such difference must still equal the template character for
 * character once its two hashes are filled in (R15.3 "verbatim").
 */
export function readFramePolicy(value: string): FramePolicyReading {
  const problems: FramePolicyProblem[] = [];
  const expected = new Map(FRAME_POLICY_DIRECTIVES);
  const seen = new Set<string>();
  const hashes = new Map<string, string>();

  for (const directive of splitPolicy(value)) {
    const template = expected.get(directive.name);
    if (template === undefined) {
      problems.push({ kind: "extra-directive", directive: directive.name });
      for (const token of directive.tokens) problems.push({ kind: "extra-token", directive: directive.name, token });
      continue;
    }
    if (seen.has(directive.name)) {
      problems.push({ kind: "duplicate-directive", directive: directive.name });
      continue;
    }
    seen.add(directive.name);

    const wanted = [...template];
    let hashSlotFilled = false;
    for (const token of directive.tokens) {
      const index = wanted.indexOf(token);
      if (index >= 0) {
        wanted.splice(index, 1);
        continue;
      }
      const placeholder = wanted.indexOf(HASH_PLACEHOLDER);
      if (placeholder >= 0 && !hashSlotFilled && QUOTED_HASH_PATTERN.test(token)) {
        wanted.splice(placeholder, 1);
        hashSlotFilled = true;
        hashes.set(directive.name, token.slice(1, -1));
        continue;
      }
      problems.push({ kind: "extra-token", directive: directive.name, token });
    }
    for (const token of wanted) problems.push({ kind: "missing-token", directive: directive.name, token });
  }
  for (const [name] of FRAME_POLICY_DIRECTIVES) {
    if (!seen.has(name)) problems.push({ kind: "missing-directive", directive: name });
  }

  const scriptHash = hashes.get(HASHED_DIRECTIVES[0]);
  const styleHash = hashes.get(HASHED_DIRECTIVES[1]);
  if (problems.length === 0 && scriptHash !== undefined && styleHash !== undefined) {
    const verbatim = framePolicyFor(scriptHash, styleHash);
    if (value !== verbatim) problems.push({ kind: "not-verbatim", expected: verbatim });
  }
  return { scriptHash, styleHash, problems };
}

/** One line per problem, naming the directive and token (R15.7). */
export function describeFramePolicyProblem(problem: FramePolicyProblem): string {
  switch (problem.kind) {
    case "extra-directive":
      return `extra directive "${problem.directive}" (R15.3 lists no such directive)`;
    case "missing-directive":
      return `missing directive "${problem.directive}"`;
    case "duplicate-directive":
      return `directive "${problem.directive}" appears more than once`;
    case "extra-token":
      return `extra token ${problem.token} in "${problem.directive}"`;
    case "missing-token":
      return `missing token ${problem.token} in "${problem.directive}"`;
    case "not-verbatim":
      return `the policy has the right tokens but is not R15.3 verbatim (order, case or spacing differs); expected: ${problem.expected}`;
  }
}

// ---------------------------------------------------------------------------
// The iframe sandbox attribute

/** The tokens of a sandbox attribute value other than FRAME_SANDBOX, in order (R15.7). */
export function extraSandboxTokens(value: string): string[] {
  const tokens = value.split(/[\t\n\f\r ]+/).filter((token) => token !== "");
  const extra: string[] = [];
  let allowScriptsSeen = false;
  for (const token of tokens) {
    if (token === FRAME_SANDBOX && !allowScriptsSeen) {
      allowScriptsSeen = true;
      continue;
    }
    extra.push(token);
  }
  return extra;
}
