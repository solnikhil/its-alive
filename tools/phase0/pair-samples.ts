// Loads a Pair's samples from the Catalog's saved files (R1.3): each Live_Card's
// Fossil (`<id>.fossil.json`, the Trimmed_Sample of its fixed URL) and its
// Second_Sample (`<id>.second.json`). Used by the fixture tests (task 6.4)
// and the Phase 0 CLI (task 6.8), so both evaluate creatures against the
// exact bytes the Resurrect_Script last wrote.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { CatalogEntryId, JsonValue } from "@its-alive/shared";
import { FOSSIL_DIR_FROM_ROOT, fossilFileName } from "@its-alive/shared";
import { isJsonValue } from "@its-alive/shared/harness-protocol";

import type { PairSamples } from "./evaluate.ts";

/** The repository root, from this file's location. */
export const REPO_ROOT: string = fileURLToPath(new URL("../../", import.meta.url));

async function readSample(path: string): Promise<JsonValue> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new Error(`could not read the saved sample ${path}: ${(error as Error).message}`, { cause: error });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`the saved sample ${path} is not JSON: ${(error as Error).message}`, { cause: error });
  }
  if (!isJsonValue(value)) throw new Error(`the saved sample ${path} is not plain JSON`);
  return value;
}

/** Card A's and card B's Fossil and Second_Sample. Throws naming the file when one is missing or not JSON (a Dead_Card has neither). */
export async function loadPairSamples(a: CatalogEntryId, b: CatalogEntryId, repoRoot: string = REPO_ROOT): Promise<PairSamples> {
  const dir = join(repoRoot, FOSSIL_DIR_FROM_ROOT);
  const [firstA, firstB, secondA, secondB] = await Promise.all([
    readSample(join(dir, fossilFileName(a, "fossil"))),
    readSample(join(dir, fossilFileName(b, "fossil"))),
    readSample(join(dir, fossilFileName(a, "second"))),
    readSample(join(dir, fossilFileName(b, "second"))),
  ]);
  return { first: { A: firstA, B: firstB }, second: { A: secondA, B: secondB } };
}
