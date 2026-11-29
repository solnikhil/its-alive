// Core of the File Save hook on `.kiro/steering/creature-codegen.md` (task
// 6.9, R42.1, R42.3). The entry point is scripts/hooks/seed-pairs-on-save.ts;
// the hook definition is .kiro/hooks/seed-pairs-on-prompt-save.json.
//
// When the prompt is saved, the hook re-runs the recorded Phase 0 Pairs with
// the chosen model and prints the survivors, so a prompt edit is judged by
// what it does to real creatures. Each run makes about ten paid calls, so
// every step before the run exists to avoid spending:
//
//   1. Hook input (scripts/lib/file-hook.ts). A save of any other file,
//      including another checkout's copy of the steering file, is skipped.
//   2. Prompt sync: the in-process `prompt:generate` + `prompt:check`
//      (`syncPromptModule`). It regenerates
//      packages/worker/src/generated/creature-codegen.prompt.ts so the
//      Worker's copy never lags the saved file. A missing file, unclosed
//      front matter or an empty body is an error (exit 1) and nothing runs.
//      This step runs even when no model is set, because keeping the
//      generated module in sync costs nothing.
//   3. Model: `config/model.json` (scripts/lib/model-config.ts). A hook has
//      no `MODEL_ID` in its environment, so the model chosen at checkpoint 7
//      is read from that committed file. While it is null the hook says so
//      and exits 0. A malformed file is an error (exit 1).
//   4. Debounce: a run that finished less than 60 s ago (recorded in the OS
//      temp dir, one file per checkout) skips this save, so a burst of saves
//      costs one run, not one per save.
//   5. Lock: a run in progress skips this save at once rather than waiting
//      for it and then spending again. Debounce is re-checked under the lock.
//   6. Run: `npm run phase0 -- --seed-pairs --model <id> --cap 0.25`. The
//      per-run cap of $0.25 is a quarter of the Phase 0 cap; the CLI's own
//      ledger enforces it (reserve-before-call, cost.ts) and its $1 ceiling
//      still applies. The npm script runs `node --env-file=.env`, so only
//      that child gets the key; this process never loads `.env`. The child is
//      stopped at 840 s, under the hook's 900 s timeout, so it cannot outlive
//      the hook and keep spending. Its finish time is recorded whatever the
//      outcome, because a failed run may still have spent.
//
// A skipped save is never silent: the report names why and gives the manual
// command. Exit status: 0 for a skip or a complete run; the CLI's status (1
// stopped or host error, 2 usage) when it was not complete; 1 for a broken
// prompt, a broken model config or a run stopped at the deadline; 2 for
// unusable hook input.

import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CREATURE_CODEGEN_PROMPT_PATH, PromptImportError } from "../../packages/worker/src/prompt-import.ts";
import { GENERATED_PROMPT_MODULE_PATH, syncPromptModule } from "./creature-prompt.ts";
import { acquireLock, canonical, displayPath, HookInputError, isRecord, parseHookInput, savedFilePath } from "./file-hook.ts";
import { MODEL_CONFIG_FROM_ROOT, ModelConfigError, readModelConfig } from "./model-config.ts";
import type { CommandResult } from "./run-command.ts";

export const PREFIX = "seed-pairs-on-save:";
/** Per-run cost cap passed to the CLI, in USD. */
export const HOOK_COST_CAP_USD = 0.25;
/** A run that finished less than this long ago skips the save. */
export const DEBOUNCE_MS = 60_000;
/** The child is stopped after this long, under the hook's 900 s timeout. */
export const RUN_DEADLINE_MS = 840_000;
/** A lock older than this is abandoned (the deadline plus margin). */
export const LOCK_STALE_MS = 20 * 60_000;

/** Runs the Phase 0 CLI with `args` from the repo root. */
export type Phase0Runner = (args: readonly string[], options: { readonly timeoutMs: number }) => Promise<CommandResult>;

export interface SeedPairsHookDeps {
  readonly repoRoot: string;
  /** Absolute path of the model config; normally `<repoRoot>/config/model.json`. */
  readonly modelConfigPath: string;
  /** Where the lock and last-run files live; normally the OS temp dir. */
  readonly stateDir: string;
  readonly runPhase0: Phase0Runner;
  /** Resolves a relative `file_path` when the input has no `cwd`. */
  readonly fallbackCwd: string;
  readonly now?: () => number;
}

export interface HookOutcome {
  readonly status: number;
  readonly report: string;
}

/** The CLI arguments for one hook run. */
export function phase0Args(modelId: string): readonly string[] {
  return ["--seed-pairs", "--model", modelId, "--cap", String(HOOK_COST_CAP_USD)];
}

function stateFileStem(repoRoot: string): string {
  return `its-alive-seed-pairs-hook-${createHash("sha256").update(canonical(repoRoot)).digest("hex").slice(0, 16)}`;
}

export function lockPath(deps: Pick<SeedPairsHookDeps, "repoRoot" | "stateDir">): string {
  return join(deps.stateDir, `${stateFileStem(deps.repoRoot)}.lock`);
}

export function lastRunPath(deps: Pick<SeedPairsHookDeps, "repoRoot" | "stateDir">): string {
  return join(deps.stateDir, `${stateFileStem(deps.repoRoot)}.last-run.json`);
}

/**
 * Epoch ms the last run finished, or undefined when there is no usable
 * record. A record in the future (the clock moved back) is ignored, so it can
 * never block runs indefinitely.
 */
export function lastRunFinishedAt(path: string, now: number): number | undefined {
  try {
    const record: unknown = JSON.parse(readFileSync(path, "utf8"));
    const finishedAt = isRecord(record) ? record.finishedAt : undefined;
    if (typeof finishedAt === "number" && Number.isFinite(finishedAt) && finishedAt <= now) return finishedAt;
  } catch {
    // Missing or unreadable: no debounce.
  }
  return undefined;
}

function recordFinish(path: string, record: { readonly finishedAt: number; readonly modelId: string; readonly status: number }): void {
  const temp = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record)}\n`);
  renameSync(temp, path);
}

function manualCommand(modelId: string): string {
  return `npm run phase0 -- ${phase0Args(modelId).map((arg) => (/^[\w./:@+-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(" ")}`;
}

function debounced(deps: SeedPairsHookDeps, now: number, modelId: string): HookOutcome | undefined {
  const finishedAt = lastRunFinishedAt(lastRunPath(deps), now);
  if (finishedAt === undefined || now - finishedAt >= DEBOUNCE_MS) return undefined;
  const ago = Math.round((now - finishedAt) / 1000);
  return {
    status: 0,
    report: `${PREFIX} skipped: a run finished ${String(ago)} s ago (debounce ${String(DEBOUNCE_MS / 1000)} s); no model call made. To test this version now: ${manualCommand(modelId)}`,
  };
}

export async function runSeedPairsHook(stdin: string, deps: SeedPairsHookDeps): Promise<HookOutcome> {
  const now = deps.now ?? Date.now;

  // 1. Hook input.
  let saved: string;
  try {
    saved = savedFilePath(parseHookInput(stdin), deps.fallbackCwd);
  } catch (error: unknown) {
    if (error instanceof HookInputError) return { status: 2, report: `${PREFIX} ${error.message}` };
    throw error;
  }
  if (canonical(saved) !== canonical(join(deps.repoRoot, CREATURE_CODEGEN_PROMPT_PATH))) {
    return { status: 0, report: `${PREFIX} skipped ${displayPath(saved, deps.repoRoot)}: not this repository's ${CREATURE_CODEGEN_PROMPT_PATH}.` };
  }

  // 2. Prompt sync.
  let sync: string;
  try {
    sync = syncPromptModule(deps.repoRoot) === "written" ? `regenerated ${GENERATED_PROMPT_MODULE_PATH}` : `${GENERATED_PROMPT_MODULE_PATH} is up to date`;
  } catch (error: unknown) {
    if (error instanceof PromptImportError) {
      return { status: 1, report: `${PREFIX} prompt import failed: ${error.message}. Fix the file and save again; no model call made.` };
    }
    throw error;
  }
  const lines = [`${PREFIX} ${sync}.`];

  // 3. Model.
  let modelId: string | null;
  try {
    modelId = readModelConfig(deps.modelConfigPath, displayPath(deps.modelConfigPath, deps.repoRoot)).modelId;
  } catch (error: unknown) {
    if (error instanceof ModelConfigError) return { status: 1, report: [...lines, `${PREFIX} ${error.message}; no model call made.`].join("\n") };
    throw error;
  }
  if (modelId === null) {
    lines.push(`${PREFIX} skipped the seed Pairs: no model is set in ${MODEL_CONFIG_FROM_ROOT} ("modelId": null; checkpoint 7 sets it). No model call made.`);
    return { status: 0, report: lines.join("\n") };
  }

  // 4. Debounce.
  const early = debounced(deps, now(), modelId);
  if (early !== undefined) return { status: 0, report: [...lines, early.report].join("\n") };

  // 5. Lock, without waiting. The lock's age is wall-clock time shared with
  // other processes, so it never uses the injected `now`.
  const release = await acquireLock(lockPath(deps), { waitMs: 0, pollMs: 1, staleAfterMs: LOCK_STALE_MS });
  if (release === undefined) {
    lines.push(`${PREFIX} skipped: another seed-pairs run is in progress; no model call made. When it finishes: ${manualCommand(modelId)}`);
    return { status: 0, report: lines.join("\n") };
  }
  try {
    const late = debounced(deps, now(), modelId);
    if (late !== undefined) return { status: 0, report: [...lines, late.report].join("\n") };

    // 6. Run.
    lines.push(`${PREFIX} running the seed Pairs with ${modelId}, cap $${HOOK_COST_CAP_USD.toFixed(2)}.`, "");
    let result: CommandResult | undefined;
    try {
      result = await deps.runPhase0(phase0Args(modelId), { timeoutMs: RUN_DEADLINE_MS });
    } finally {
      // Recorded even when the runner threw: a failed run may still have spent.
      recordFinish(lastRunPath(deps), { finishedAt: now(), modelId, status: result?.status ?? -1 });
    }
    lines.push(result.output.trimEnd(), "");
    if (result.timedOut) {
      lines.push(`${PREFIX} stopped the run before it finished (the ${String(RUN_DEADLINE_MS / 1000)} s deadline, or the hook was stopped); its survivors are incomplete.`);
      return { status: 1, report: lines.join("\n") };
    }
    lines.push(result.status === 0 ? `${PREFIX} seed Pairs complete.` : `${PREFIX} seed Pairs run needs attention (exit ${String(result.status)}).`);
    return { status: result.status, report: lines.join("\n") };
  } finally {
    release();
  }
}
