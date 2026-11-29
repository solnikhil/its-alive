// Entry point of the File Save hook `.kiro/hooks/seed-pairs-on-prompt-save.json`
// (task 6.9, R42.1, R42.3): when `.kiro/steering/creature-codegen.md` is
// saved, regenerate the Worker's prompt module and, once checkpoint 7 has set
// a model in `config/model.json`, re-run the recorded Phase 0 Pairs with it
// (`npm run phase0 -- --seed-pairs --model <id> --cap 0.25`) and print the
// survivors. See scripts/lib/seed-pairs-hook.ts for every step and why.
//
// Usage (Kiro pipes the hook input JSON to stdin):
//   npm run --silent hook:seed-pairs-on-save [-- --model-config <path>]
//
// `--model-config` reads another model config file, so the hook can be
// exercised without editing `config/model.json`.
//
// Key handling. This process is started without `--env-file` and never loads
// `.env`; only the Phase 0 child does, through its own npm script.
//
// Output. Per kiro.dev/docs/hooks/actions, exit 0 adds stdout to the agent's
// context and any other exit sends stderr to the agent as a hook error. The
// report always goes to stdout and, on a non-zero exit, to stderr as well.

import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readAll } from "../lib/file-hook.ts";
import { MODEL_CONFIG_FROM_ROOT } from "../lib/model-config.ts";
import { npmScriptCommand, runCommand } from "../lib/run-command.ts";
import { runSeedPairsHook } from "../lib/seed-pairs-hook.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

const { values } = parseArgs({ args: process.argv.slice(2), strict: true, options: { "model-config": { type: "string" } } });
const modelConfigPath =
  values["model-config"] === undefined ? join(repoRoot, MODEL_CONFIG_FROM_ROOT) : resolve(process.env.INIT_CWD ?? process.cwd(), values["model-config"]);

// If Kiro (or a user) stops the hook, stop the Phase 0 child's process group
// with it rather than leave it making paid calls.
const stopRun = new AbortController();
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.once(signal, () => {
    stopRun.abort();
  });
}

const { status, report } = await runSeedPairsHook(await readAll(process.stdin), {
  repoRoot,
  modelConfigPath,
  stateDir: tmpdir(),
  fallbackCwd: process.cwd(),
  runPhase0: (args, options) =>
    runCommand(npmScriptCommand("phase0", args), { cwd: repoRoot, timeoutMs: options.timeoutMs, signal: stopRun.signal }),
});
process.stdout.write(`${report}\n`);
if (status !== 0) process.stderr.write(`${report}\n`);
process.exitCode = status;
