// Loads the fossils directory for build-time catalog validation (task 3.10).
//
// `validateCatalog` in packages/shared is pure; this module does the Node
// part: list the directory, read each file's bytes, decode them as UTF-8 and
// hash them with SHA-256, the same hash the Resurrect_Script records in
// `<id>.tested.json`.
//
// Every regular file is returned so validation can flag stray names. Dotfiles
// (macOS `.DS_Store`, editor swap files) are skipped: they are never catalog
// data and git ignores them. Subdirectories and symlinks are returned as
// unexpected entries so they cannot hide a sample.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOG, WORKED_EXAMPLES, validateCatalog, type CatalogFile, type CatalogValidationError } from "@its-alive/shared";

export function loadCatalogFiles(dir: string): CatalogFile[] {
  const files: CatalogFile[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (!entry.isFile()) {
      // Not a file: give validation a name it will reject, with no contents.
      files.push({ name: `${entry.name} (not a regular file)`, text: "", sha256: "" });
      continue;
    }
    const bytes = readFileSync(join(dir, entry.name));
    files.push({ name: entry.name, text: bytes.toString("utf8"), sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return files;
}

/** Validates the real Catalog and Worked_Examples against the fossils directory at `dir`. */
export function validateRepoCatalog(dir: string): { readonly files: number; readonly errors: readonly CatalogValidationError[] } {
  const files = loadCatalogFiles(dir);
  return { files: files.length, errors: validateCatalog({ catalog: CATALOG, workedExamples: WORKED_EXAMPLES, files }) };
}
