// The Frame_Policy text and its reader (task 13.1, R15.3, R15.4, R15.7).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FRAME_POLICY_TEMPLATE,
  cspSha256,
  describeFramePolicyProblem,
  extraSandboxTokens,
  framePolicyFor,
  readFramePolicy,
} from "../frame-policy.ts";

const SCRIPT = `sha256-${"A".repeat(43)}=`;
const STYLE = `sha256-${"B".repeat(43)}=`;
const POLICY = framePolicyFor(SCRIPT, STYLE);

function problems(value: string): string[] {
  return readFramePolicy(value).problems.map(describeFramePolicyProblem);
}

describe("FRAME_POLICY_TEMPLATE", () => {
  it("is R15.3 verbatim, as requirements.md and sandbox-rules.md write it", () => {
    const root = join(import.meta.dirname, "../../../..");
    const requirements = readFileSync(join(root, ".kiro/specs/its-alive/requirements.md"), "utf8");
    const rules = readFileSync(join(root, ".kiro/steering/sandbox-rules.md"), "utf8");
    expect(requirements).toContain(`\`Content-Security-Policy: ${FRAME_POLICY_TEMPLATE}\` (the Frame_Policy)`);
    expect(rules).toContain(`\nContent-Security-Policy: ${FRAME_POLICY_TEMPLATE}\n`);
  });
});

describe("framePolicyFor", () => {
  it("puts the script hash in script-src and the style hash in style-src", () => {
    expect(POLICY).toBe(FRAME_POLICY_TEMPLATE.replace("'sha256-HASH'", `'${SCRIPT}'`).replace("'sha256-HASH'", `'${STYLE}'`));
    expect(POLICY).toContain(`script-src '${SCRIPT}'; script-src-attr 'none'; style-src '${STYLE}';`);
  });

  it("refuses anything that is not a sha256 source hash", () => {
    expect(() => framePolicyFor("sha256-short", STYLE)).toThrow(/not a CSP sha256 hash/);
    expect(() => framePolicyFor(SCRIPT, "'unsafe-inline'")).toThrow(/not a CSP sha256 hash/);
  });
});

describe("cspSha256", () => {
  it("is the base64 SHA-256 of the UTF-8 bytes, as browsers hash inline content", async () => {
    for (const text of ["", "body { margin: 0 }", "(function() {\n\t'ünïcode ✓';\n})();\n"]) {
      expect(await cspSha256(text)).toBe(`sha256-${createHash("sha256").update(text, "utf8").digest("base64")}`);
    }
  });
});

describe("readFramePolicy", () => {
  it("accepts the policy verbatim and returns both hashes", () => {
    expect(readFramePolicy(POLICY)).toEqual({ scriptHash: SCRIPT, styleHash: STYLE, problems: [] });
  });

  it("accepts the template with its placeholders, but reports no hashes", () => {
    expect(readFramePolicy(FRAME_POLICY_TEMPLATE)).toEqual({ scriptHash: undefined, styleHash: undefined, problems: [] });
  });

  it("names an extra token in a directive", () => {
    expect(problems(POLICY.replace("script-src '", "script-src 'unsafe-inline' '"))).toEqual([`extra token 'unsafe-inline' in "script-src"`]);
    expect(problems(POLICY.replace("sandbox allow-scripts", "sandbox allow-scripts allow-same-origin"))).toEqual([`extra token allow-same-origin in "sandbox"`]);
    expect(problems(POLICY.replace("img-src data:", "img-src data: https:"))).toEqual([`extra token https: in "img-src"`]);
  });

  it("names a second hash or a nonce as an extra token", () => {
    const second = `'sha256-${"C".repeat(43)}='`;
    expect(problems(POLICY.replace(`'${SCRIPT}'`, `'${SCRIPT}' ${second}`))).toEqual([`extra token ${second} in "script-src"`]);
    expect(problems(POLICY.replace(`'${STYLE}'`, `'${STYLE}' 'nonce-abc'`))).toEqual([`extra token 'nonce-abc' in "style-src"`]);
  });

  it("names a relaxed directive by its extra and missing tokens", () => {
    expect(problems(POLICY.replace("connect-src 'none'", "connect-src 'self'"))).toEqual([
      `extra token 'self' in "connect-src"`,
      `missing token 'none' in "connect-src"`,
    ]);
    expect(problems(POLICY.replace("worker-src blob:", "worker-src blob: *"))).toEqual([`extra token * in "worker-src"`]);
  });

  it("names an extra, a missing and a repeated directive", () => {
    expect(problems(`${POLICY}; report-uri https://example.com`)).toEqual([`extra directive "report-uri" (R15.3 lists no such directive)`, `extra token https://example.com in "report-uri"`]);
    expect(problems(POLICY.replace("; media-src 'none'", ""))).toEqual([`missing directive "media-src"`]);
    expect(problems(`${POLICY}; connect-src *`)).toEqual([`directive "connect-src" appears more than once`]);
    expect(problems(POLICY.replace("sandbox allow-scripts; ", ""))).toEqual([`missing directive "sandbox"`]);
  });

  it("requires the exact text: order, spacing and case", () => {
    const reordered = POLICY.replace("object-src 'none'; base-uri 'none'", "base-uri 'none'; object-src 'none'");
    expect(problems(reordered)).toEqual([`the policy has the right tokens but is not R15.3 verbatim (order, case or spacing differs); expected: ${POLICY}`]);
    expect(problems(POLICY.replaceAll("; ", ";"))).toHaveLength(1);
    expect(problems(POLICY.replace("Default-src", "default-src").replace("default-src", "Default-src"))).toHaveLength(1);
    expect(problems(`${POLICY};`)).toHaveLength(1);
  });
});

describe("extraSandboxTokens", () => {
  it("lists every token other than one allow-scripts", () => {
    expect(extraSandboxTokens("allow-scripts")).toEqual([]);
    expect(extraSandboxTokens("allow-scripts allow-same-origin")).toEqual(["allow-same-origin"]);
    expect(extraSandboxTokens(" allow-popups\tallow-scripts allow-scripts ")).toEqual(["allow-popups", "allow-scripts"]);
    expect(extraSandboxTokens("")).toEqual([]);
  });
});
