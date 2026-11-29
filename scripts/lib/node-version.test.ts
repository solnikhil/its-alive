import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SANDBOX_MIN_NODE } from "../../tools/phase0/sandbox-runner.ts";
import {
  NodeRequirementError,
  compareNodeVersions,
  enginesFloor,
  formatNodeVersion,
  nodeRequirementFrom,
  nodeVersionProblem,
  parseNodeVersion,
  readNodeRequirement,
} from "./node-version.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const pkg = (node: string): string => JSON.stringify({ engines: { node } });

describe("parseNodeVersion and compareNodeVersions", () => {
  it("parses plain and v-prefixed versions and orders them numerically", () => {
    expect(parseNodeVersion("26.13.1")).toEqual({ major: 26, minor: 13, patch: 1 });
    expect(parseNodeVersion("v24.12.0\n")).toEqual({ major: 24, minor: 12, patch: 0 });
    const v = (t: string) => parseNodeVersion(t) ?? { major: -1, minor: -1, patch: -1 };
    expect(compareNodeVersions(v("26.9.0"), v("26.13.1"))).toBeLessThan(0);
    expect(compareNodeVersions(v("26.13.10"), v("26.13.2"))).toBeGreaterThan(0);
    expect(compareNodeVersions(v("27.0.0"), v("26.13.1"))).toBeGreaterThan(0);
    expect(compareNodeVersions(v("26.13.1"), v("v26.13.1"))).toBe(0);
  });

  it.each(["", "26", "26.13", "26.13.1-rc.1", "026.1.1", "x.y.z", "test"])("refuses %j", (text) => {
    expect(parseNodeVersion(text)).toBeUndefined();
  });
});

describe("enginesFloor", () => {
  it("reads the >=X.Y.Z form only", () => {
    expect(formatNodeVersion(enginesFloor(">=26.13.1"))).toBe("26.13.1");
    expect(formatNodeVersion(enginesFloor(">= 26.13.1"))).toBe("26.13.1");
    for (const range of ["^26.13.1", "26.13.1", ">=26", ">=26.13.1 <27", "*"]) {
      expect(() => enginesFloor(range)).toThrow(NodeRequirementError);
    }
  });
});

describe("nodeRequirementFrom", () => {
  it("needs .nvmrc and engines.node to name the same version", () => {
    expect(nodeRequirementFrom(pkg(">=26.13.1"), "26.13.1\n").minimum).toEqual({ major: 26, minor: 13, patch: 1 });
    expect(() => nodeRequirementFrom(pkg(">=26.13.1"), "26.13.2")).toThrow(/\.nvmrc pins 26\.13\.2/);
    expect(() => nodeRequirementFrom(pkg(">=26.13.1"), "lts/*")).toThrow(NodeRequirementError);
    expect(() => nodeRequirementFrom("{}", "26.13.1")).toThrow("no engines.node");
    expect(() => nodeRequirementFrom("{", "26.13.1")).toThrow("not valid JSON");
  });
});

describe("nodeVersionProblem", () => {
  const requirement = nodeRequirementFrom(pkg(">=26.13.1"), "26.13.1");

  it("accepts the pin and anything newer", () => {
    for (const running of ["26.13.1", "26.14.0", "27.0.0"]) expect(nodeVersionProblem(running, requirement)).toBeUndefined();
  });

  it("names both versions, the binary and the fix for an older or unreadable version", () => {
    const problem = nodeVersionProblem("24.12.0", requirement, "/x/v24.12.0/bin/node") ?? "";
    expect(problem).toContain("needs Node 26.13.1 or later");
    expect(problem).toContain("this is Node 24.12.0 (/x/v24.12.0/bin/node)");
    expect(problem).toContain("nvm use");
    expect(nodeVersionProblem("26.13.0", requirement)).toBeDefined();
    expect(nodeVersionProblem("garbage", requirement)).toContain('this is Node "garbage"');
  });
});

describe("the repository's requirement", () => {
  it("agrees across .nvmrc, package.json and the Phase 0 sandbox floor", () => {
    const requirement = readNodeRequirement(repoRoot);
    expect(formatNodeVersion(requirement.minimum)).toBe(SANDBOX_MIN_NODE);
    expect(readFileSync(join(repoRoot, ".npmrc"), "utf8")).toMatch(/^engine-strict=true$/m);
  });

  it("check:node is silent and exits 0 on this Node, and leaves the hook's stdin to the next command", () => {
    const input = '{"file_path":"x"}';
    const result = spawnSync("/bin/sh", ["-c", '"$0" scripts/check-node.ts && cat', process.execPath], { cwd: repoRoot, input, encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(input);
  });

  it("every Kiro hook command runs check:node first", () => {
    for (const name of ["lint-on-stop", "property-tests-after-task", "resurrect-on-catalog-save", "seed-pairs-on-prompt-save"]) {
      const file = JSON.parse(readFileSync(join(repoRoot, ".kiro/hooks", `${name}.json`), "utf8")) as { hooks: { action: { command: string } }[] };
      for (const hook of file.hooks) expect(hook.action.command).toMatch(/^npm run --silent check:node( 1>&2)? && /);
    }
  });
});
