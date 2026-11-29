// The Page's iframe embed check (task 13.2, R15.2, R15.6, R15.7).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanIframeEmbeds } from "./iframe-embed.ts";

const FRAME_HOST = "packages/page/src/run/frame-host.ts";
const frameHost = readFileSync(join(import.meta.dirname, "../..", FRAME_HOST), "utf8");

function scan(path: string, text: string): readonly string[] {
  return scanIframeEmbeds([{ path, text }]).problems;
}

const jsx = (attributes: string): string => `export const F = () => <iframe ${attributes} />;\n`;

describe("scanIframeEmbeds", () => {
  it("accepts the committed frame host's embed", () => {
    const result = scanIframeEmbeds([{ path: FRAME_HOST, text: frameHost }]);
    expect(result.problems).toEqual([]);
    expect(result.embeds).toEqual([{ path: FRAME_HOST, line: expect.any(Number) as number, sandbox: "allow-scripts", referrerPolicy: "no-referrer" }]);
  });

  it("accepts the exact JSX embed, with lower-case referrerpolicy too", () => {
    expect(scan("a.tsx", jsx('sandbox="allow-scripts" referrerPolicy="no-referrer" src="/frame" title="t"'))).toEqual([]);
    expect(scan("a.tsx", jsx('sandbox={"allow-scripts"} referrerpolicy="no-referrer" src={FRAME_PATH} className="x" data-x="1"'))).toEqual([]);
  });

  it("names every extra sandbox token", () => {
    expect(scan("a.tsx", jsx('sandbox="allow-scripts allow-same-origin allow-popups" referrerPolicy="no-referrer" src="/frame"'))).toEqual([
      'a.tsx:1: extra sandbox token "allow-same-origin" in the iframe; only "allow-scripts" is allowed (R15.7)',
      'a.tsx:1: extra sandbox token "allow-popups" in the iframe; only "allow-scripts" is allowed (R15.7)',
    ]);
    const relaxed = frameHost.replace('sandbox: "allow-scripts"', 'sandbox: "allow-scripts allow-same-origin"');
    const line = frameHost.slice(0, frameHost.indexOf('createElement("iframe"')).split("\n").length;
    expect(scan(FRAME_HOST, relaxed)).toEqual([`${FRAME_HOST}:${line}: extra sandbox token "allow-same-origin" in the iframe; only "allow-scripts" is allowed (R15.7)`]);
  });

  it("rejects a missing, empty, padded or computed sandbox", () => {
    expect(scan("a.tsx", jsx('referrerPolicy="no-referrer" src="/frame"'))).toEqual([`a.tsx:1: the iframe has no sandbox attribute; it must be exactly sandbox="allow-scripts" (R15.2)`]);
    expect(scan("a.tsx", jsx('sandbox="" referrerPolicy="no-referrer" src="/frame"'))).toEqual([`a.tsx:1: the iframe's sandbox value must be exactly "allow-scripts", found ""`]);
    expect(scan("a.tsx", jsx('sandbox=" allow-scripts" referrerPolicy="no-referrer" src="/frame"'))).toEqual([`a.tsx:1: the iframe's sandbox value must be exactly "allow-scripts", found " allow-scripts"`]);
    expect(scan("a.tsx", jsx('sandbox={tokens} referrerPolicy="no-referrer" src="/frame"'))).toEqual([`a.tsx:1: the iframe's sandbox value is not a string literal; write sandbox="allow-scripts" (R15.2)`]);
  });

  it("requires referrerpolicy no-referrer and a src", () => {
    expect(scan("a.tsx", jsx('sandbox="allow-scripts" src="/frame"'))).toEqual([`a.tsx:1: the iframe has no referrerpolicy; it must be referrerpolicy="no-referrer" (R15.2)`]);
    expect(scan("a.tsx", jsx('sandbox="allow-scripts" referrerPolicy="origin" src="/frame"'))).toEqual([`a.tsx:1: the iframe's referrerpolicy must be the literal "no-referrer", found "origin"`]);
    expect(scan("a.tsx", jsx('sandbox="allow-scripts" referrerPolicy="no-referrer"'))).toEqual(["a.tsx:1: the iframe has no src; it must point to the Locked_Frame path"]);
  });

  it("names a permission-granting attribute", () => {
    for (const attribute of ['allow="camera"', 'srcDoc="<p>"', "credentialless", "allowFullScreen"]) {
      const name = attribute.split("=")[0] ?? "";
      expect(scan("a.tsx", jsx(`sandbox="allow-scripts" referrerPolicy="no-referrer" src="/frame" ${attribute}`))).toEqual([
        `a.tsx:1: the iframe has the attribute "${name}"; the Locked_Frame embed carries only sandbox, referrerpolicy and src (R15.2, R15.6)`,
      ]);
    }
  });

  it("rejects what it cannot read", () => {
    expect(scan("a.tsx", jsx('{...props} sandbox="allow-scripts"'))).toEqual(["a.tsx:1: a spread on the iframe; write each attribute out so the check can read it"]);
    expect(scan("a.ts", 'const f = document.createElement("iframe");\n')).toEqual([
      'a.ts:1: an iframe created without props (document.createElement?); embed it with createElement("iframe", { sandbox: "allow-scripts", ... }) so the check can read its attributes',
    ]);
    expect(scan("a.ts", 'createElement("iframe", props);\n')).toEqual(["a.ts:1: the iframe's props are not an object literal; write them out so the check can read them"]);
    expect(scan("a.ts", 'createElement("iframe", { ...props, sandbox: "allow-scripts" });\n')[0]).toMatch(/an iframe prop the check cannot read/);
  });

  it("rejects setting iframe permissions anywhere in the Page", () => {
    expect(scan("a.ts", 'frame.setAttribute("sandbox", "allow-scripts allow-same-origin");\n')).toEqual([
      'a.ts:1: setAttribute("sandbox", ...); iframe permissions are set only by the literal Locked_Frame embed',
    ]);
    expect(scan("a.ts", 'frame.sandbox.add("allow-same-origin");\n')).toEqual(["a.ts:1: .sandbox is accessed; iframe permissions are set only by the literal Locked_Frame embed"]);
    expect(scan("a.ts", 'frame["srcdoc"] = html;\n')).toEqual(['a.ts:1: ["srcdoc"] is accessed; iframe permissions are set only by the literal Locked_Frame embed']);
    expect(scan("a.tsx", 'export const D = () => <div sandbox="x" />;\n')).toEqual(['a.tsx:1: "sandbox" on <div>; only the Locked_Frame iframe may carry a sandbox']);
  });

  it("rejects an iframe in HTML", () => {
    expect(scan("packages/page/index.html", '<body>\n<iframe sandbox="allow-scripts"></iframe>\n</body>')).toEqual([
      "packages/page/index.html:2: an <iframe> in HTML; embed the Locked_Frame only through packages/page/src/run/frame-host.ts",
    ]);
  });
});
