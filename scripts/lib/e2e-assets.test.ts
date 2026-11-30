// The end-to-end assets directory (task 19.4): the copy carries the shipped
// _headers, frame.html and index.html byte for byte, the shipped build must
// not contain the host page, and the host page may load scripts only from
// files under /e2e/ (the app CSP runs no inline script).

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkE2eAssets, copyShippedBuild, distProblem } from "./e2e-assets.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function shippedBuild(): string {
  const dir = mkdtempSync(join(tmpdir(), "e2e-dist-"));
  dirs.push(dir);
  writeFileSync(join(dir, "_headers"), "/frame\n  Content-Security-Policy: sandbox allow-scripts\n");
  writeFileSync(join(dir, "frame.html"), "<!doctype html><script>frame</script>");
  writeFileSync(join(dir, "index.html"), "<!doctype html><div id=root></div>");
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets", "index-abc.js"), "console.log(1)");
  return dir;
}

function outDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "e2e-out-"));
  dirs.push(dir);
  return join(dir, ".assets");
}

function writeHost(out: string, html: string): void {
  mkdirSync(join(out, "e2e"), { recursive: true });
  writeFileSync(join(out, "e2e", "index.html"), html);
}

const GOOD_HOST = '<!doctype html><script type="module" crossorigin src="/e2e/assets/index-1.js"></script><div id="root"></div>';

describe("distProblem", () => {
  it("accepts a full shipped build", () => {
    expect(distProblem(shippedBuild())).toBeUndefined();
  });

  it("names a missing shipped file and asks for npm run build", () => {
    const dist = shippedBuild();
    rmSync(join(dist, "frame.html"));
    expect(distProblem(dist)).toBe(`${join(dist, "frame.html")} is missing; run \`npm run build\` first`);
  });

  it("refuses a shipped build that contains the host page", () => {
    const dist = shippedBuild();
    mkdirSync(join(dist, "e2e"));
    expect(distProblem(dist)).toMatch(/must never be shipped/);
  });
});

describe("copyShippedBuild and checkE2eAssets", () => {
  it("copies the shipped build and passes once the host page is added", () => {
    const dist = shippedBuild();
    const out = outDir();
    copyShippedBuild(dist, out);
    expect(readFileSync(join(out, "assets", "index-abc.js"), "utf8")).toBe("console.log(1)");
    expect(checkE2eAssets(dist, out)).toEqual([`${join(out, "e2e", "index.html")} is missing`]);
    writeHost(out, GOOD_HOST);
    expect(checkE2eAssets(dist, out)).toEqual([]);
  });

  it("replaces a stale directory", () => {
    const dist = shippedBuild();
    const out = outDir();
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "stale.txt"), "old");
    copyShippedBuild(dist, out);
    expect(() => readFileSync(join(out, "stale.txt"))).toThrow();
  });

  it("reports a copy whose _headers or frame.html differs from the shipped one", () => {
    const dist = shippedBuild();
    const out = outDir();
    copyShippedBuild(dist, out);
    writeHost(out, GOOD_HOST);
    writeFileSync(join(out, "_headers"), "/frame\n  Content-Security-Policy: sandbox allow-scripts allow-same-origin\n");
    writeFileSync(join(out, "frame.html"), "changed");
    expect(checkE2eAssets(dist, out)).toEqual([`${join(out, "_headers")} differs from the shipped ${join(dist, "_headers")}`, `${join(out, "frame.html")} differs from the shipped ${join(dist, "frame.html")}`]);
  });

  it("reports an inline script or a script from outside /e2e/ in the host page", () => {
    const dist = shippedBuild();
    const out = outDir();
    copyShippedBuild(dist, out);
    writeHost(out, `${GOOD_HOST}<script>window.x = 1</script>`);
    expect(checkE2eAssets(dist, out)).toEqual([`${join(out, "e2e", "index.html")} has an inline script, which the app CSP blocks`]);
    writeHost(out, '<script type="module" src="/assets/x.js"></script>');
    expect(checkE2eAssets(dist, out)).toEqual([`${join(out, "e2e", "index.html")} does not load its script from /e2e/`]);
  });
});
