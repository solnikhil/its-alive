// Core of the File Save hook that re-tests a saved catalog API (task 3.8,
// R7.1). The entry point is scripts/hooks/resurrect-on-save.ts; the hook
// definition is .kiro/hooks/resurrect-on-catalog-save.json.
//
// Hook input, paths and the run lock come from scripts/lib/file-hook.ts.
//
// Loop prevention. The Resurrect_Script writes `fossils/<id>.fossil.json`,
// `<id>.second.json`, `<id>.tested.json` and `<id>.dead.json`, which are the
// files this hook watches. Kiro fires file hooks for writes the agent's tools
// report, so an agent-run `npm run resurrect` could come back here as saves.
// Each saved file is therefore classified before anything runs:
//
// - `entries.ts`: re-test every entry. The Catalog itself changed.
// - `<id>.fossil.json` / `<id>.second.json`: re-test the id only when the
//   file's SHA-256 differs from the one `<id>.tested.json` recorded for it.
//   A matching hash means the bytes are exactly what the last re-test wrote,
//   so the save is the script's own write and is skipped. A hand edit (or a
//   missing or unreadable record) changes the hash and triggers a re-test,
//   which restores a live sample.
// - `<id>.tested.json` / `<id>.dead.json`: never re-tested. Only the
//   Resurrect_Script writes them; they hold no sample, so a save of one is
//   either the script's own write or a record edit a re-test would overwrite.
// - Anything else (including a file under another checkout that happens to
//   match the hook's matcher): skipped with the reason.
//
// A re-test run never feeds itself: the hook's own Resurrect_Script process
// is not an agent tool, so its writes fire no hook, and if they ever did,
// every file it wrote would hash-match its record. A lock file additionally
// keeps two hook runs from re-testing at the same time.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fossilFileName, parseFossilFileName, type FossilTestRecord } from "@its-alive/shared";
import { canonical, isRecord } from "./file-hook.ts";

export interface CatalogPaths {
  /** Absolute path of `packages/shared/src/catalog/entries.ts`. */
  readonly entriesPath: string;
  /** Absolute path of the fossils directory the samples live in. */
  readonly fossilDir: string;
}

export type SavePlan =
  | { readonly action: "retest"; readonly path: string; readonly reason: string }
  | { readonly action: "skip"; readonly reason: string };

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The SHA-256 `<id>.tested.json` recorded for one sample, or a reason there is none. */
function recordedSha256(path: string, kind: "fossil" | "second"): { readonly sha256: string } | { readonly missing: string } {
  let record: unknown;
  try {
    record = JSON.parse(readFileSync(path, "utf8"));
  } catch (error: unknown) {
    const code = isRecord(error) && typeof error.code === "string" ? error.code : undefined;
    return { missing: code === "ENOENT" ? `${basename(path)} does not exist` : `${basename(path)} is unreadable` };
  }
  const request = isRecord(record) ? (record as Partial<Record<keyof FossilTestRecord, unknown>>)[kind] : undefined;
  const sha256 = isRecord(request) ? request.sha256 : undefined;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    return { missing: `${basename(path)} records no SHA-256 for the ${kind} sample` };
  }
  return { sha256 };
}

/** Decides whether a saved file needs a re-test. Reads the saved file and its test record; writes nothing. */
export function planForSavedFile(savedPath: string, paths: CatalogPaths): SavePlan {
  const target = canonical(savedPath);
  if (target === canonical(paths.entriesPath)) {
    return { action: "retest", path: target, reason: "the Catalog entries changed, so every entry is re-tested" };
  }
  if (canonical(dirname(target)) !== canonical(paths.fossilDir)) {
    return { action: "skip", reason: "not this repository's entries.ts or fossils directory" };
  }

  const name = basename(target);
  const parsed = parseFossilFileName(name);
  if (parsed === undefined) return { action: "skip", reason: `${name} is not a <id>.<kind>.json sample file` };
  if (parsed.kind === "tested" || parsed.kind === "dead") {
    return { action: "skip", reason: `${name} is a test record that only the Resurrect_Script writes` };
  }

  let bytes: Buffer;
  try {
    bytes = readFileSync(target);
  } catch {
    return { action: "retest", path: target, reason: `${name} cannot be read, so ${parsed.id} is re-tested to restore it` };
  }
  const recordName = fossilFileName(parsed.id, "tested");
  const recorded = recordedSha256(resolve(dirname(target), recordName), parsed.kind);
  if ("missing" in recorded) {
    return { action: "retest", path: target, reason: `${recorded.missing}, so ${parsed.id} is re-tested` };
  }
  if (recorded.sha256 === sha256Hex(bytes)) {
    return {
      action: "skip",
      reason: `${name} matches the SHA-256 in ${recordName}: it is the last re-test's own write`,
    };
  }
  return { action: "retest", path: target, reason: `${name} differs from what the last re-test wrote, so ${parsed.id} is re-tested` };
}
