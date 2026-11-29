// Entry point of the File Save hook `.kiro/hooks/resurrect-on-catalog-save.json`
// (task 3.8, R7.1): when the agent saves `entries.ts` or a file in
// `catalog/fossils/`, re-test the API it belongs to with
// `npm run resurrect -- --from-path <path>`. See scripts/lib/resurrect-hook.ts
// for the hook input and for how the script's own fossil writes are skipped.
//
// Usage (Kiro pipes the hook input JSON to stdin):
//   npm run --silent hook:resurrect-on-save [-- --fossil-dir <dir>]
//
// `--fossil-dir` points both the classification and the Resurrect_Script at
// another fossils directory, so the hook can be exercised without touching
// the repository's samples.
//
// Output. Per kiro.dev/docs/hooks/actions, exit 0 adds stdout to the agent's
// context and any other exit sends stderr to the agent as a hook error. The
// report always goes to stdout and, on a non-zero exit, to stderr as well.
//
// Exit status: 0 when the save needed no re-test or the re-test was as
// expected; the Resurrect_Script's status (1 or 2) when it was not; 1 when
// another run held the lock for too long; 2 for unusable hook input.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CATALOG_ENTRIES_FROM_ROOT, FOSSIL_DIR_FROM_ROOT } from "@its-alive/shared";
import {
  acquireLock,
  displayPath,
  HookInputError,
  parseHookInput,
  planForSavedFile,
  savedFilePath,
} from "../lib/resurrect-hook.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const PREFIX = "resurrect-on-save:";

/** Below the hook's 180 s timeout, leaving room for the re-test itself. */
const LOCK_WAIT_MS = 60_000;
/** Longest plausible run (`--all`, 15 entries) with margin; older locks are abandoned. */
const LOCK_STALE_MS = 10 * 60_000;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

interface ChildResult {
  readonly status: number;
  readonly output: string;
}

/** Runs `npm run resurrect -- <args>` from the repo root, capturing stdout and stderr in order. */
function runResurrect(args: readonly string[]): Promise<ChildResult> {
  // Under `npm run`, npm_execpath is npm's own CLI; running it with this Node
  // avoids depending on the hook shell's PATH. No shell is involved, so the
  // saved path is passed as one argument whatever characters it holds.
  const npmCli = process.env.npm_execpath;
  const npmArgs = ["run", "--silent", "resurrect", "--", ...args];
  const child =
    npmCli !== undefined && npmCli !== ""
      ? spawn(process.execPath, [npmCli, ...npmArgs], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] })
      : spawn("npm", npmArgs, { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
  const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
  return new Promise((settle, fail) => {
    child.on("error", fail);
    child.on("close", (code, signal) => {
      const output = Buffer.concat(chunks).toString("utf8");
      settle({ status: code ?? 1, output: signal === null ? output : `${output}\n(resurrect stopped by ${signal})` });
    });
  });
}

async function main(): Promise<{ readonly status: number; readonly report: string }> {
  const { values } = parseArgs({ args: process.argv.slice(2), strict: true, options: { "fossil-dir": { type: "string" } } });
  const fossilDirOverride = values["fossil-dir"] === undefined ? undefined : resolve(process.cwd(), values["fossil-dir"]);
  const paths = {
    entriesPath: join(repoRoot, CATALOG_ENTRIES_FROM_ROOT),
    fossilDir: fossilDirOverride ?? join(repoRoot, FOSSIL_DIR_FROM_ROOT),
  };

  let saved: string;
  try {
    saved = savedFilePath(parseHookInput(await readStdin()), process.cwd());
  } catch (error: unknown) {
    if (error instanceof HookInputError) return { status: 2, report: `${PREFIX} ${error.message}` };
    throw error;
  }
  const shown = displayPath(saved, repoRoot);

  const plan = planForSavedFile(saved, paths);
  if (plan.action === "skip") return { status: 0, report: `${PREFIX} skipped ${shown}: ${plan.reason}.` };

  const lockName = `its-alive-resurrect-hook-${createHash("sha256").update(repoRoot).digest("hex").slice(0, 16)}.lock`;
  const release = await acquireLock(join(tmpdir(), lockName), { waitMs: LOCK_WAIT_MS, pollMs: 500, staleAfterMs: LOCK_STALE_MS });
  if (release === undefined) {
    return {
      status: 1,
      report: `${PREFIX} not re-tested ${shown}: another re-test held the lock for ${String(LOCK_WAIT_MS / 1000)} s. Run \`npm run resurrect -- --from-path ${shown}\` when it finishes.`,
    };
  }
  try {
    // Re-plan under the lock: a run that just finished may have rewritten the file.
    const current = planForSavedFile(saved, paths);
    if (current.action === "skip") return { status: 0, report: `${PREFIX} skipped ${shown}: ${current.reason}.` };
    const args = ["--from-path", current.path, ...(fossilDirOverride === undefined ? [] : ["--fossil-dir", fossilDirOverride])];
    const result = await runResurrect(args);
    const verdict = result.status === 0 ? "re-test as expected" : `re-test needs attention (exit ${String(result.status)})`;
    return {
      status: result.status,
      report: `${PREFIX} re-testing ${shown}: ${current.reason}.\n\n${result.output.trimEnd()}\n\n${PREFIX} ${verdict}.`,
    };
  } finally {
    release();
  }
}

const { status, report } = await main();
process.stdout.write(`${report}\n`);
if (status !== 0) process.stderr.write(`${report}\n`);
process.exitCode = status;
