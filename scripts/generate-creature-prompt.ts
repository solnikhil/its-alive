// prompt:generate — build-time prompt import (R42.1, R42.2; task 6.5).
//
// Reads `.kiro/steering/creature-codegen.md`, strips its front matter and
// writes the body into packages/worker/src/generated/creature-codegen.prompt.ts,
// which the Worker bundles. Exits 1 with a message naming the file when the
// file is missing or its body is empty. Runs as part of `npm run build`.
//
// Usage: node scripts/generate-creature-prompt.ts [--check]
//   --check  write nothing; exit 1 if the generated module is missing or stale.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PromptImportError } from "../packages/worker/src/prompt-import.ts";
import { expectedPromptModule, GENERATED_PROMPT_MODULE_PATH } from "./lib/creature-prompt.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const target = join(root, GENERATED_PROMPT_MODULE_PATH);

let source: string;
try {
  source = expectedPromptModule(root);
} catch (error) {
  if (error instanceof PromptImportError) {
    console.error(`Prompt import failed: ${error.message}`);
    process.exit(1);
  }
  throw error;
}

const current = existsSync(target) ? readFileSync(target, "utf8") : undefined;
if (check) {
  if (current !== source) {
    console.error(`${GENERATED_PROMPT_MODULE_PATH} is ${current === undefined ? "missing" : "stale"}; run \`npm run prompt:generate\`.`);
    process.exit(1);
  }
  console.log(`${GENERATED_PROMPT_MODULE_PATH} is up to date.`);
} else if (current === source) {
  console.log(`${GENERATED_PROMPT_MODULE_PATH} is up to date.`);
} else {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, source);
  console.log(`Wrote ${GENERATED_PROMPT_MODULE_PATH}.`);
}
