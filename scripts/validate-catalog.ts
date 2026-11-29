// validate:catalog — build-time catalog validation (R1.2–R1.6, R6.3; task 3.10).
//
// The first step of `npm run build`. Checks the Catalog, the Worked_Examples
// and every file in the fossils directory with `validateCatalog`, prints each
// problem naming its entry, Pair or file, and exits 1 when there is any.
//
// Usage: node scripts/validate-catalog.ts

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG, FOSSIL_DIR_FROM_ROOT, formatCatalogError } from "@its-alive/shared";
import { validateRepoCatalog } from "./lib/catalog-files.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { files, errors } = validateRepoCatalog(join(root, FOSSIL_DIR_FROM_ROOT));

if (errors.length > 0) {
  console.error(`Catalog validation failed with ${errors.length} problem${errors.length === 1 ? "" : "s"}:`);
  for (const error of errors) console.error(`  ${formatCatalogError(error)}`);
  process.exit(1);
}
console.log(`Catalog valid: ${CATALOG.length} entries, ${files} files in ${FOSSIL_DIR_FROM_ROOT}.`);
