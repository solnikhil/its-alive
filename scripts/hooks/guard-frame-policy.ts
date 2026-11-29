// PreToolUse hook entry (task 13.3): reads the tool call JSON from stdin and
// exits 2 with the reason on stderr when the write would loosen the sandbox,
// 0 otherwise. The decision is scripts/lib/frame-policy-guard.ts. Wired by
// .kiro/hooks/guard-frame-policy.json as
// `npm run --silent check:node && npm run --silent hook:guard-frame-policy`.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonical, readAll } from "../lib/file-hook.ts";
import { decide } from "../lib/frame-policy-guard.ts";

const root = canonical(join(import.meta.dirname, "../.."));

const decision = decide(await readAll(process.stdin), {
  root,
  cwd: process.cwd(),
  canonical,
  readFile: (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
});
if (decision.exitCode !== 0) console.error(decision.message);
process.exitCode = decision.exitCode;
