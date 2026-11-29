// check:secrets — fails when an OpenRouter key appears in a staged file or in
// the built front-end output (Requirement 29.2).
//
// What is scanned:
//   * staged files: the index copy (`git cat-file blob :path`), which is what
//     a commit would contain, not the working-tree copy;
//   * built output: every file under the `dist/` directories listed below.
//
// What is never read: any `.env*` or `.dev.vars*` file. Such a path being
// staged is reported as a failure by name alone, without opening it.
//
// Usage: node scripts/check-no-secrets.ts [--staged-only | --build-only]

import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { git, repoRoot, splitNul } from "./lib/git.ts";
import { findOpenRouterKeys, isSecretFilePath } from "./lib/secret-scan.ts";

const BUILD_DIRS = ["dist", "packages/page/dist", "packages/frame/dist", "packages/worker/dist"];

interface Finding {
  where: string;
  detail: string;
}

function scanText(where: string, text: string, findings: Finding[]): void {
  for (const match of findOpenRouterKeys(text)) {
    findings.push({
      where: `${where}:${match.line}:${match.column}`,
      detail: `OpenRouter key pattern ${match.redacted}`,
    });
  }
}

function scanStaged(root: string, findings: Finding[]): number {
  const paths = splitNul(git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], root));
  for (const path of paths) {
    if (isSecretFilePath(path)) {
      findings.push({ where: `staged ${path}`, detail: "secret file is staged (not opened)" });
      continue;
    }
    const contents = git(["cat-file", "blob", `:${path}`], root);
    scanText(`staged ${path}`, contents.toString("latin1"), findings);
  }
  return paths.length;
}

function* walkFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* walkFiles(full);
    else if (entry.isFile()) yield full;
  }
}

function scanBuild(root: string, findings: Finding[]): number {
  let count = 0;
  for (const dir of BUILD_DIRS) {
    const full = join(root, dir);
    if (!existsSync(full) || !lstatSync(full).isDirectory()) continue;
    for (const file of walkFiles(full)) {
      const rel = relative(root, file);
      if (isSecretFilePath(rel)) {
        findings.push({ where: `built ${rel}`, detail: "secret file in build output (not opened)" });
        continue;
      }
      // latin1 maps every byte to one char, so binary assets scan without
      // decoding errors and ASCII key bytes still match.
      scanText(`built ${rel}`, readFileSync(file).toString("latin1"), findings);
      count += 1;
    }
  }
  return count;
}

function main(argv: readonly string[]): number {
  const stagedOnly = argv.includes("--staged-only");
  const buildOnly = argv.includes("--build-only");
  if (stagedOnly && buildOnly) {
    console.error("check:secrets: pass at most one of --staged-only and --build-only");
    return 2;
  }

  const root = repoRoot();
  const findings: Finding[] = [];
  const staged = buildOnly ? 0 : scanStaged(root, findings);
  const built = stagedOnly ? 0 : scanBuild(root, findings);

  if (findings.length > 0) {
    console.error("check:secrets: FAILED. Remove these before committing or deploying:");
    for (const finding of findings) console.error(`  ${finding.where}  ${finding.detail}`);
    return 1;
  }
  console.log(
    `check:secrets: ok (${staged} staged file(s), ${built} built file(s) scanned; no OpenRouter key found)`,
  );
  return 0;
}

process.exitCode = main(process.argv.slice(2));
