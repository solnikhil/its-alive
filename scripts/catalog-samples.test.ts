// The bundled baseline samples (packages/shared/src/catalog/samples.ts) are
// the files in catalog/fossils/, for exactly the Live_Cards (R1.3, R3.3).
// The module lists its JSON imports by hand, so this test is what keeps it
// in step with the Resurrect_Script's files.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG, FOSSIL_DIR_FROM_ROOT, fossilFileName, type FossilTestRecord } from "@its-alive/shared";
import { BASELINE_SAMPLES, baselineSamples } from "@its-alive/shared/catalog-samples";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fossilDir = resolve(root, FOSSIL_DIR_FROM_ROOT);

function readJson(name: string): unknown {
  return JSON.parse(readFileSync(resolve(fossilDir, name), "utf8"));
}

describe("BASELINE_SAMPLES", () => {
  it("has one entry per Live_Card and none for Dead_Cards", () => {
    const live = CATALOG.filter((entry) => entry.alive).map((entry) => entry.id);
    expect(Object.keys(BASELINE_SAMPLES).sort()).toEqual([...live].sort());
    for (const entry of CATALOG.filter((e) => !e.alive)) expect(baselineSamples(entry.id), entry.id).toBeUndefined();
    expect(baselineSamples("__proto__")).toBeUndefined();
    expect(baselineSamples("toString")).toBeUndefined();
  });

  it("holds the Fossil, the Second_Sample and the tested time from the files on disk", () => {
    for (const entry of CATALOG.filter((e) => e.alive)) {
      const bundled = baselineSamples(entry.id);
      expect(bundled, entry.id).toBeDefined();
      expect(bundled?.fossil, entry.id).toEqual(readJson(fossilFileName(entry.id, "fossil")));
      expect(bundled?.second, entry.id).toEqual(readJson(fossilFileName(entry.id, "second")));
      expect(bundled?.fossilFetchedAt, entry.id).toBe((readJson(fossilFileName(entry.id, "tested")) as FossilTestRecord).testedAt);
      expect(Number.isNaN(Date.parse(bundled?.fossilFetchedAt ?? "")), entry.id).toBe(false);
    }
  });

  it("covers every sample file in the fossils directory", () => {
    const sampleFiles = readdirSync(fossilDir).filter((name) => /\.(fossil|second|tested)\.json$/.test(name));
    const covered = Object.keys(BASELINE_SAMPLES).flatMap((id) => (["fossil", "second", "tested"] as const).map((kind) => fossilFileName(id, kind)));
    expect(sampleFiles.sort()).toEqual(covered.sort());
  });

  it("is frozen", () => {
    expect(Object.isFrozen(BASELINE_SAMPLES)).toBe(true);
    expect(Object.isFrozen(BASELINE_SAMPLES["dog-ceo"])).toBe(true);
  });
});
