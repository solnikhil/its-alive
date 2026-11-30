// The Phase 2 gate script (task 23.2, checkpoint task 24):
//
//   npm run gate -- <base URL> [--out <results file>] [--pairs <pairs file>] [--restart]
//
// Runs the 10 Phase 0 Pairs recorded in docs/phase0/pairs.json through the
// run screen of the deployment at <base URL>, in Chromium, one Pair at a
// time, the way a visitor would (tools/lib/gate-driver.ts), and prints the
// ALIVE count, the failed checks and the repairs (tools/lib/gate.ts). Each
// Run's result is written to the results file (default
// docs/phase2/gate-results.json) as soon as it ends, so a gate stopped by
// the quota, the OpenRouter key's credit cap, a browser that cannot run the
// Locked_Frame or a Run that never ended continues from the first pending
// Pair when the same command runs again. `--restart` starts a new set of
// results (the call ledger is kept, because those calls were spent).
//
// The script never starts a Run without a whole Run's worth of model calls
// left in today's budget (tools/lib/gate.ts "Limits"). It needs Playwright's
// Chromium (`npx playwright install chromium`).
//
// Exit 0 when every Pair has a result, 3 when the gate stopped with Pairs
// pending, 2 on bad usage, 1 on any other failure.

import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium } from "@playwright/test";
import { MAX_MODEL_CALLS_PER_RUN } from "@its-alive/shared";
import { writeFilesAtomically } from "../lib/atomic-write.ts";
import {
  GATE_DAILY_CALL_BUDGET,
  GATE_USAGE,
  GateFileError,
  GateUsageError,
  formatReport,
  loadGatePairs,
  parseGateArgs,
  parseGateFile,
  pendingPairs,
  planNextRun,
  readObservation,
  recordRun,
  resumeGateFile,
  serialiseGateFile,
  type GateFile,
  type GateStop,
} from "../lib/gate.ts";
import { runPairOnScreen } from "../lib/gate-driver.ts";
import { SmokeUsageError, normaliseBaseUrl } from "../lib/smoke.ts";

const ROOT = join(import.meta.dirname, "../..");

function fromRoot(path: string): string {
  return isAbsolute(path) ? path : join(ROOT, path);
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

async function main(argv: readonly string[]): Promise<number> {
  let baseUrl: string;
  let args;
  try {
    args = parseGateArgs(argv);
    baseUrl = normaliseBaseUrl(args.baseUrl);
  } catch (error: unknown) {
    if (!(error instanceof GateUsageError || error instanceof SmokeUsageError)) throw error;
    console.error(`gate: ${error.message}\n${GATE_USAGE}`);
    return 2;
  }

  const outPath = fromRoot(args.out);
  let file: GateFile;
  let pairs;
  try {
    pairs = loadGatePairs(await readIfExists(fromRoot(args.pairs)), args.pairs);
    const existingText = await readIfExists(outPath);
    file = resumeGateFile(existingText === null ? null : parseGateFile(existingText, args.out, pairs), baseUrl, pairs, args.restart);
  } catch (error: unknown) {
    if (!(error instanceof GateUsageError || error instanceof GateFileError)) throw error;
    console.error(`gate: ${error.message}`);
    return 2;
  }

  console.log(`gate: ${baseUrl}; ${String(pendingPairs(file, pairs).length)} of ${String(pairs.pairs.length)} Pairs pending; results in ${args.out}`);
  const browser = await chromium.launch();
  let stop: GateStop | null = null;
  try {
    for (const pair of pendingPairs(file, pairs)) {
      const plan = planNextRun(file, new Date());
      if (!plan.ok) {
        stop = {
          reason: "budget",
          detail: `the gate's Runs may have made ${String(plan.usedToday)} model calls today (UTC); a Run can make ${String(MAX_MODEL_CALLS_PER_RUN)} and the gate plans within ${String(GATE_DAILY_CALL_BUDGET)} a day. The quota opens again at ${plan.opensAt.toISOString()}`,
        };
        break;
      }
      console.log(`gate: Pair ${String(pair.index)}: ${pair.a} × ${pair.b}…`);
      const context = await browser.newContext();
      let recorded;
      try {
        const page = await context.newPage();
        const ranAt = new Date();
        const raw = await runPairOnScreen(page, `${baseUrl}/`, pair);
        recorded = recordRun(file, pair, readObservation(raw), ranAt);
      } finally {
        await context.close();
      }
      file = recorded.file;
      await writeFilesAtomically([{ path: outPath, text: serialiseGateFile(file) }]);
      if (recorded.stop !== null) {
        stop = recorded.stop;
        break;
      }
    }
  } finally {
    await browser.close();
  }

  for (const line of formatReport(file, pairs, stop)) console.log(line);
  return pendingPairs(file, pairs).length === 0 ? 0 : 3;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error: unknown) {
  console.error(`gate: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  process.exitCode = 1;
}
