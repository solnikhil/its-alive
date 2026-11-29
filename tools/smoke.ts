// The deployed smoke script (task 14.1): `npm run smoke -- <base URL>`.
// Runs tools/lib/smoke.ts against a deployment (checkpoint task 16) or a
// local `wrangler dev` (http://localhost:8787) and prints one line per check.
// Exit 0 when every check passes, 1 when any fails, 2 on bad usage.

import { SmokeUsageError, normaliseBaseUrl, runSmoke } from "./lib/smoke.ts";

async function main(argv: readonly string[]): Promise<number> {
  const [url, ...rest] = argv;
  if (url === undefined || rest.length > 0) {
    console.error("usage: npm run smoke -- <base URL>   (for example https://its-alive.example.com)");
    return 2;
  }
  let base: string;
  try {
    base = normaliseBaseUrl(url);
  } catch (error: unknown) {
    if (!(error instanceof SmokeUsageError)) throw error;
    console.error(`smoke: ${error.message}`);
    return 2;
  }
  console.log(`smoke: ${base}`);
  const checks = await runSmoke(base, (input, init) => fetch(input, init));
  for (const result of checks) console.log(`  ${result.ok ? "ok  " : "FAIL"} ${result.name}: ${result.detail}`);
  const failed = checks.filter((result) => !result.ok).length;
  console.log(failed === 0 ? "smoke: all checks passed" : `smoke: ${failed} check(s) failed`);
  return failed === 0 ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
