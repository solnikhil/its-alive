import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireLock, HookInputError, parseHookInput, savedFilePath } from "./file-hook.ts";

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

describe("acquireLock", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "file-hook-lock-"));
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
