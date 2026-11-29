// check-csp-hashes (task 13.2, R15.5, R15.7): the last step of
// `npm run build`. Fails when the Frame_Policy hashes in public/_headers
// differ from the built Locked_Frame's inline script and stylesheet (printing
// expected and actual), when the policy or the Page's iframe sandbox
// attribute holds any token beyond R15.2 and R15.3 (naming it), or when the
// built assets do not carry the frame and _headers unchanged. See
// scripts/lib/csp-check.ts. After an intended frame change, run
// `npm run csp:update`.
//
// Usage: node scripts/check-csp-hashes.ts [--root <dir>]
//   --root  check another checkout's files (the tests use a copy)

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { checkCsp } from "./lib/csp-check.ts";
import type { SourceText } from "./lib/iframe-embed.ts";

const rootIndex = process.argv.indexOf("--root");
const root = rootIndex >= 0 ? resolve(process.argv[rootIndex + 1] ?? ".") : join(import.meta.dirname, "..");

function readIfPresent(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

function* pageSourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* pageSourceFiles(full);
    else if (entry.isFile() && /\.(ts|tsx|js|jsx|mts|cts|html)$/.test(entry.name) && !/\.(test|spec)\.[a-z]+$/.test(entry.name)) yield full;
  }
}

const pageSources: SourceText[] = [join(root, "packages/page/index.html"), ...pageSourceFiles(join(root, "packages/page/src"))].map((path) => ({
  path: relative(root, path),
  text: readFileSync(path, "utf8"),
}));

const result = await checkCsp({
  headers: readFileSync(join(root, "public/_headers"), "utf8"),
  servedHeaders: readIfPresent(join(root, "packages/page/dist/_headers")),
  frameDocument: readIfPresent(join(root, "packages/frame/dist/frame.html")),
  servedFrameDocument: readIfPresent(join(root, "packages/page/dist/frame.html")),
  pageSources,
});

if (result.problems.length > 0) {
  console.error("check-csp-hashes: FAILED");
  for (const problem of result.problems) console.error(`  - ${problem}`);
  if (result.hashes !== undefined) {
    console.error(`  The built frame's hashes are script-src '${result.hashes.script}' and style-src '${result.hashes.style}'.`);
    console.error("  If the frame change is intended, run `npm run csp:update`. Never loosen the Frame_Policy or the sandbox attribute.");
  }
  process.exitCode = 1;
} else {
  console.log(
    `check-csp-hashes: ok (Frame_Policy on /frame is R15.3 verbatim with script-src '${result.hashes?.script ?? ""}' and style-src '${result.hashes?.style ?? ""}'; ${result.embeds} iframe embed(s) carry exactly sandbox="allow-scripts" referrerpolicy="no-referrer")`,
  );
}
