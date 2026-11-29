// The deployed smoke checks (task 14.1; R9.2, R15.3, R29.2, R41.2), run by
// `npm run smoke -- <base URL>` (tools/smoke.ts) against a deployment or a
// local `wrangler dev`. Every request goes through the injected fetch, so the
// tests drive the same checks through the real Worker in Node.
//
// Checks:
//   frame-policy     GET /frame is the Locked_Frame document and carries the
//                    Frame_Policy header R15.3 verbatim, with the SHA-256 of
//                    the served document's own inline script and stylesheet
//                    (so the header and the document were deployed together);
//   page-headers     GET / carries an app CSP, COOP same-origin and COEP
//                    require-corp (design "Cloudflare platform configuration");
//   run-unknown-id   POST /api/run with an unknown Catalog id answers 400
//                    `unknown-id` naming that id and field (R9.2);
//   gallery,         GET /api/gallery and /api/graveyard answer: a JSON 200,
//   graveyard        or the API's 501 `not-implemented` until tasks 30 and
//                    31 build them;
//   bundle-secrets   the Page's HTML, every same-origin script and stylesheet
//                    it references (and the chunks those reference) and the
//                    frame document hold no OpenRouter key (R29.2), using the
//                    check:secrets scanner.

import { CATALOG } from "@its-alive/shared";
import { readFrameDocument, FrameDocumentError } from "@its-alive/frame/document";
import { FRAME_PATH, FRAME_POLICY_HEADER, cspSha256, describeFramePolicyProblem, framePolicyFor, readFramePolicy } from "@its-alive/frame/policy";
import { findOpenRouterKeys } from "../../scripts/lib/secret-scan.ts";

export type SmokeFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface SmokeCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export class SmokeUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SmokeUsageError";
  }
}

/** Shaped like a Catalog id (CATALOG_ID_PATTERN) but in no Catalog. */
export const UNKNOWN_ENTRY_ID = "smoke-test-no-such-entry";

/** At most this many bundle files are fetched and scanned. */
export const MAX_BUNDLE_FILES = 200;

/** `http(s)://host[:port]` with no path, query or fragment beyond a trailing slash. */
export function normaliseBaseUrl(input: string): string {
  const match = /^(https?):\/\/([^/?#\s]+)\/?$/i.exec(input.trim());
  if (match === null) throw new SmokeUsageError(`expected a base URL like https://its-alive.example.com, got ${JSON.stringify(input)}`);
  return `${(match[1] ?? "").toLowerCase()}://${match[2] ?? ""}`;
}

async function check(name: string, run: () => Promise<string>): Promise<SmokeCheck> {
  try {
    return { name, ok: true, detail: await run() };
  } catch (error: unknown) {
    return { name, ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function fail(message: string): never {
  throw new Error(message);
}

async function readJson(response: Response, what: string): Promise<unknown> {
  const type = response.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) fail(`${what} answered ${response.status} with content-type ${JSON.stringify(type)}, expected JSON`);
  try {
    return await response.json();
  } catch {
    return fail(`${what} answered ${response.status} with a body that is not JSON`);
  }
}

function errorBody(body: unknown): Record<string, unknown> | undefined {
  if (typeof body !== "object" || body === null || !("error" in body)) return undefined;
  const error = body.error;
  return typeof error === "object" && error !== null ? (error as Record<string, unknown>) : undefined;
}

export async function runSmoke(baseUrl: string, fetchFn: SmokeFetch): Promise<SmokeCheck[]> {
  const base = normaliseBaseUrl(baseUrl);
  const get = (path: string): Promise<Response> => fetchFn(`${base}${path}`, { redirect: "manual" });
  let frameBody: string | undefined;

  const framePolicy = await check("frame-policy", async () => {
    const response = await get(FRAME_PATH);
    if (response.status !== 200) fail(`GET ${FRAME_PATH} answered ${response.status}${response.headers.get("location") === null ? "" : ` (Location: ${response.headers.get("location") ?? ""})`}, expected 200`);
    const type = response.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("text/html")) fail(`GET ${FRAME_PATH} has content-type ${JSON.stringify(type)}, expected text/html`);
    frameBody = await response.text();
    let parts;
    try {
      parts = readFrameDocument(frameBody);
    } catch (error: unknown) {
      if (error instanceof FrameDocumentError) fail(`GET ${FRAME_PATH} is not the Locked_Frame document: ${error.problems.join("; ")}`);
      throw error;
    }
    const expected = framePolicyFor(await cspSha256(parts.script), await cspSha256(parts.style));
    const served = response.headers.get(FRAME_POLICY_HEADER);
    if (served === null) fail(`GET ${FRAME_PATH} has no ${FRAME_POLICY_HEADER} header; expected: ${expected}`);
    if (served !== expected) {
      const problems = readFramePolicy(served).problems.map(describeFramePolicyProblem);
      fail(`GET ${FRAME_PATH} ${FRAME_POLICY_HEADER} is not the Frame_Policy for the served document.\n    expected: ${expected}\n    actual:   ${served}${problems.length === 0 ? "" : `\n    ${problems.join("\n    ")}`}`);
    }
    return `${FRAME_POLICY_HEADER} is R15.3 verbatim with the served document's hashes`;
  });

  let pageHtml: string | undefined;
  const pageHeaders = await check("page-headers", async () => {
    const response = await get("/");
    if (response.status !== 200) fail(`GET / answered ${response.status}, expected 200`);
    pageHtml = await response.text();
    const csp = response.headers.get("content-security-policy");
    if (csp === null) fail("GET / has no Content-Security-Policy header");
    if (csp.startsWith("sandbox")) fail(`GET / carries the Frame_Policy instead of the app CSP: ${csp}`);
    const coop = response.headers.get("cross-origin-opener-policy");
    const coep = response.headers.get("cross-origin-embedder-policy");
    if (coop !== "same-origin") fail(`GET / Cross-Origin-Opener-Policy is ${JSON.stringify(coop)}, expected "same-origin"`);
    if (coep !== "require-corp") fail(`GET / Cross-Origin-Embedder-Policy is ${JSON.stringify(coep)}, expected "require-corp"`);
    return "app CSP, COOP same-origin and COEP require-corp";
  });

  const runUnknownId = await check("run-unknown-id", async () => {
    const known = CATALOG[0]?.id ?? fail("the Catalog is empty");
    const response = await fetchFn(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ a: UNKNOWN_ENTRY_ID, b: known }),
      redirect: "manual",
    });
    const body = await readJson(response, "POST /api/run");
    const error = errorBody(body);
    if (response.status !== 400 || error?.code !== "unknown-id") fail(`POST /api/run with an unknown id answered ${response.status} ${JSON.stringify(body)}, expected 400 unknown-id`);
    if (error.id !== UNKNOWN_ENTRY_ID || error.field !== "a") fail(`POST /api/run's error does not name the unknown id: ${JSON.stringify(error)}`);
    return `400 unknown-id naming ${UNKNOWN_ENTRY_ID} (field a)`;
  });

  const listing = (name: "gallery" | "graveyard"): Promise<SmokeCheck> =>
    check(name, async () => {
      const response = await get(`/api/${name}`);
      const body = await readJson(response, `GET /api/${name}`);
      if (response.status === 200) return "200 JSON";
      if (response.status === 501 && errorBody(body)?.code === "not-implemented") return "501 not-implemented (built in a later task)";
      return fail(`GET /api/${name} answered ${response.status} ${JSON.stringify(body)}`);
    });
  const gallery = await listing("gallery");
  const graveyard = await listing("graveyard");

  const bundleSecrets = await check("bundle-secrets", async () => {
    if (pageHtml === undefined) fail("GET / did not give the Page's HTML, so the bundle could not be scanned");
    const scanned = new Map<string, string>([["/", pageHtml]]);
    if (frameBody !== undefined) scanned.set(FRAME_PATH, frameBody);
    // Files the HTML references must exist; a path-like string found inside a
    // script or stylesheet may not be a file, so a miss there is skipped.
    const queue = assetPaths(pageHtml, "/").map((path) => ({ path, required: true }));
    let scripts = 0;
    while (queue.length > 0) {
      const { path, required } = queue.shift() ?? { path: "", required: false };
      if (scanned.has(path)) continue;
      if (scanned.size >= MAX_BUNDLE_FILES) fail(`more than ${MAX_BUNDLE_FILES} bundle files referenced; refusing to crawl further`);
      const response = await get(path);
      if (response.status !== 200 || !/javascript|css/i.test(response.headers.get("content-type") ?? "")) {
        if (required) fail(`GET ${path} (referenced by the Page) answered ${response.status} ${response.headers.get("content-type") ?? ""}`);
        continue;
      }
      const text = new TextDecoder("latin1").decode(await response.arrayBuffer());
      scanned.set(path, text);
      if (/\.m?js$/.test(path)) scripts += 1;
      queue.push(...assetPaths(text, path).map((next) => ({ path: next, required: false })));
    }
    if (scripts === 0) fail("the Page references no same-origin script, so there is no bundle to scan");
    const findings = [...scanned].flatMap(([path, text]) => findOpenRouterKeys(text).map((match) => `${path}:${match.line}:${match.column} ${match.redacted}`));
    if (findings.length > 0) fail(`OpenRouter key pattern in the served bundle: ${findings.join(", ")}`);
    return `${scanned.size} file(s) scanned (${scripts} script(s)); no OpenRouter key`;
  });

  return [framePolicy, pageHeaders, runUnknownId, gallery, graveyard, bundleSecrets];
}

/** Same-origin script, stylesheet and chunk paths referenced by an HTML, JS or CSS file at `from`. */
export function assetPaths(text: string, from: string): string[] {
  const directory = from.slice(0, from.lastIndexOf("/") + 1);
  const found = new Set<string>();
  const add = (reference: string): void => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith("//") || reference.startsWith("#")) return;
    const path = (reference.startsWith("/") ? reference : directory + reference.replace(/^\.\//, "")).split(/[?#]/)[0] ?? "";
    if (/\.(m?js|css)$/.test(path) && !path.includes("..")) found.add(path);
  };
  for (const match of text.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) add(match[1] ?? "");
  if (!/\.html?$|\/$/.test(from)) {
    for (const match of text.matchAll(/["'`]((?:\.{0,2}\/)?(?:[\w-]+\/)*[\w.-]+\.(?:m?js|css))["'`]/g)) add(match[1] ?? "");
  }
  return [...found];
}
