// Vitest global setup: refuses to run the suite on a Node older than the
// repository's requirement, with one message, instead of letting the sandbox
// tests fail one by one (on Node 24, 34 of them failed with host errors).
// Covers `npm test`, `npm run test:props` and the PostTaskExec hook.

import { fileURLToPath } from "node:url";
import { nodeVersionProblem, readNodeRequirement } from "./lib/node-version.ts";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

export default function setup(): void {
  const problem = nodeVersionProblem(process.versions.node, readNodeRequirement(repoRoot), process.execPath);
  if (problem !== undefined) throw new Error(problem);
}
