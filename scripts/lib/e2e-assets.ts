// The end-to-end assets directory (task 19.4): the built Page
// (packages/page/dist, with frame.html and _headers exactly as shipped) plus
// the test-only frame host page under /e2e/. `wrangler dev --local --assets
// <dir>` serves it with the real Cloudflare assets service, so the specs see
// the real Frame_Policy on /frame and the real app CSP on the host page.
//
// The shipped dist/ is never changed: the host page exists only in this
// copy. Before the specs run, checkE2eAssets confirms the copy carries the
// shipped frame.html and _headers byte for byte and that the host page has
// no inline script (the app CSP allows none).

import { cpSync, existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/** The URL path the host page is served under. */
export const E2E_HOST_BASE = "/e2e/";
/** The folder inside the assets directory that holds the host page. */
export const E2E_HOST_FOLDER = "e2e";
/** Files that must be byte-identical to the shipped build. */
export const SHIPPED_FILES = ["_headers", "frame.html", "index.html"] as const;

/** Why the shipped build cannot be used, or undefined. */
export function distProblem(distDir: string): string | undefined {
  for (const name of SHIPPED_FILES) {
    const path = join(distDir, name);
    if (!existsSync(path) || !statSync(path).isFile()) return `${path} is missing; run \`npm run build\` first`;
  }
  if (existsSync(join(distDir, E2E_HOST_FOLDER))) return `${join(distDir, E2E_HOST_FOLDER)} exists in the shipped build; the end-to-end host page must never be shipped`;
  return undefined;
}

/** Replaces `outDir` with a copy of the shipped build. */
export function copyShippedBuild(distDir: string, outDir: string): void {
  const problem = distProblem(distDir);
  if (problem !== undefined) throw new Error(problem);
  rmSync(outDir, { recursive: true, force: true });
  cpSync(distDir, outDir, { recursive: true });
}

/** Problems with a finished end-to-end assets directory; empty when it is ready. */
export function checkE2eAssets(distDir: string, outDir: string): string[] {
  const problems: string[] = [];
  for (const name of SHIPPED_FILES) {
    const shipped = join(distDir, name);
    const copy = join(outDir, name);
    if (!existsSync(copy)) {
      problems.push(`${copy} is missing`);
      continue;
    }
    if (!readFileSync(copy).equals(readFileSync(shipped))) problems.push(`${copy} differs from the shipped ${shipped}`);
  }
  const hostIndex = join(outDir, E2E_HOST_FOLDER, "index.html");
  if (!existsSync(hostIndex)) {
    problems.push(`${hostIndex} is missing`);
    return problems;
  }
  const html = readFileSync(hostIndex, "utf8");
  // Every <script> must load a file: the app CSP (script-src 'self') runs no inline script.
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attributes = match[1] ?? "";
    const body = match[2] ?? "";
    if (!/\bsrc\s*=/.test(attributes) || body.trim() !== "") problems.push(`${hostIndex} has an inline script, which the app CSP blocks`);
  }
  if (!html.includes(`src="${E2E_HOST_BASE}`)) problems.push(`${hostIndex} does not load its script from ${E2E_HOST_BASE}`);
  return problems;
}
