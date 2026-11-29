// Atomic file replacement for repository files the tools rewrite (fossils,
// test records, entries.ts).
//
// Each file is written in full to a temporary sibling, flushed to disk, then
// renamed over the target. A rename within one directory is atomic on POSIX
// file systems, so a reader sees the old file or the new file, never a torn
// one. A group of files is written in two phases (all temporaries first,
// then the renames, in order), so a write error leaves every target as it
// was; only a crash between renames can leave a group half replaced, which
// is why the re-test record goes last and carries the samples' hashes.

import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface FileWrite {
  readonly path: string;
  readonly text: string;
}

function temporaryPath(target: string): string {
  return join(dirname(target), `.${basename(target)}.${String(process.pid)}.${randomBytes(6).toString("hex")}.tmp`);
}

/** Replaces each file atomically; renames happen in the order given, after every temporary is written. */
export async function writeFilesAtomically(files: readonly FileWrite[]): Promise<void> {
  const staged: { readonly temp: string; readonly target: string }[] = [];
  try {
    for (const file of files) {
      await mkdir(dirname(file.path), { recursive: true });
      const temp = temporaryPath(file.path);
      staged.push({ temp, target: file.path });
      await writeFile(temp, file.text, { encoding: "utf8", flag: "wx", flush: true });
    }
  } catch (error: unknown) {
    await Promise.all(staged.map(({ temp }) => rm(temp, { force: true })));
    throw error;
  }
  for (const [i, { temp, target }] of staged.entries()) {
    try {
      await rename(temp, target);
    } catch (error: unknown) {
      await Promise.all(staged.slice(i).map((s) => rm(s.temp, { force: true })));
      throw error;
    }
  }
}

/** Replaces one file atomically. */
export async function writeFileAtomically(path: string, text: string): Promise<void> {
  await writeFilesAtomically([{ path, text }]);
}
