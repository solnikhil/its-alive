// Thin wrappers over the git CLI. Arguments go to execFileSync as an array,
// never through a shell, so paths with spaces or metacharacters are safe.

import { execFileSync, spawnSync } from "node:child_process";

const MAX_BUFFER = 64 * 1024 * 1024;

export function git(args: readonly string[], cwd?: string): Buffer {
  return execFileSync("git", args, {
    cwd,
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Runs git and reports only whether it exited 0. */
export function gitSucceeds(args: readonly string[], cwd?: string): boolean {
  return spawnSync("git", args, { cwd, stdio: "ignore" }).status === 0;
}

export function repoRoot(): string {
  return git(["rev-parse", "--show-toplevel"]).toString("utf8").trim();
}

export function hasHead(cwd: string): boolean {
  return gitSucceeds(["rev-parse", "--verify", "--quiet", "HEAD"], cwd);
}

/** Splits `-z` output into paths, dropping the trailing empty entry. */
export function splitNul(output: Buffer): string[] {
  return output
    .toString("utf8")
    .split("\0")
    .filter((path) => path !== "");
}
