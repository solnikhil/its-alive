// The hook's entry point with hook input piped to stdin, as Kiro runs it.
// Each case is one that never reaches the Phase 0 CLI: the model config is a
// temporary file with "modelId": null, so no case can make a model call.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const entry = join(repoRoot, "scripts/hooks/seed-pairs-on-save.ts");

let dir: string;
let config: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "seed-pairs-entry-"));
  config = join(dir, "model.json");
  writeFileSync(config, JSON.stringify({ modelId: null }));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function pipe(stdin: string): { status: number | null; stdout: string; stderr: string } {
  const env = { ...process.env };
  delete env.OPENROUTER_API_KEY;
  const result = spawnSync(process.execPath, [entry, "--model-config", config], { cwd: repoRoot, input: stdin, encoding: "utf8", env, timeout: 30_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("seed-pairs-on-save entry point", () => {
  it("syncs the prompt module and skips the run when no model is set", () => {
    const result = pipe(JSON.stringify({ session_id: "s", hook_event_name: "PostFileSave", cwd: repoRoot, file_path: ".kiro/steering/creature-codegen.md" }));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("creature-codegen.prompt.ts");
    expect(result.stdout).toContain("no model is set");
    expect(result.stderr).toBe("");
  });

  it("skips a save of another file", () => {
    const result = pipe(JSON.stringify({ hook_event_name: "PostFileSave", cwd: repoRoot, file_path: "README.md" }));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("skipped README.md");
  });

  it("exits 2 with the reason on stdout and stderr for unusable input", () => {
    const result = pipe("{not json");
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("hook input is not JSON");
    expect(result.stderr).toContain("hook input is not JSON");
  });
});
