import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planForSavedFile, sha256Hex, type CatalogPaths } from "./resurrect-hook.ts";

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
