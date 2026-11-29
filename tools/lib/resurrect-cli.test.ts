import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CATALOG_IDS } from "@its-alive/shared";
import { parseResurrectArgs, UsageError } from "./resurrect-cli.ts";

const root = "/repo";
const parse = (...argv: string[]) => parseResurrectArgs(argv, root, root);
const ids = (...argv: string[]) => parse(...argv).entries.map((e) => e.id);

describe("parseResurrectArgs", () => {
  it("takes one id, several ids or --all", () => {
    expect(ids("noaa-tides")).toEqual(["noaa-tides"]);
    expect(ids("noaa-tides", "dog-ceo")).toEqual(["noaa-tides", "dog-ceo"]);
    expect(ids("--all")).toEqual(CATALOG_IDS);
    expect(parse("dog-ceo").fossilDir).toBe(join(root, "packages/shared/src/catalog/fossils"));
    expect(parse("dog-ceo").updateAlive).toBe(false);
    expect(parse("dog-ceo", "--update-alive").updateAlive).toBe(true);
  });

  it("rejects an unknown id with the list of valid ids", () => {
    expect(() => parse("pokeapi")).toThrow(UsageError);
    expect(() => parse("pokeapi")).toThrow(`Valid ids: ${CATALOG_IDS.join(", ")}`);
  });

  it("maps a saved catalog file to the entries it stands for", () => {
    expect(ids("--from-path", "packages/shared/src/catalog/entries.ts")).toEqual(CATALOG_IDS);
    expect(ids("--from-path", "/repo/packages/shared/src/catalog/fossils/met-museum.second.json")).toEqual(["met-museum"]);
    expect(() => ids("--from-path", "packages/shared/src/catalog/fossils/nope.fossil.json")).toThrow("Valid ids");
    expect(() => ids("--from-path", "packages/shared/src/trim.ts")).toThrow("not a catalog file");
  });

  it("needs exactly one target", () => {
    expect(() => parse()).toThrow(UsageError);
    expect(() => parse("dog-ceo", "--all")).toThrow(UsageError);
    expect(() => parse("--bogus")).toThrow(UsageError);
  });
});

// The real entry point, run as `npm run resurrect` runs it. Both cases fail
// while parsing arguments, before any request is made.
describe("tools/resurrect.ts exit status (R7.5)", () => {
  const script = fileURLToPath(new URL("../resurrect.ts", import.meta.url));
  const run = (...argv: string[]) => spawnSync(process.execPath, [script, ...argv], { encoding: "utf8", timeout: 30_000 });

  it("exits 2 for an unknown id and prints every valid id", () => {
    const result = run("pokeapi");
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`Unknown Catalog_Entry id "pokeapi". Valid ids: ${CATALOG_IDS.join(", ")}`);
  });

  it("exits 2 for an unknown id given alongside a valid one, without re-testing either", () => {
    const result = run("dog-ceo", "pokeapi");
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain('Unknown Catalog_Entry id "pokeapi"');
  });

  it("exits 2 with the usage line for an unknown option", () => {
    const result = run("--bogus");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Usage: npm run resurrect --");
  });
});
