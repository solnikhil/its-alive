import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  acquireLock,
  HookInputError,
  parseHookInput,
  planForSavedFile,
  savedFilePath,
  sha256Hex,
  type CatalogPaths,
} from "./resurrect-hook.ts";

describe("parseHookInput and savedFilePath", () => {
  it("reads file_path from Kiro's PostFileSave input", () => {
    const input = parseHookInput(
      JSON.stringify({ session_id: "s1", hook_event_name: "PostFileSave", cwd: "/repo", file_path: "/repo/a/b.json" }),
    );
    expect(input).toEqual({ eventName: "PostFileSave", cwd: "/repo", filePath: "/repo/a/b.json" });
    expect(savedFilePath(input, "/elsewhere")).toBe("/repo/a/b.json");
  });

  it("resolves a relative file_path against the input's cwd, else the fallback", () => {
    const withCwd = parseHookInput(JSON.stringify({ hook_event_name: "PostFileCreate", cwd: "/repo", file_path: "x/../y.json" }));
    expect(savedFilePath(withCwd, "/elsewhere")).toBe("/repo/y.json");
    const withoutCwd = parseHookInput(JSON.stringify({ file_path: "y.json" }));
    expect(savedFilePath(withoutCwd, "/fallback")).toBe("/fallback/y.json");
  });

  it.each([
    ["not JSON", "file_path=/a"],
    ["an array", "[]"],
    ["no file_path", JSON.stringify({ hook_event_name: "PostFileSave", cwd: "/repo" })],
    ["an empty file_path", JSON.stringify({ file_path: " " })],
    ["a non-string file_path", JSON.stringify({ file_path: 3 })],
    ["another trigger", JSON.stringify({ hook_event_name: "PreToolUse", file_path: "/a" })],
    ["a non-string cwd", JSON.stringify({ cwd: 1, file_path: "a" })],
    ["a NUL byte", JSON.stringify({ file_path: "a\u0000b" })],
  ])("rejects input that is %s", (_label, stdin) => {
    expect(() => parseHookInput(stdin)).toThrow(HookInputError);
  });
});

describe("planForSavedFile", () => {
  let root: string;
  let paths: CatalogPaths;
  const fossil = '{"fact":"cats"}\n';
  const second = '{"fact":"more cats"}\n';

  function writeRecord(fossilSha: string, secondSha: string): void {
    const record = {
      entryId: "cat-facts",
      testedAt: "2026-11-29T16:14:56.290Z",
      fossil: { url: "https://example.test/1", httpStatus: 200, responseMs: 1, sha256: fossilSha },
      second: { url: "https://example.test/2", httpStatus: 200, responseMs: 1, sha256: secondSha },
    };
    writeFileSync(join(paths.fossilDir, "cat-facts.tested.json"), JSON.stringify(record));
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "resurrect-hook-"));
    paths = { entriesPath: join(root, "entries.ts"), fossilDir: join(root, "fossils") };
    mkdirSync(paths.fossilDir);
    writeFileSync(paths.entriesPath, "export {};\n");
    writeFileSync(join(paths.fossilDir, "cat-facts.fossil.json"), fossil);
    writeFileSync(join(paths.fossilDir, "cat-facts.second.json"), second);
    writeRecord(sha256Hex(Buffer.from(fossil)), sha256Hex(Buffer.from(second)));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("re-tests every entry when entries.ts is saved", () => {
    expect(planForSavedFile(paths.entriesPath, paths)).toMatchObject({ action: "retest" });
  });

  it("skips fossil and second files whose bytes match the test record (the script's own writes)", () => {
    expect(planForSavedFile(join(paths.fossilDir, "cat-facts.fossil.json"), paths)).toMatchObject({ action: "skip" });
    expect(planForSavedFile(join(paths.fossilDir, "cat-facts.second.json"), paths)).toMatchObject({ action: "skip" });
  });

  it("re-tests the id when a sample was edited after the last re-test", () => {
    const path = join(paths.fossilDir, "cat-facts.second.json");
    writeFileSync(path, '{"fact":"edited"}\n');
    expect(planForSavedFile(path, paths)).toEqual({
      action: "retest",
      path: expect.stringMatching(/cat-facts\.second\.json$/) as unknown,
      reason: expect.stringContaining("differs") as unknown,
    });
  });

  it("re-tests when the test record is missing or records no hash", () => {
    const path = join(paths.fossilDir, "cat-facts.fossil.json");
    writeRecord("not-a-hash", sha256Hex(Buffer.from(second)));
    expect(planForSavedFile(path, paths)).toMatchObject({ action: "retest" });
    rmSync(join(paths.fossilDir, "cat-facts.tested.json"));
    expect(planForSavedFile(path, paths)).toMatchObject({ action: "retest" });
  });

  it("never re-tests on a test-record save", () => {
    writeFileSync(join(paths.fossilDir, "quotable.dead.json"), "{}");
    expect(planForSavedFile(join(paths.fossilDir, "cat-facts.tested.json"), paths)).toMatchObject({ action: "skip" });
    expect(planForSavedFile(join(paths.fossilDir, "quotable.dead.json"), paths)).toMatchObject({ action: "skip" });
  });

  it("skips files outside the catalog and non-sample names inside it", () => {
    const outside = join(root, "other", "fossils");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "cat-facts.fossil.json"), "{}");
    expect(planForSavedFile(join(outside, "cat-facts.fossil.json"), paths)).toMatchObject({ action: "skip" });
    expect(planForSavedFile(join(paths.fossilDir, "notes.json"), paths)).toMatchObject({ action: "skip" });
  });
});

describe("acquireLock", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "resurrect-lock-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const options = { waitMs: 0, pollMs: 1, staleAfterMs: 60_000 };

  it("lets one holder in at a time and frees the lock on release", async () => {
    const lock = join(dir, "a.lock");
    const release = await acquireLock(lock, options);
    expect(release).toBeTypeOf("function");
    expect(await acquireLock(lock, options)).toBeUndefined();
    release?.();
    const again = await acquireLock(lock, options);
    expect(again).toBeTypeOf("function");
    again?.();
  });

  it("takes over a lock whose holder is gone or that is too old", async () => {
    const lock = join(dir, "b.lock");
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 31 - 1, startedAt: Date.now() }));
    const fromDead = await acquireLock(lock, options);
    expect(fromDead).toBeTypeOf("function");
    fromDead?.();
    writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: Date.now() - 120_000 }));
    const fromOld = await acquireLock(lock, options);
    expect(fromOld).toBeTypeOf("function");
    fromOld?.();
  });
});
