// The frame build (scripts/build-frame.ts, task 13.1): run as the real CLI
// under Node, as `npm run build` runs it. It emits the same bytes every
// time, the document has one inline script and one inline stylesheet, the
// script carries the exact Harness string Node builds, running it posts
// "ready" to the parent once and runs an Execution end to end (through
// fake-frame-window.ts, which supplies the browser globals), and the
// committed public/_headers holds this document's two hashes.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readFrameDocument } from "../packages/frame/src/frame-document.ts";
import { cspSha256 } from "../packages/frame/src/frame-policy.ts";
import { fakeFrameWindow } from "../packages/frame/src/node-tests/fake-frame-window.ts";
import { SAMPLES as FRAME_SAMPLES, fixture } from "../packages/frame/src/node-tests/frame-rig.ts";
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

  it("posts ready to the parent once when the script runs, and otherwise only adds the creature root and listens", () => {
    const frame = fakeFrameWindow();
    frame.run(parts.script);
    expect(frame.posted).toEqual([["ready", "*"]]);
    expect(frame.body.map((element) => [element.tagName, element.getAttribute("class"), element.children.length])).toEqual([["main", "creature", 0]]);
    expect(Object.fromEntries(frame.windowListeners)).toEqual({ message: 1 });
    expect(Object.fromEntries(frame.documentListeners)).toEqual({ securitypolicyviolation: 1 });
    expect(frame.blobs).toEqual([]);
    expect(frame.workers).toEqual([]);
    expect(frame.timers).toEqual([]);
  });

  it("runs an Execution end to end as built: one Port, a Blob worker of Harness + code, the fetch relay, the watchdog timer and termination", async () => {
    const frame = fakeFrameWindow();
    frame.run(parts.script);
    const stray = new MessageChannel();
    frame.windowMessage({ source: {}, ports: [stray.port2] });
    frame.windowMessage({ origin: "null", ports: [stray.port2] });
    const channel = new MessageChannel();
    frame.windowMessage({ ports: [channel.port2] });
    // One Port, then the frame stops listening to window messages (R17.4).
    expect(Object.fromEntries(frame.windowListeners)).toEqual({ message: 0 });

    const received: { type: string; [key: string]: unknown }[] = [];
    const page = channel.port1;
    const terminal = new Promise<void>((resolve) => {
      page.addEventListener("message", (event: MessageEvent) => {
        const message = event.data as { type: string; execId: number; requestId: number; slot: "A" | "B" };
        received.push(message);
        if (message.type === "fetch") page.postMessage({ type: "fetchResult", execId: message.execId, requestId: message.requestId, slot: message.slot, sample: FRAME_SAMPLES[message.slot] });
        if (message.type === "result" || message.type === "fault" || message.type === "frameError") resolve();
      });
    });
    page.start();
    const code = fixture("good");
    page.postMessage({ type: "init", creatureCode: code });
    page.postMessage({ type: "exec", execId: 1, mode: "setup" });
    await terminal;

    expect(received.filter((message) => message.type === "frameError")).toEqual([]);
    expect(received.map((message) => message.type)).toEqual(["fetch", "fetch", "result"]);
    expect(received[2]).toMatchObject({ execId: 1, mode: "setup", state: { mag: 4.2, verse: 0 } });
    expect(frame.blobs).toEqual([{ parts: [nodeHarness + code], options: { type: "text/javascript" } }]);
    expect(frame.workers.map((worker) => [worker.url, worker.terminated])).toEqual([[frame.objectUrls.created[0], true]]);
    expect(frame.objectUrls.revoked).toEqual(frame.objectUrls.created);
    expect(frame.timers.map((timer) => [timer.ms, timer.cleared])).toEqual([[10_000, true]]);

    // The rendered button's action comes back over the Port (R33.6).
    const action = new Promise<unknown>((resolve) => {
      page.addEventListener("message", (event: MessageEvent) => {
        if ((event.data as { type?: unknown }).type === "action") resolve(event.data);
      });
    });
    page.postMessage({ type: "render", blocks: [{ kind: "title", text: "<b>Seismic</b>" }, { kind: "button", label: "Aftershock", action: "aftershock" }], images: {}, mood: "ominous" });
    for (let i = 0; i < 20 && (frame.body[0]?.children.length ?? 0) === 0; i++) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }
    const drawn = frame.body[0]?.elements() ?? [];
    expect(drawn.map((element) => [element.tagName, element.textContent])).toEqual([
      ["h1", "<b>Seismic</b>"],
      ["button", "Aftershock"],
    ]);
    drawn[1]?.click();
    expect(await action).toEqual({ type: "action", action: "aftershock" });

    // A CSP violation outside an Execution is reported as a fault (R18.2).
    const violation = new Promise<unknown>((resolve) => {
      page.addEventListener("message", (event: MessageEvent) => {
        if ((event.data as { type?: unknown }).type === "fault") resolve(event.data);
      });
    });
    frame.policyViolation({ effectiveDirective: "connect-src", violatedDirective: "connect-src", blockedURI: "https://evil.example/x" });
    expect(await violation).toMatchObject({ execId: null, kind: "policy-violation", message: expect.stringContaining("connect-src") as unknown });
    page.close();
    stray.port1.close();
  });

  it("is the document whose hashes the committed public/_headers serves on /frame", () => {
    const delivery = readFrameDelivery(readFileSync(join(root, "public/_headers"), "utf8"));
    expect({ script: delivery.reading?.scriptHash, style: delivery.reading?.styleHash }).toEqual(hashes);
  });
});
