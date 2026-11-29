import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AliveFlagEditError, editAliveFlag, setAliveFlag } from "./alive-flag.ts";

const realEntries = fileURLToPath(new URL("../../packages/shared/src/catalog/entries.ts", import.meta.url));

let dir: string;
let entriesPath: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "alive-flag-"));
  // entries.ts imports only types, so a copy loads anywhere.
  await mkdir(join(dir, "catalog"));
  entriesPath = join(dir, "catalog", "entries.ts");
  await copyFile(realEntries, entriesPath);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("editAliveFlag", () => {
  it("changes only the named entry's alive line", async () => {
    const source = await readFile(realEntries, "utf8");
    const edited = editAliveFlag(source, "quotable", true);
    const changed = source.split("\n").flatMap((line, i) => (line === edited.split("\n")[i] ? [] : [[line, edited.split("\n")[i]]]));
    expect(changed).toEqual([["  alive: false,", "  alive: true,"]]);
  });

  it("refuses an id it cannot find exactly once", async () => {
    const source = await readFile(realEntries, "utf8");
    expect(() => editAliveFlag(source, "pokeapi", false)).toThrow(AliveFlagEditError);
  });
});

describe("setAliveFlag", () => {
  it("edits the file and verifies the change by re-importing it", async () => {
    expect(await setAliveFlag(entriesPath, "quotable", true)).toBe(true);
    const { CATALOG } = (await import(/* @vite-ignore */ `${entriesPath}?check=${String(Date.now())}`)) as {
      CATALOG: readonly { id: string; alive: boolean }[];
    };
    expect(CATALOG.filter((e) => e.alive).map((e) => e.id)).toContain("quotable");
    expect(CATALOG.filter((e) => !e.alive).map((e) => e.id)).toEqual(["spacex", "numbers-api"]);
  });

  it("writes nothing when the flag already has that value", async () => {
    const before = await readFile(entriesPath, "utf8");
    expect(await setAliveFlag(entriesPath, "dog-ceo", true)).toBe(false);
    expect(await readFile(entriesPath, "utf8")).toBe(before);
  });
});
