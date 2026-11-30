// The CPU budget harness's paths inside workerd (task 18.4). workerd exposes
// no CPU clock, and its timers do not advance while JavaScript runs (a
// Spectre mitigation), so this run checks that the measured paths behave the
// same in the Workers runtime: every byte reaches the Page and the copy, and
// the repair extraction finds the code. The number comes from Node
// (generate.cpu.test.ts) and, after the first deploy, from the CPU time
// Cloudflare reports per invocation (docs/handoff.md).

import { getCatalogEntry, type CatalogEntry } from "@its-alive/shared";
import { FIXTURE_CREATURE_CODE } from "@its-alive/shared/testing/openrouter-stream";
import { describe, expect, it } from "vitest";
import { maxTokenStream, measureRepairPrep, measureStreamPath, type CpuClock } from "../test/cpu-budget.ts";
import { trimmedFossilBody } from "../test/upstream-spy.ts";

const noCpuClock: CpuClock = () => null;

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`no Catalog entry ${id}`);
  return found;
}

describe("the generation paths the CPU harness measures (workerd)", () => {
  const stream = maxTokenStream();

  it("carries a 2,000-token stream to the Page and the copy byte for byte", async () => {
    const result = await measureStreamPath(noCpuClock, stream);
    expect(result.cpuMs).toBeNull();
    expect(result.stored).toBe(stream.raw);
    expect(result.pageBytes).toBe(new TextEncoder().encode(stream.raw).byteLength);
  });

  it("extracts the previous Attempt's code from the stored copy for the repair prompt", () => {
    const usgs = entry("usgs-earthquakes");
    const poetry = entry("poetrydb");
    const result = measureRepairPrep(noCpuClock, stream.raw, {
      A: { entry: { name: usgs.name, description: usgs.description }, sample: trimmedFossilBody(usgs) },
      B: { entry: { name: poetry.name, description: poetry.description }, sample: trimmedFossilBody(poetry) },
    });
    expect(result.previousCode).toBe(FIXTURE_CREATURE_CODE);
    expect(result.bodyChars).toBeGreaterThan(FIXTURE_CREATURE_CODE.length);
  });
});
