// public/_headers as the Locked_Frame and the Page receive it (task 13.1,
// R15.3, R15.4; design "Cloudflare platform configuration").

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FRAME_POLICY_TEMPLATE, framePolicyFor } from "../../packages/frame/src/frame-policy.ts";
import { CspUpdateRefused, readFrameDelivery, withFrameHashes } from "./frame-delivery.ts";
import { headerValue } from "./headers-file.ts";

const HEADERS = readFileSync(join(import.meta.dirname, "../../public/_headers"), "utf8");
const NEW = { script: `sha256-${"S".repeat(43)}=`, style: `sha256-${"T".repeat(43)}=` };

describe("the committed public/_headers", () => {
  const delivery = readFrameDelivery(HEADERS);

  it("has no problem", () => {
    expect(delivery.problems).toEqual([]);
  });

  it("serves exactly one CSP on /frame: the Frame_Policy, R15.3 verbatim with two hashes", () => {
    expect(delivery.reading?.problems).toEqual([]);
    expect(delivery.framePolicy).toBe(framePolicyFor(delivery.reading?.scriptHash ?? "", delivery.reading?.styleHash ?? ""));
    expect(delivery.frameHeaders.filter(([name]) => name.toLowerCase() === "content-security-policy")).toHaveLength(1);
  });

  it("gives the Page a strict app CSP with COOP and COEP, and the frame keeps COOP, COEP and nosniff", () => {
    expect(headerValue(delivery.pageHeaders, "Content-Security-Policy")).toMatch(/^default-src 'none';.*frame-ancestors 'none'$/);
    for (const headers of [delivery.pageHeaders, delivery.frameHeaders]) {
      expect(headerValue(headers, "Cross-Origin-Opener-Policy")).toBe("same-origin");
      expect(headerValue(headers, "Cross-Origin-Embedder-Policy")).toBe("require-corp");
      expect(headerValue(headers, "X-Content-Type-Options")).toBe("nosniff");
    }
  });
});

describe("readFrameDelivery", () => {
  it("reports the app CSP joined onto the Frame_Policy when the detach is missing", () => {
    const problems = readFrameDelivery(HEADERS.replace("  ! Content-Security-Policy\n", "")).frameProblems;
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^more than one Content-Security-Policy reaches \/frame \(Cloudflare joins them with a comma\)/);
  });

  it("reports a missing Frame_Policy and a placeholder", () => {
    const withoutFrameRule = HEADERS.replace(/\n\/frame\n[\s\S]*$/, "\n");
    // The app CSP from /* then reaches /frame, and is reported as not the Frame_Policy.
    expect(readFrameDelivery(withoutFrameRule).frameProblems).toContain('Frame_Policy on /frame: missing directive "sandbox"');
    expect(readFrameDelivery(withoutFrameRule.replace(/^ {2}Content-Security-Policy: .*\n/m, "")).frameProblems).toEqual([
      "no Content-Security-Policy reaches /frame; the Frame_Policy must be served there (R15.3)",
    ]);
    const placeholder = HEADERS.replace(/Content-Security-Policy: sandbox.*$/m, `Content-Security-Policy: ${FRAME_POLICY_TEMPLATE}`);
    expect(readFrameDelivery(placeholder).frameProblems).toEqual(["Frame_Policy on /frame still has a 'sha256-HASH' placeholder; run `npm run csp:update`"]);
  });

  it("names an extra Frame_Policy token", () => {
    expect(readFrameDelivery(HEADERS.replace("frame-ancestors 'self'", "frame-ancestors 'self' https://evil.test")).frameProblems).toEqual([
      `Frame_Policy on /frame: extra token https://evil.test in "frame-ancestors"`,
    ]);
  });

  it("reports a loosened app CSP, missing Page headers and absolute-URL rules", () => {
    const loose = HEADERS.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';").replace("  Cross-Origin-Embedder-Policy: require-corp\n", "");
    expect(readFrameDelivery(loose).pageProblems).toEqual([
      "the Page path / has no Cross-Origin-Embedder-Policy header",
      "the app CSP on / contains 'unsafe-inline'; keep it strict",
    ]);
    expect(readFrameDelivery(`${HEADERS}\nhttps://its-alive.example/*\n  X-Robots-Tag: noindex\n`).frameProblems[0]).toMatch(/absolute-URL rule/);
  });
});

describe("withFrameHashes (csp:update)", () => {
  it("changes only the two hashes", () => {
    const updated = withFrameHashes(HEADERS, NEW);
    const before = HEADERS.split("\n");
    const after = updated.split("\n");
    expect(after).toHaveLength(before.length);
    const changed = after.flatMap((line, index) => (line === before[index] ? [] : [index]));
    expect(changed).toHaveLength(1);
    expect(after[changed[0] ?? 0]).toBe(`  Content-Security-Policy: ${framePolicyFor(NEW.script, NEW.style)}`);
    expect(withFrameHashes(updated, NEW)).toBe(updated);
  });

  it("fills in the template's placeholders", () => {
    const placeholder = HEADERS.replace(/Content-Security-Policy: sandbox.*$/m, `Content-Security-Policy: ${FRAME_POLICY_TEMPLATE}`);
    expect(withFrameHashes(placeholder, NEW)).toBe(withFrameHashes(HEADERS, NEW));
  });

  it("refuses to touch a loosened or broken Frame_Policy", () => {
    expect(() => withFrameHashes(HEADERS.replace("connect-src 'none'", "connect-src *"), NEW)).toThrow(CspUpdateRefused);
    expect(() => withFrameHashes(HEADERS.replace("connect-src 'none'", "connect-src *"), NEW)).toThrow(/extra token \* in "connect-src"/);
    expect(() => withFrameHashes(HEADERS.replace("\n/frame\n", "\n/frame2\n"), NEW)).toThrow(/exactly one \/frame rule, found 0/);
    expect(() => withFrameHashes(HEADERS.replace("  ! Content-Security-Policy\n", "  Content-Security-Policy: default-src 'none'\n"), NEW)).toThrow(/exactly once, found 2/);
  });
});
