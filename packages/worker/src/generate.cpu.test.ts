// The CPU budget harness for the generation path, in Node (task 18.4;
// R27.4). `npm run test:cpu` runs this file alone and prints the numbers.
// The same paths run inside workerd in generate.cpu.runtime.test.ts, where
// no CPU clock exists.
//
// The clock is process.threadCpuUsage(): user plus system CPU of the test's
// own thread, like the Workers CPU limit, which counts the isolate's thread
// and not time spent waiting. Each path runs once cold (first use of its
// code in this process), then 5 warm-up runs, then 30 measured runs.

import { getCatalogEntry, type CatalogEntry, type RunResponse } from "@its-alive/shared";
import { FIXTURE_CREATURE_CODE } from "@its-alive/shared/testing/openrouter-stream";
import { describe, expect, it } from "vitest";
import { TEST_MODEL_ID, TEST_OPENROUTER_KEY } from "../test/cases/generate-cases.ts";
import { openLab } from "../test/cases/lab.ts";
import {
  CPU_ASSERT_MS,
  CPU_BUDGET_MS,
  CPU_REPAIR_ASSERT_MS,
  maxTokenStream,
  measureRepairPrep,
  measureStreamPath,
  STREAM_TOKENS,
  summarise,
  type CpuClock,
  type Summary,
} from "../test/cpu-budget.ts";
import { nodeHarness } from "../test/node-harness.ts";
import { catalogAnswer, trimmedFossilBody } from "../test/upstream-spy.ts";

const threadCpuMs: CpuClock = () => {
  const usage = process.threadCpuUsage();
  return (usage.user + usage.system) / 1000;
};

const WARM_UP = 5;
const RUNS = 30;

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`no Catalog entry ${id}`);
  return found;
}

const USGS = entry("usgs-earthquakes");
const POETRY = entry("poetrydb");
const inputs = {
  A: { entry: { name: USGS.name, description: USGS.description }, sample: trimmedFossilBody(USGS) },
  B: { entry: { name: POETRY.name, description: POETRY.description }, sample: trimmedFossilBody(POETRY) },
};

function format(label: string, summary: Summary): string {
  return `${label}: first ${summary.first.toFixed(2)} ms, median ${summary.median.toFixed(2)} ms, max ${summary.max.toFixed(2)} ms over ${String(summary.runs)} runs`;
}

async function repeat(measure: () => Promise<number | null> | number | null): Promise<Summary> {
  const first = await measure();
  if (first === null) throw new Error("Node has a CPU clock");
  for (let i = 0; i < WARM_UP; i += 1) await measure();
  const values = [first];
  for (let i = 0; i < RUNS; i += 1) {
    const value = await measure();
    if (value !== null) values.push(value);
  }
  return summarise(values);
}

describe(`CPU budget of the generation path for a ${String(STREAM_TOKENS)}-token stream (R27.4)`, () => {
  const stream = maxTokenStream();

  it("stays below half the 10 ms budget on the tee/accumulate path of a first generation, and keeps every byte", async () => {
    const check = await measureStreamPath(threadCpuMs, stream);
    expect(check.stored).toBe(stream.raw);
    expect(check.pageBytes).toBe(new TextEncoder().encode(stream.raw).byteLength);
    const summary = await repeat(async () => (await measureStreamPath(threadCpuMs, stream)).cpuMs);
    console.info(`[cpu] ${format("tee/accumulate, 2,000-token first generation", summary)}; stream ${String(check.pageBytes)} bytes in ${String(stream.chunks.length)} chunks`);
    expect(summary.median).toBeLessThan(CPU_ASSERT_MS);
    expect(summary.median).toBeLessThan(CPU_BUDGET_MS);
  });

  it("stays below three quarters of the budget for a repair: the previous Attempt's extraction and prompt plus the tee/accumulate path", async () => {
    const check = measureRepairPrep(threadCpuMs, stream.raw, inputs);
    expect(check.previousCode).toBe(FIXTURE_CREATURE_CODE);
    const prep = await repeat(() => measureRepairPrep(threadCpuMs, stream.raw, inputs).cpuMs);
    const both = await repeat(async () => {
      const a = measureRepairPrep(threadCpuMs, stream.raw, inputs).cpuMs;
      const b = (await measureStreamPath(threadCpuMs, stream)).cpuMs;
      return a === null || b === null ? null : a + b;
    });
    console.info(`[cpu] ${format("repair preparation (extract previous Attempt, split, prompt, body)", prep)}`);
    console.info(`[cpu] ${format("repair request total (preparation + tee/accumulate)", both)}`);
    expect(both.median).toBeLessThan(CPU_REPAIR_ASSERT_MS);
  });

  it("reports the whole request through the router over node:sqlite as an upper bound (D1 and HMAC are I/O in production)", async () => {
    const lab = await openLab(nodeHarness, { env: { MODEL_ID: TEST_MODEL_ID, OPENROUTER_API_KEY: TEST_OPENROUTER_KEY } });
    lab.upstream.answer = catalogAnswer([USGS, POETRY]);
    const runIds: string[] = [];
    for (let i = 0; i < 1 + WARM_UP + RUNS; i += 1) {
      runIds.push((await (await lab.postRun({ a: USGS.id, b: POETRY.id })).json<RunResponse>()).runId);
      lab.clock.advance(1000);
    }
    lab.openRouter.streams({ events: stream.chunks.map((chunk) => new TextDecoder().decode(chunk)) });
    let next = 0;
    const summary = await repeat(async () => {
      const runId = runIds[next] ?? "";
      next += 1;
      // Each Run gets a fresh visitor, so the 10-a-day limit never refuses.
      const headers = { "CF-Connecting-IP": `192.0.2.${String(next)}` };
      const start = threadCpuMs();
      const { response, settled } = await lab.startGenerate({ runId, attempt: 0 }, { headers });
      await response.arrayBuffer();
      await settled;
      const end = threadCpuMs();
      expect(response.status).toBe(200);
      return start === null || end === null ? null : end - start;
    });
    console.info(`[cpu] ${format("whole POST /api/generate in Node with node:sqlite (upper bound)", summary)}`);
    expect(summary.median).toBeLessThan(CPU_BUDGET_MS * 3);
  });
});
