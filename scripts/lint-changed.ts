// lint:changed — runs ESLint on files changed against HEAD (used by the Agent
// Stop hook). Handles a repository with no commits yet, an empty change set,
// and files ESLint ignores, without failing on any of them.
//
// Changed files are:
//   * with a HEAD: tracked files that differ from HEAD (staged or not), plus
//     untracked files that are not git-ignored;
//   * without a HEAD: every tracked or untracked, non-ignored file.

import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { ESLint } from "eslint";
import { git, hasHead, repoRoot, splitNul } from "./lib/git.ts";
import { isSecretFilePath } from "./lib/secret-scan.ts";

const LINTABLE = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

function changedFiles(root: string): string[] {
  const paths = hasHead(root)
    ? [
        ...splitNul(git(["diff", "--name-only", "--diff-filter=ACMR", "-z", "HEAD"], root)),
        ...splitNul(git(["ls-files", "--others", "--exclude-standard", "-z"], root)),
      ]
    : splitNul(git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"], root));

  return [...new Set(paths)]
    .filter((path) => LINTABLE.has(extname(path)))
    .filter((path) => !isSecretFilePath(path))
    .filter((path) => existsSync(join(root, path)))
    .sort();
}

async function main(): Promise<number> {
  const root = repoRoot();
  const candidates = changedFiles(root);
  const eslint = new ESLint({ cwd: root, warnIgnored: false, errorOnUnmatchedPattern: false });

  const files: string[] = [];
  for (const path of candidates) {
    if (!(await eslint.isPathIgnored(join(root, path)))) files.push(path);
  }

  if (files.length === 0) {
    console.log("lint:changed: no changed files to lint");
    return 0;
  }

  const results = await eslint.lintFiles(files);
  const formatter = await eslint.loadFormatter("stylish");
  const output = await formatter.format(results);
  if (output !== "") console.log(output);

  const errors = results.reduce((sum, result) => sum + result.errorCount + result.fatalErrorCount, 0);
  console.log(`lint:changed: linted ${files.length} file(s), ${errors} error(s)`);
  return errors > 0 ? 1 : 0;
}

process.exitCode = await main();
