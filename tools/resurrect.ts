// Resurrect_Script (R7): re-tests Catalog_Entries live and refreshes their
// Fossil and Second_Sample. Needs no secrets. See lib/resurrect-cli.ts for
// usage and exit statuses, and lib/retest.ts for what a re-test does.

import { fileURLToPath } from "node:url";
import { parseResurrectArgs, UsageError } from "./lib/resurrect-cli.ts";
import { formatReport, formatSummary, retestEntries } from "./lib/retest.ts";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

async function main(): Promise<number> {
  let command;
  try {
    // npm runs scripts from the repo root; INIT_CWD is where the user typed the command.
    command = parseResurrectArgs(process.argv.slice(2), repoRoot, process.env.INIT_CWD ?? process.cwd());
  } catch (error: unknown) {
    if (error instanceof UsageError) {
      console.error(error.message);
      return 2;
    }
    throw error;
  }
  const reports = await retestEntries(command.entries, command, (report) => {
    console.log(`${formatReport(report)}\n`);
  });
  if (reports.length > 1) console.log(formatSummary(reports));
  return reports.every((report) => report.asExpected) ? 0 : 1;
}

process.exitCode = await main();
