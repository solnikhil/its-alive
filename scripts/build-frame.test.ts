// The frame build (scripts/build-frame.ts, task 13.1): run as the real CLI
// under Node, as `npm run build` runs it. It emits the same bytes every
// time, the document has one inline script and one inline stylesheet, the
// script carries the exact Harness string Node builds, running it posts
// "ready" to the parent once, and the committed public/_headers holds this
// document's two hashes.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
import { readFrameDocument } from "../packages/frame/src/frame-document.ts";
import { cspSha256 } from "../packages/frame/src/frame-policy.ts";
import { readFrameDelivery } from "./lib/frame-delivery.ts";

const root = join(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "frame-build-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function build(name: string, cwd = root, env: NodeJS.ProcessEnv = process.env): { html: string; log: string } {
  const out = join(dir, name);
  const log = execFileSync(process.execPath, [join(root, "scripts/build-frame.ts"), "--out", out], { cwd, env, encoding: "utf8" });
  return { html: readFileSync(out, "utf8"), log };
}

const first = build("first.html");
const second = build("second.html");
// `npm run build` starts the frame build in the frame workspace, without
// Vitest's environment (NODE_ENV=test and the like).
const fromWorkspace = build("workspace.html", join(root, "packages/frame"), { PATH: process.env.PATH ?? "" });
const parts = readFrameDocument(first.html);
const hashes = { script: await cspSha256(parts.script), style: await cspSha256(parts.style) };
/** HARNESS_SOURCE as Node builds it (the string the Phase 0 runner and the frame build use). */
const nodeHarness = execFileSync(
  process.execPath,
  ["--input-type=module", "-e", 'import { HARNESS_SOURCE } from "./packages/frame/src/harness.ts"; process.stdout.write(HARNESS_SOURCE);'],
  { cwd: root, encoding: "utf8" },
);

describe("scripts/build-frame.ts", () => {
  it("emits byte-identical documents on every build, from any working directory", () => {
    expect(second.html).toBe(first.html);
    expect(fromWorkspace.html).toBe(first.html);
  });

  it("prints the two hashes of what it wrote", () => {
    expect(first.log).toContain(`script-src ${hashes.script}`);
    expect(first.log).toContain(`style-src  ${hashes.style}`);
  });

  it("inlines frame.css unchanged as the one stylesheet", () => {
    expect(parts.style).toBe(readFileSync(join(root, "packages/frame/src/frame.css"), "utf8"));
  });

  it("embeds the Harness string Node builds, as one string literal", () => {
    expect(nodeHarness.startsWith(";(function harnessMain(")).toBe(true);
    expect(parts.script).toContain(JSON.stringify(nodeHarness));
    expect(parts.script).not.toContain("__ITS_ALIVE_HARNESS_SOURCE__");
  });

  it("posts ready to the parent once when the script runs, and touches nothing else", () => {
    const posted: unknown[][] = [];
    const context = vm.createContext({
      window: { parent: { postMessage: (...args: unknown[]) => posted.push(args) } },
    });
    vm.runInContext(parts.script, context);
    expect(posted).toEqual([["ready", "*"]]);
  });

  it("is the document whose hashes the committed public/_headers serves on /frame", () => {
    const delivery = readFrameDelivery(readFileSync(join(root, "public/_headers"), "utf8"));
    expect({ script: delivery.reading?.scriptHash, style: delivery.reading?.styleHash }).toEqual(hashes);
  });
});
