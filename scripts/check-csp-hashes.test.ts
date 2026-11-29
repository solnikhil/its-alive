// Task 13.4: the build's CSP check (scripts/check-csp-hashes.ts, the last
// step of `npm run build`) fails on a drifted hash, an extra Frame_Policy
// token or an extra iframe sandbox token, naming it, and passes on the
// committed files. Each case runs the real CLI with --root on a copy of the
// committed public/_headers and Page source, with a frame document built
// from the template (the real build output is tested in build-frame.test.ts).

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderFrameDocument } from "../packages/frame/src/frame-document.ts";
import { cspSha256 } from "../packages/frame/src/frame-policy.ts";
import { checkCsp } from "./lib/csp-check.ts";
import { withFrameHashes } from "./lib/frame-delivery.ts";

const root = join(import.meta.dirname, "..");
const HEADERS = readFileSync(join(root, "public/_headers"), "utf8");
const FRAME_HOST = readFileSync(join(root, "packages/page/src/run/frame-host.ts"), "utf8");
const DOCUMENT = renderFrameDocument({ script: 'parent.postMessage("ready", "*");\n', style: "body { margin: 0 }\n" });
const SCRIPT_HASH = await cspSha256('parent.postMessage("ready", "*");\n');
const STYLE_HASH = await cspSha256("body { margin: 0 }\n");
const MATCHING_HEADERS = withFrameHashes(HEADERS, { script: SCRIPT_HASH, style: STYLE_HASH });

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Checkout {
  headers?: string;
  document?: string;
  servedDocument?: string;
  frameHost?: string;
}

/** A checkout with the committed Page source and the given built files; returns the CLI's exit code and output. */
function runCli(checkout: Checkout): { status: number | null; output: string } {
  const dir = mkdtempSync(join(tmpdir(), "csp-check-"));
  temporary.push(dir);
  const headers = checkout.headers ?? MATCHING_HEADERS;
  mkdirSync(join(dir, "public"));
  writeFileSync(join(dir, "public/_headers"), headers);
  cpSync(join(root, "packages/page/src"), join(dir, "packages/page/src"), { recursive: true });
  cpSync(join(root, "packages/page/index.html"), join(dir, "packages/page/index.html"));
  if (checkout.frameHost !== undefined) writeFileSync(join(dir, "packages/page/src/run/frame-host.ts"), checkout.frameHost);
  mkdirSync(join(dir, "packages/frame/dist"), { recursive: true });
  mkdirSync(join(dir, "packages/page/dist"), { recursive: true });
  writeFileSync(join(dir, "packages/frame/dist/frame.html"), checkout.document ?? DOCUMENT);
  writeFileSync(join(dir, "packages/page/dist/frame.html"), checkout.servedDocument ?? checkout.document ?? DOCUMENT);
  writeFileSync(join(dir, "packages/page/dist/_headers"), headers);
  const result = spawnSync(process.execPath, [join(root, "scripts/check-csp-hashes.ts"), "--root", dir], { encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("check-csp-hashes (the build step)", () => {
  it("passes when the hashes match and nothing is loosened", () => {
    const { status, output } = runCli({});
    expect(output).toContain(`check-csp-hashes: ok (Frame_Policy on /frame is R15.3 verbatim with script-src '${SCRIPT_HASH}' and style-src '${STYLE_HASH}'; 1 iframe embed(s)`);
    expect(status).toBe(0);
  });

  it("fails on a drifted hash, printing expected and actual", () => {
    const { status, output } = runCli({ headers: HEADERS });
    expect(status).toBe(1);
    expect(output).toContain("check-csp-hashes: FAILED");
    expect(output).toMatch(new RegExp(`script-src hash drifted: expected '${SCRIPT_HASH.replace(/[+/]/g, "\\$&")}' \\(the frame's inline script\\), actual 'sha256-[A-Za-z0-9+/]{43}=' \\(public/_headers\\)`));
    expect(output).toContain(`style-src hash drifted: expected '${STYLE_HASH}'`);
  });

  it("fails when the frame document changes without csp:update", () => {
    const changed = renderFrameDocument({ script: 'parent.postMessage("ready", "*"); // edited\n', style: "body { margin: 0 }\n" });
    const { status, output } = runCli({ document: changed });
    expect(status).toBe(1);
    expect(output).toContain(`actual '${SCRIPT_HASH}' (public/_headers)`);
    expect(output).not.toContain("style-src hash drifted");
  });

  it("fails naming an extra Frame_Policy token", () => {
    const { status, output } = runCli({ headers: MATCHING_HEADERS.replace("connect-src 'none'", "connect-src 'none' https://api.example") });
    expect(status).toBe(1);
    expect(output).toContain(`Frame_Policy on /frame: extra token https://api.example in "connect-src"`);
  });

  it("fails naming an extra sandbox token in the Page's iframe", () => {
    const { status, output } = runCli({ frameHost: FRAME_HOST.replace('sandbox: "allow-scripts"', 'sandbox: "allow-scripts allow-same-origin"') });
    expect(status).toBe(1);
    expect(output).toMatch(/frame-host\.ts:\d+: extra sandbox token "allow-same-origin" in the iframe/);
  });

  it("fails when the served frame is not the built one", () => {
    const { status, output } = runCli({ servedDocument: DOCUMENT.replace("<title>", "<title>x") });
    expect(status).toBe(1);
    expect(output).toContain("packages/page/dist/frame.html differs from packages/frame/dist/frame.html");
  });
});

describe("checkCsp", () => {
  const input = {
    headers: MATCHING_HEADERS,
    servedHeaders: MATCHING_HEADERS,
    frameDocument: DOCUMENT,
    servedFrameDocument: DOCUMENT,
    pageSources: [{ path: "packages/page/src/run/frame-host.ts", text: FRAME_HOST }],
  };

  it("returns the document's hashes and the embed count", async () => {
    expect(await checkCsp(input)).toEqual({ problems: [], hashes: { script: SCRIPT_HASH, style: STYLE_HASH }, embeds: 1 });
  });

  it("requires the build output and an embed", async () => {
    const result = await checkCsp({ ...input, servedHeaders: undefined, frameDocument: undefined, servedFrameDocument: undefined, pageSources: [] });
    expect(result.problems).toEqual([
      "packages/page/dist/_headers is missing; run `npm run build` (Vite copies public/_headers there)",
      "packages/frame/dist/frame.html is missing; run `npm run build`",
      "packages/page/dist/frame.html is missing; run `npm run build`",
      "no Locked_Frame iframe embed found in packages/page/src (R15.2)",
    ]);
  });

  it("requires the served _headers to be public/_headers unchanged", async () => {
    expect((await checkCsp({ ...input, servedHeaders: `${MATCHING_HEADERS}\n` })).problems).toEqual(["packages/page/dist/_headers differs from public/_headers; run `npm run build`"]);
  });

  it("reports a frame document that loads something", async () => {
    const external = DOCUMENT.replace("</body>", '<script src="https://cdn.example/x.js"></script></body>');
    const result = await checkCsp({ ...input, frameDocument: external, servedFrameDocument: external });
    expect(result.problems).toContain("frame.html: expected exactly one <script> element, found 2");
  });
});
