// Node side of the build-time prompt import (R42; task 6.5).
//
// Reads `.kiro/steering/creature-codegen.md` and hands it to the pure
// `importCreatureCodegenPrompt` in packages/worker/src/prompt-import.ts. Used
// by `scripts/generate-creature-prompt.ts` (the build step that writes the
// Worker's generated module) and by the Phase 0 CLI, which reads the file
// live so a just-saved prompt is the one it tests.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CREATURE_CODEGEN_PROMPT_PATH,
  importCreatureCodegenPrompt,
  renderCreatureCodegenPromptModule,
} from "../../packages/worker/src/prompt-import.ts";

/** Repo-relative path of the generated module the Worker imports. */
export const GENERATED_PROMPT_MODULE_PATH = "packages/worker/src/generated/creature-codegen.prompt.ts";

/**
 * Reads the steering file under `repoRoot` and returns the
 * Creature_Codegen_Prompt. Throws `PromptImportError` naming the file when it
 * is missing or its body is empty (R42.2).
 */
export function readCreatureCodegenPrompt(repoRoot: string): string {
  const file = join(repoRoot, CREATURE_CODEGEN_PROMPT_PATH);
  const text = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  return importCreatureCodegenPrompt(text, CREATURE_CODEGEN_PROMPT_PATH);
}

/** The generated module source for the steering file under `repoRoot`. */
export function expectedPromptModule(repoRoot: string): string {
  return renderCreatureCodegenPromptModule(readCreatureCodegenPrompt(repoRoot));
}
