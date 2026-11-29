// Phase 0 CLI entry point (task 6.8). Start it only through its npm script,
// `npm run phase0 -- ...`, which runs `node --env-file=.env` so the
// OpenRouter key reaches this process's environment without any tool
// opening `.env`. The key is read once, by `requireOpenRouterKey`, wrapped in
// an `OpenRouterKey` and passed only to the OpenRouter client; sandbox
// children are started with `env: {}` and never see it.
//
// Usage, modes and exit statuses: see cli.ts.

import { fileURLToPath } from "node:url";

import { OpenRouterKey } from "@its-alive/shared";

import { requireOpenRouterKey } from "../lib/openrouter-key.ts";
import { UsageError, parsePhase0Args, runPhase0 } from "./cli.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

async function main(): Promise<number> {
  let command;
  try {
    // npm runs scripts from the repo root; INIT_CWD is where the user typed the command.
    command = parsePhase0Args(process.argv.slice(2), repoRoot, process.env.INIT_CWD ?? process.cwd());
  } catch (error: unknown) {
    if (error instanceof UsageError) {
      console.error(error.message);
      return 2;
    }
    throw error;
  }
  const outcome = await runPhase0(command, {
    repoRoot,
    out: process.stdout,
    err: process.stderr,
    key: () => new OpenRouterKey(requireOpenRouterKey()),
  });
  return outcome.exitCode;
}

process.exitCode = await main();
