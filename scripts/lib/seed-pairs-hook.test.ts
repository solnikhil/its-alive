// Tests for the seed-pairs File Save hook core (task 6.9). Every test runs in
// a temporary repo root with a real steering file, a real model config and a
// real lock and last-run file; only the Phase 0 CLI is replaced, by a runner
// that records its calls, so no test can make a model call.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GENERATED_PROMPT_MODULE_PATH } from "./creature-prompt.ts";
import { acquireLock } from "./file-hook.ts";
import type { CommandResult } from "./run-command.ts";
import {
  DEBOUNCE_MS,
  lastRunPath,
  lockPath,
  RUN_DEADLINE_MS,
  runSeedPairsHook,
  type Phase0Runner,
  type SeedPairsHookDeps,
} from "./seed-pairs-hook.ts";

const STEERING = ".kiro/steering/creature-codegen.md";
const MODEL = "test-vendor/test-model";

let root: string;
let stateDir: string;
let clock: number;
let calls: { args: readonly string[]; timeoutMs: number }[];

function write(relative: string, text: string): void {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function setModel(modelId: string | null): void {
  write("config/model.json", JSON.stringify({ modelId }));
}

function recordingRunner(result: CommandResult = { status: 0, output: "2/10 ALIVE\n", timedOut: false }): Phase0Runner {
  return (args, options) => {
    calls.push({ args, timeoutMs: options.timeoutMs });
    return Promise.resolve(result);
  };
}

function deps(runPhase0: Phase0Runner = recordingRunner()): SeedPairsHookDeps {
  return { repoRoot: root, modelConfigPath: join(root, "config/model.json"), stateDir, runPhase0, fallbackCwd: root, now: () => clock };
}

function saveInput(relative: string = STEERING): string {
  return JSON.stringify({ session_id: "s1", hook_event_name: "PostFileSave", cwd: root, file_path: join(root, relative) });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "seed-pairs-repo-"));
  stateDir = mkdtempSync(join(tmpdir(), "seed-pairs-state-"));
  clock = 1_800_000_000_000;
  calls = [];
  write(STEERING, "---\ninclusion: manual\n---\nWrite a creature.\n");
  setModel(null);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

describe("runSeedPairsHook", () => {
  it("skips with a clear message and makes no call while no model is set, but still syncs the prompt module", async () => {
    const outcome = await runSeedPairsHook(saveInput(), deps());
    expect(outcome.status).toBe(0);
    expect(outcome.report).toContain("no model is set in config/model.json");
    expect(outcome.report).toContain("No model call made");
    expect(calls).toEqual([]);
    expect(readFileSync(join(root, GENERATED_PROMPT_MODULE_PATH), "utf8")).toContain(JSON.stringify("Write a creature.\n"));
  });

  it.each([
    ["an empty body", "---\ninclusion: manual\n---\n  \n"],
    ["front matter that never closes", "---\ninclusion: manual\nWrite a creature.\n"],
  ])("fails with no call and no module write for a prompt with %s", async (_label, text) => {
    write(STEERING, text);
    setModel(MODEL);
    const outcome = await runSeedPairsHook(saveInput(), deps());
    expect(outcome.status).toBe(1);
    expect(outcome.report).toContain("prompt import failed");
    expect(outcome.report).toContain(STEERING);
    expect(calls).toEqual([]);
    expect(existsSync(join(root, GENERATED_PROMPT_MODULE_PATH))).toBe(false);
  });

  it("runs the CLI in seed-pairs mode with the configured model, the $0.25 cap and the deadline", async () => {
    setModel(MODEL);
    const outcome = await runSeedPairsHook(saveInput(), deps());
    expect(calls).toEqual([{ args: ["--seed-pairs", "--model", MODEL, "--cap", "0.25"], timeoutMs: RUN_DEADLINE_MS }]);
    expect(outcome.status).toBe(0);
    expect(outcome.report).toContain("2/10 ALIVE");
    expect(JSON.parse(readFileSync(lastRunPath(deps()), "utf8"))).toEqual({ finishedAt: clock, modelId: MODEL, status: 0 });
  });

  it("debounces a save within 60 s of the last run and runs again after", async () => {
    setModel(MODEL);
    await runSeedPairsHook(saveInput(), deps());
    clock += DEBOUNCE_MS - 1;
    const skipped = await runSeedPairsHook(saveInput(), deps());
    expect(skipped.status).toBe(0);
    expect(skipped.report).toContain("debounce");
    expect(skipped.report).toContain(`npm run phase0 -- --seed-pairs --model ${MODEL} --cap 0.25`);
    expect(calls).toHaveLength(1);
    clock += 1;
    await runSeedPairsHook(saveInput(), deps());
    expect(calls).toHaveLength(2);
  });

  it("ignores a last-run record from the future", async () => {
    setModel(MODEL);
    writeFileSync(lastRunPath(deps()), JSON.stringify({ finishedAt: clock + 5_000, modelId: MODEL, status: 0 }));
    await runSeedPairsHook(saveInput(), deps());
    expect(calls).toHaveLength(1);
  });

  it("skips at once, with no call, while another run holds the lock", async () => {
    setModel(MODEL);
    const held = await acquireLock(lockPath(deps()), { waitMs: 0, pollMs: 1, staleAfterMs: 60_000 });
    expect(held).toBeTypeOf("function");
    try {
      const outcome = await runSeedPairsHook(saveInput(), deps());
      expect(outcome.status).toBe(0);
      expect(outcome.report).toContain("another seed-pairs run is in progress");
      expect(calls).toEqual([]);
    } finally {
      held?.();
    }
  });

  it("lets only one of two concurrent saves call the CLI", async () => {
    setModel(MODEL);
    let finish: (result: CommandResult) => void = () => undefined;
    const slow: Phase0Runner = (args, options) => {
      calls.push({ args, timeoutMs: options.timeoutMs });
      return new Promise((settle) => (finish = settle));
    };
    const first = runSeedPairsHook(saveInput(), deps(slow));
    await new Promise((settle) => setTimeout(settle, 10));
    const second = await runSeedPairsHook(saveInput(), deps(slow));
    finish({ status: 0, output: "", timedOut: false });
    expect((await first).status).toBe(0);
    expect(second.report).toContain("in progress");
    expect(calls).toHaveLength(1);
    expect(existsSync(lockPath(deps()))).toBe(false);
  });

  it("passes on the CLI's failure status and reports a run stopped at the deadline", async () => {
    setModel(MODEL);
    const stopped = await runSeedPairsHook(saveInput(), deps(recordingRunner({ status: 1, output: "Stopped: cost cap.\n", timedOut: false })));
    expect(stopped.status).toBe(1);
    expect(stopped.report).toContain("needs attention (exit 1)");
    clock += DEBOUNCE_MS;
    const late = await runSeedPairsHook(saveInput(), deps(recordingRunner({ status: 1, output: "", timedOut: true })));
    expect(late.status).toBe(1);
    expect(late.report).toContain("stopped the run before it finished");
  });

  it("records the finish time even when the runner throws, so a failed run still debounces", async () => {
    setModel(MODEL);
    const throwing: Phase0Runner = () => Promise.reject(new Error("spawn npm ENOENT"));
    await expect(runSeedPairsHook(saveInput(), deps(throwing))).rejects.toThrow("ENOENT");
    expect(JSON.parse(readFileSync(lastRunPath(deps()), "utf8"))).toMatchObject({ finishedAt: clock, status: -1 });
    expect(existsSync(lockPath(deps()))).toBe(false);
  });

  it("fails with no call when the model config is malformed", async () => {
    write("config/model.json", JSON.stringify({ modelID: MODEL }));
    const outcome = await runSeedPairsHook(saveInput(), deps());
    expect(outcome.status).toBe(1);
    expect(outcome.report).toContain('unknown keys: "modelID"');
    expect(calls).toEqual([]);
  });

  it("skips other files without touching the prompt module, and rejects unusable input", async () => {
    setModel(MODEL);
    write("other/creature-codegen.md", "---\n---\nx\n");
    const other = await runSeedPairsHook(saveInput("other/creature-codegen.md"), deps());
    expect(other.status).toBe(0);
    expect(other.report).toContain("skipped other/creature-codegen.md");
    expect(existsSync(join(root, GENERATED_PROMPT_MODULE_PATH))).toBe(false);
    expect((await runSeedPairsHook("not json", deps())).status).toBe(2);
    expect(calls).toEqual([]);
  });
});
