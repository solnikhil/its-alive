// check:node — exits 1 with one clear message when the running Node is older
// than the repository's requirement (.nvmrc and package.json engines.node,
// which must agree). npm enforces `engines` only on install (engine-strict in
// .npmrc), so Kiro hook commands run this first; see scripts/lib/node-version.ts.
//
// Prints nothing on success, so a hook's stdout stays clean (a Stop hook
// reads stdout as a JSON decision). Failure goes to stderr.

import { fileURLToPath } from "node:url";
import { NodeRequirementError, nodeVersionProblem, readNodeRequirement } from "./lib/node-version.ts";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

function main(): number {
  try {
    const problem = nodeVersionProblem(process.versions.node, readNodeRequirement(repoRoot), process.execPath);
    if (problem === undefined) return 0;
    console.error(`check:node: ${problem}`);
    return 1;
  } catch (error) {
    if (error instanceof NodeRequirementError) {
      console.error(`check:node: ${error.message}`);
      return 2;
    }
    throw error;
  }
}

process.exitCode = main();
