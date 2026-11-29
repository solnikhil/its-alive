// Shared support for Kiro File Save command hooks: the hook input, path
// handling and a cross-process run lock. Used by the catalog re-test hook
// (task 3.8, scripts/lib/resurrect-hook.ts) and the seed-pairs hook on
// `creature-codegen.md` (task 6.9, scripts/lib/seed-pairs-hook.ts).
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

import { closeSync, openSync, readFileSync, realpathSync, rmSync, writeSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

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

export function isRecord(value: unknown): value is Record<string, unknown> {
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
export function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** `path` relative to `root` when inside it, else unchanged; for messages. */
export function displayPath(path: string, root: string): string {
  const rel = relative(canonical(root), canonical(path));
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? path : rel;
}

/** Reads all of a stream (the hook's stdin) as UTF-8. */
export async function readAll(stream: AsyncIterable<unknown>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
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
