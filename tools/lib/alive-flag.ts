// Changing a Catalog_Entry's alive flag in entries.ts (R7.4).
//
// Decision (task 3.5): the alive flag stays a literal `alive: true|false`
// line in entries.ts, and `--update-alive` makes a targeted edit of that one
// line, rather than moving the flag to a machine-written JSON file the
// catalog imports. Reasons:
//
// - The flag is a reviewed catalog decision, not a test log. R7.4 changes it
//   only on an explicit maintainer flag, and a Live_Card turning dead also
//   needs its comments, its Deck section and the 12/3 counts of R2.1/R3.1
//   reviewed by a person. Keeping the flag beside those comments keeps that
//   review in one diff.
// - The Catalog stays one typed TypeScript literal, checked by `tsc`, with
//   no JSON import that every runtime (Vite, Wrangler, Node, Vitest) must
//   resolve the same way.
// - The edit is made safe rather than assumed safe: the entry must be found
//   exactly once by its `id:` line, its object must contain exactly one
//   `alive:` line, and after the atomic write the module is re-imported and
//   compared with the pre-edit Catalog. Unless that entry's flag is the only
//   difference, the original bytes are restored and the edit fails.
//
// Machine-written test results (test time, statuses, timings) go to
// `fossils/<id>.tested.json` instead, so entries.ts changes only when a
// person asks for it.

import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import type { CatalogEntry } from "@its-alive/shared";
import { writeFileAtomically } from "./atomic-write.ts";

export class AliveFlagEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AliveFlagEditError";
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Returns entries.ts source with the named entry's alive flag set, or throws
 * an AliveFlagEditError when the entry or its flag cannot be found exactly
 * once. Pure text transformation; does not touch the file system.
 */
export function editAliveFlag(source: string, id: string, alive: boolean): string {
  const idLine = new RegExp(`^[ \\t]*id: ${escapeRegExp(JSON.stringify(id))},[ \\t]*$`, "gm");
  const idMatches = [...source.matchAll(idLine)];
  if (idMatches.length !== 1) {
    throw new AliveFlagEditError(`expected exactly one \`id: ${JSON.stringify(id)},\` line in entries.ts, found ${idMatches.length}`);
  }
  const start = idMatches[0]?.index ?? 0;
  // Each entry is a top-level `const x: CatalogEntry = { ... };`, closed by
  // a `};` line at column 0.
  const end = /^\};[ \t]*$/m.exec(source.slice(start));
  if (end === null) throw new AliveFlagEditError(`could not find the end of entry "${id}" in entries.ts`);
  const body = source.slice(start, start + end.index);
  const flagLine = /^([ \t]*alive: )(true|false)(,[ \t]*)$/gm;
  const flags = [...body.matchAll(flagLine)];
  const flag = flags[0];
  if (flags.length !== 1 || flag === undefined) {
    throw new AliveFlagEditError(`expected exactly one \`alive:\` line in entry "${id}", found ${flags.length}`);
  }
  const at = start + flag.index;
  const replaced = `${flag[1] ?? ""}${String(alive)}${flag[3] ?? ""}`;
  return source.slice(0, at) + replaced + source.slice(at + flag[0].length);
}

/** Imports a fresh copy of an entries module, bypassing the module cache. */
async function importCatalog(entriesPath: string): Promise<readonly CatalogEntry[]> {
  const url = `${pathToFileURL(entriesPath).href}?fresh=${String(Date.now())}-${Math.random().toString(36).slice(2)}`;
  const module = (await import(/* @vite-ignore */ url)) as { readonly CATALOG?: unknown };
  if (!Array.isArray(module.CATALOG)) throw new AliveFlagEditError("entries.ts does not export a CATALOG array");
  return module.CATALOG as readonly CatalogEntry[];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Sets one entry's alive flag in the entries.ts file at `entriesPath`, then
 * verifies the edit by re-importing the module. Returns false when the flag
 * already had that value (nothing written). On any verification failure the
 * file's original bytes are restored and an AliveFlagEditError is thrown.
 */
export async function setAliveFlag(entriesPath: string, id: string, alive: boolean): Promise<boolean> {
  const original = await readFile(entriesPath, "utf8");
  const before = await importCatalog(entriesPath);
  const target = before.find((entry) => entry.id === id);
  if (target === undefined) throw new AliveFlagEditError(`entries.ts has no entry "${id}"`);
  if (target.alive === alive) return false;

  const edited = editAliveFlag(original, id, alive);
  await writeFileAtomically(entriesPath, edited);

  let problem: string | undefined;
  try {
    const after = await importCatalog(entriesPath);
    const expected = before.map((entry) => (entry.id === id ? { ...entry, alive } : entry));
    if (!isDeepStrictEqual(JSON.parse(JSON.stringify(after)), JSON.parse(JSON.stringify(expected)))) {
      problem = `re-importing entries.ts after the edit showed changes other than "${id}".alive`;
    }
  } catch (error: unknown) {
    problem = `entries.ts failed to load after the edit: ${describe(error)}`;
  }
  if (problem !== undefined) {
    await writeFileAtomically(entriesPath, original);
    throw new AliveFlagEditError(`${problem}; the original file was restored`);
  }
  return true;
}
