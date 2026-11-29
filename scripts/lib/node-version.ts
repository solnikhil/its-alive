// The repository's Node version requirement, read from its two sources of
// truth: `.nvmrc` (what `nvm use` installs and switches to) and
// `package.json` `engines.node` (what npm enforces on install, with
// `engine-strict=true` in `.npmrc`). Both must name the same version.
//
// npm checks `engines` only on install, never on `npm run`, so this module is
// also the run-time guard: `npm run check:node` (scripts/check-node.ts), the
// Vitest global setup (scripts/vitest-node-guard.ts) and every Kiro hook
// command call it before doing anything, and fail with one clear message on
// an older Node instead of with dozens of unrelated-looking test failures.
//
// Why the floor matters: on Node older than 26.13.1, `--permission` does not
// deny the network, so the Phase 0 sandbox refuses to run (see
// docs/node-permission-model.md and tools/phase0/sandbox-runner.ts).
//
// Pure apart from `readNodeRequirement`, which reads the two files.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export class NodeRequirementError extends Error {
  override readonly name = "NodeRequirementError";
}

export interface NodeVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

const VERSION = /^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const ENGINES_FLOOR = /^>=\s*(v?[0-9]+\.[0-9]+\.[0-9]+)$/;

/** Parses "26.13.1" or "v26.13.1"; undefined for anything else (pre-release tags included). */
export function parseNodeVersion(text: string): NodeVersion | undefined {
  const match = VERSION.exec(text.trim());
  if (match === null) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function formatNodeVersion(version: NodeVersion): string {
  return `${String(version.major)}.${String(version.minor)}.${String(version.patch)}`;
}

/** Negative when a is older than b, 0 when equal, positive when newer. */
export function compareNodeVersions(a: NodeVersion, b: NodeVersion): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/**
 * The floor of an `engines.node` range. Only the single-bound form
 * `>=X.Y.Z` is accepted: it is what package.json uses, and refusing anything
 * else keeps this guard from silently disagreeing with npm's own semver
 * reading of a more complex range.
 */
export function enginesFloor(range: string): NodeVersion {
  const match = ENGINES_FLOOR.exec(range.trim());
  const version = match?.[1] === undefined ? undefined : parseNodeVersion(match[1]);
  if (version === undefined) {
    throw new NodeRequirementError(`package.json engines.node must have the form ">=X.Y.Z", not ${JSON.stringify(range)}`);
  }
  return version;
}

export interface NodeRequirement {
  /** The oldest Node the repository runs on. */
  readonly minimum: NodeVersion;
}

/** Combines the two sources; throws NodeRequirementError when they disagree or are malformed. */
export function nodeRequirementFrom(packageJsonText: string, nvmrcText: string): NodeRequirement {
  let pkg: unknown;
  try {
    pkg = JSON.parse(packageJsonText);
  } catch {
    throw new NodeRequirementError("package.json is not valid JSON");
  }
  const engines = typeof pkg === "object" && pkg !== null ? (pkg as { engines?: unknown }).engines : undefined;
  const range = typeof engines === "object" && engines !== null ? (engines as { node?: unknown }).node : undefined;
  if (typeof range !== "string") throw new NodeRequirementError("package.json has no engines.node string");
  const floor = enginesFloor(range);

  const pinned = parseNodeVersion(nvmrcText);
  if (pinned === undefined) {
    throw new NodeRequirementError(`.nvmrc must hold one exact version such as 26.13.1, not ${JSON.stringify(nvmrcText.trim())}`);
  }
  if (compareNodeVersions(floor, pinned) !== 0) {
    throw new NodeRequirementError(
      `.nvmrc pins ${formatNodeVersion(pinned)} but package.json engines.node is ${JSON.stringify(range)}; make them name the same version`,
    );
  }
  return { minimum: floor };
}

/** Reads `.nvmrc` and `package.json` at the repository root. */
export function readNodeRequirement(repoRoot: string): NodeRequirement {
  const read = (name: string): string => {
    try {
      return readFileSync(join(repoRoot, name), "utf8");
    } catch (error) {
      throw new NodeRequirementError(`${name} cannot be read (${(error as NodeJS.ErrnoException).code ?? String(error)})`);
    }
  };
  return nodeRequirementFrom(read("package.json"), read(".nvmrc"));
}

/**
 * Why `running` (normally `process.versions.node`) cannot run this
 * repository, or undefined when it can. The message names both versions, the
 * running binary when given, and the fix.
 */
export function nodeVersionProblem(running: string, requirement: NodeRequirement, execPath?: string): string | undefined {
  const minimum = formatNodeVersion(requirement.minimum);
  const version = parseNodeVersion(running);
  const where = execPath === undefined ? "" : ` (${execPath})`;
  if (version !== undefined && compareNodeVersions(version, requirement.minimum) >= 0) return undefined;
  const shown = version === undefined ? JSON.stringify(running) : formatNodeVersion(version);
  return [
    `IT'S ALIVE! needs Node ${minimum} or later (.nvmrc, package.json engines); this is Node ${shown}${where}.`,
    `Older Nodes' --permission does not deny the network, so the Phase 0 sandbox and its tests cannot run.`,
    `Fix: run \`nvm use\` in the repository (or \`nvm alias default ${minimum}\` so every new shell and Kiro hook gets it), then retry.`,
  ].join("\n");
}
