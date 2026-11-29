import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CREATURE_CODEGEN_PROMPT_PATH } from "../../packages/worker/src/prompt-import.ts";
import { expectedPromptModule, GENERATED_PROMPT_MODULE_PATH, readCreatureCodegenPrompt } from "./creature-prompt.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("readCreatureCodegenPrompt", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function tempRoot(): string {
    const dir = mkdtempSync(join(tmpdir(), "prompt-import-"));
    dirs.push(dir);
    return dir;
  }

  it("fails naming the file when it is missing", () => {
    expect(() => readCreatureCodegenPrompt(tempRoot())).toThrow(`${CREATURE_CODEGEN_PROMPT_PATH}: the creature-codegen steering file is missing`);
  });

  it("fails naming the file when its body is empty", () => {
    const root = tempRoot();
    const file = join(root, CREATURE_CODEGEN_PROMPT_PATH);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "---\ninclusion: always\n---\n\n");
    expect(() => readCreatureCodegenPrompt(root)).toThrow(`${CREATURE_CODEGEN_PROMPT_PATH}: the creature-codegen steering file has an empty body`);
  });

  it("reads the real steering file's body", () => {
    const text = readFileSync(join(repoRoot, CREATURE_CODEGEN_PROMPT_PATH), "utf8");
    const body = readCreatureCodegenPrompt(repoRoot);
    expect(text.endsWith(body)).toBe(true);
    expect(body).not.toContain("fileMatchPattern");
  });
});

describe("the committed generated module", () => {
  it("matches the steering file (run `npm run prompt:generate` if this fails)", () => {
    expect(readFileSync(join(repoRoot, GENERATED_PROMPT_MODULE_PATH), "utf8")).toBe(expectedPromptModule(repoRoot));
  });
});
