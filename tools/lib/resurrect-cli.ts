// Argument handling for the Resurrect_Script (tools/resurrect.ts).
//
// Usage: npm run resurrect -- <id>... | --all | --from-path <path>
//                             [--update-alive] [--fossil-dir <dir>]
//
// `--from-path` takes a file the re-test hook (task 3.8) reports as saved:
// entries.ts re-tests every entry; `fossils/<id>.<kind>.json` re-tests that
// id. `--fossil-dir` writes samples somewhere other than the repository's
// fossils directory, for smoke runs.
//
// Exit status: 0 when every entry is as expected (each Live_Card refreshed,
// each Dead_Card still dead), 1 when any entry needs attention, 2 for a usage
// error or an unknown id (R7.5).

import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  CATALOG,
  CATALOG_ENTRIES_FROM_ROOT,
  CATALOG_IDS,
  FOSSIL_DIR_FROM_ROOT,
  getCatalogEntry,
  parseFossilFileName,
  type CatalogEntry,
} from "@its-alive/shared";

export const USAGE =
  "Usage: npm run resurrect -- <id>... | --all | --from-path <path> [--update-alive] [--fossil-dir <dir>]";

export interface ResurrectCommand {
  readonly entries: readonly CatalogEntry[];
  readonly updateAlive: boolean;
  readonly fossilDir: string;
  readonly entriesPath: string;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** The R7.5 / R8.6 message for an id that is not in the Catalog. */
export function unknownIdMessage(id: string): string {
  return `Unknown Catalog_Entry id "${id}". Valid ids: ${CATALOG_IDS.join(", ")}`;
}

function entryFor(id: string): CatalogEntry {
  const entry = getCatalogEntry(id);
  if (entry === undefined) throw new UsageError(unknownIdMessage(id));
  return entry;
}

/** Resolves symlinks where the path exists (macOS /var -> /private/var), else normalises it. */
function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The entries a saved catalog file stands for. */
export function entriesForPath(path: string, cwd: string, entriesPath: string, fossilDir: string): readonly CatalogEntry[] {
  const target = canonical(resolve(cwd, path));
  if (target === canonical(entriesPath)) return CATALOG;
  if (canonical(dirname(target)) === canonical(fossilDir)) {
    const parsed = parseFossilFileName(basename(target));
    if (parsed !== undefined) return [entryFor(parsed.id)];
  }
  throw new UsageError(
    `"${path}" is not a catalog file: expected ${entriesPath} or ${join(fossilDir, "<id>.{fossil,second,tested}.json")}`,
  );
}

/** Parses the command line; throws UsageError for anything invalid. */
export function parseResurrectArgs(argv: readonly string[], repoRoot: string, cwd: string): ResurrectCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        all: { type: "boolean", default: false },
        "from-path": { type: "string" },
        "update-alive": { type: "boolean", default: false },
        "fossil-dir": { type: "string" },
      },
    });
  } catch (error: unknown) {
    throw new UsageError(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
  }
  const { values, positionals } = parsed;
  const entriesPath = join(repoRoot, CATALOG_ENTRIES_FROM_ROOT);
  const fossilDir = values["fossil-dir"] === undefined ? join(repoRoot, FOSSIL_DIR_FROM_ROOT) : resolve(cwd, values["fossil-dir"]);
  const fromPath = values["from-path"];

  const targets = [positionals.length > 0, values.all, fromPath !== undefined].filter(Boolean).length;
  if (targets !== 1) throw new UsageError(`Give exactly one of: one or more ids, --all, --from-path <path>.\n${USAGE}`);

  let entries: readonly CatalogEntry[];
  if (values.all) entries = CATALOG;
  else if (fromPath !== undefined) entries = entriesForPath(fromPath, cwd, entriesPath, fossilDir);
  else entries = [...new Set(positionals)].map(entryFor);

  return { entries, updateAlive: values["update-alive"], fossilDir, entriesPath };
}
