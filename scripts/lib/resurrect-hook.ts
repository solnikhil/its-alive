// Core of the File Save hook that re-tests a saved catalog API (task 3.8,
// R7.1). The entry point is scripts/hooks/resurrect-on-save.ts; the hook
// definition is .kiro/hooks/resurrect-on-catalog-save.json.
//
// Hook input. Kiro runs the hook command in the project root and writes one
// JSON object to its stdin. For file triggers it is
//
//   { "session_id": "...", "hook_event_name": "PostFileSave",
//     "cwd": "/project/root", "file_path": "<saved file>" }
//
// (kiro.dev/docs/hooks: "The hook receives the saved file path and session
// context via STDIN"; the field names are the ones Kiro's hook executor
// builds). A created file fires PostFileCreate and then PostFileSave, so both
// event names are accepted. `file_path` may be absolute or relative to `cwd`.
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
import { closeSync, openSync, readFileSync, realpathSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fossilFileName, parseFossilFileName, type FossilTestRecord } from "@its-alive/shared";

/** The trigger names whose input carries a saved file. */
export const FILE_SAVE_EVENTS = ["PostFileSave", "PostFileCreate"] as const;

export interface HookInput {
  /** `hook_event_name`, when Kiro sent one. */
  readonly eventName: string | undefined;
  /** `cwd`, the directory a relative `file_path` is relative to. */
  readonly cwd: string | undefined;
  /** `file_path` as sent. */
  readonly filePath: string;
}

export class HookInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HookInputError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses the hook's stdin; throws HookInputError when it carries no saved file. */
export function parseHookInput(stdin: string): HookInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdin);
  } catch (error: unknown) {
    throw new HookInputError(`hook input is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed)) throw new HookInputError("hook input is not a JSON object");

  const { hook_event_name: eventName, cwd, file_path: filePath } = parsed;
  if (eventName !== undefined && (typeof eventName !== "string" || !(FILE_SAVE_EVENTS as readonly string[]).includes(eventName))) {
    throw new HookInputError(`hook input is for ${JSON.stringify(eventName)}, expected one of ${FILE_SAVE_EVENTS.join(", ")}`);
  }
  if (cwd !== undefined && typeof cwd !== "string") throw new HookInputError("hook input field cwd is not a string");
  if (typeof filePath !== "string" || filePath.trim() === "") {
    throw new HookInputError("hook input has no file_path string");
  }
  if (filePath.includes("\0")) throw new HookInputError("hook input file_path contains a NUL byte");
  return { eventName, cwd, filePath };
}

/** The saved file as an absolute path: `file_path` resolved against the input's `cwd`, else `fallbackCwd`. */
export function savedFilePath(input: HookInput, fallbackCwd: string): string {
  if (isAbsolute(input.filePath)) return resolve(input.filePath);
  return resolve(input.cwd ?? fallbackCwd, input.filePath);
}

/** Resolves symlinks where the path exists (macOS /var -> /private/var), else normalises it. */
function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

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

/** `path` relative to `root` when inside it, else unchanged; for messages. */
export function displayPath(path: string, root: string): string {
  const rel = relative(canonical(root), canonical(path));
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? path : rel;
}

// ---------------------------------------------------------------------------
// Run lock

export interface LockOwner {
  readonly pid: number;
  /** Epoch milliseconds. */
  readonly startedAt: number;
}

export interface LockOptions {
  /** How long to wait for another run to finish before giving up. */
  readonly waitMs: number;
  readonly pollMs: number;
  /** A lock older than this is treated as abandoned even if its pid is alive (pid reuse). */
  readonly staleAfterMs: number;
  readonly now?: () => number;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    // EPERM: the process exists but belongs to someone else.
    return isRecord(error) && error.code === "EPERM";
  }
}

function readOwner(lockPath: string): LockOwner | undefined {
  try {
    const owner: unknown = JSON.parse(readFileSync(lockPath, "utf8"));
    if (isRecord(owner) && Number.isInteger(owner.pid) && typeof owner.startedAt === "number") {
      return { pid: owner.pid as number, startedAt: owner.startedAt };
    }
  } catch {
    // Missing, or a half-written lock: treated as unowned below.
  }
  return undefined;
}

/** Creates the lock file exclusively; returns false when another live run holds it. */
function tryCreate(lockPath: string, staleAfterMs: number, now: () => number): boolean {
  try {
    const fd = openSync(lockPath, "wx");
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: now() } satisfies LockOwner));
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (error: unknown) {
    if (!(isRecord(error) && error.code === "EEXIST")) throw error;
  }
  const owner = readOwner(lockPath);
  const abandoned = owner === undefined || !processIsAlive(owner.pid) || now() - owner.startedAt > staleAfterMs;
  if (!abandoned) return false;
  rmSync(lockPath, { force: true });
  return tryCreate(lockPath, staleAfterMs, now);
}

/**
 * Takes the lock at `lockPath`, waiting up to `waitMs` for a live holder to
 * release it. Returns a release function, or undefined when the wait ran out.
 */
export async function acquireLock(lockPath: string, options: LockOptions): Promise<(() => void) | undefined> {
  const now = options.now ?? Date.now;
  const deadline = now() + options.waitMs;
  for (;;) {
    if (tryCreate(lockPath, options.staleAfterMs, now)) {
      return () => {
        if (readOwner(lockPath)?.pid === process.pid) rmSync(lockPath, { force: true });
      };
    }
    if (now() >= deadline) return undefined;
    await new Promise((settle) => setTimeout(settle, options.pollMs));
  }
}
