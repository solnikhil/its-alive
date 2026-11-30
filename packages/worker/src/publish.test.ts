// POST /api/publish in Node against the node:sqlite D1 (task 22.4). The
// shared cases also run inside workerd in publish.runtime.test.ts. This file
// adds what needs Node: the D1 query count of each publish, read off a
// counting wrapper around the real node:sqlite D1 (R27.3).

import { getCatalogEntry, type Block, type CatalogEntry, type Result, type RunResponse } from "@its-alive/shared";
import { constructOpenRouterStream, fixtureGenerationText } from "@its-alive/shared/testing/openrouter-stream";
import { describe, expect, it } from "vitest";
import { TEST_MODEL_ID, TEST_OPENROUTER_KEY } from "../test/cases/generate-cases.ts";
import { openLab, type Lab, type WorkerHarness } from "../test/cases/lab.ts";
import { definePublishCases } from "../test/cases/publish-cases.ts";
import { nodeExecutionContext, nodeTestEnv } from "../test/node-env.ts";
import { migratedNodeD1 } from "../test/node-d1.ts";
import { nodeHarness } from "../test/node-harness.ts";
import { catalogAnswer, trimmedFossilBody } from "../test/upstream-spy.ts";

describe("POST /api/publish (Node, node:sqlite D1)", () => {
  definePublishCases(nodeHarness);
});

/** The real D1 with every query counted the way the platform counts them: each statement call, and each batch as one. */
function countingD1(d1: D1Database): { readonly db: D1Database; readonly queries: () => number; readonly reset: () => void } {
  let count = 0;
  const targets = new WeakMap<object, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        if (property === "bind") return (...args: unknown[]) => wrap((value as (...a: unknown[]) => D1PreparedStatement).apply(target, args));
        if (property === "first" || property === "all" || property === "run" || property === "raw") {
          return (...args: unknown[]) => {
            count += 1;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        return (value as (...a: unknown[]) => unknown).bind(target);
      },
    });
    targets.set(proxy, statement);
    return proxy;
  };
  const db = new Proxy(d1, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (property === "prepare") return (query: string) => wrap(target.prepare(query));
      if (property === "batch") {
        return (statements: D1PreparedStatement[]) => {
          count += 1;
          return target.batch(statements.map((statement) => targets.get(statement) ?? statement));
        };
      }
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { db, queries: () => count, reset: () => (count = 0) };
}

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`no Catalog entry ${id}`);
  return found;
}

describe("the query budget of a publish (R27.3)", () => {
  async function countingLab(): Promise<{ lab: Lab; counter: ReturnType<typeof countingD1> }> {
    const counter = countingD1(await migratedNodeD1());
    const harness: WorkerHarness = {
      env: () => Promise.resolve(nodeTestEnv({ DB: counter.db, MODEL_ID: TEST_MODEL_ID, OPENROUTER_API_KEY: TEST_OPENROUTER_KEY })),
      executionContext: () => nodeExecutionContext(),
      settle: async (context) => {
        await Promise.all((context as ReturnType<typeof nodeExecutionContext>).pending);
      },
    };
    const lab = await openLab(harness);
    lab.upstream.answer = catalogAnswer([entry("usgs-earthquakes"), entry("poetrydb")]);
    return { lab, counter };
  }

  function publish(lab: Lab, body: unknown): Promise<Response> {
    return lab.send("/api/publish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }

  it("uses 4 queries for an ALIVE publish without images and 3 for a fetch burial, well inside 50", async () => {
    const { lab, counter } = await countingLab();
    const run = await (await lab.postRun({ a: "usgs-earthquakes", b: "poetrydb" })).json<RunResponse>();
    lab.openRouter.streams({ events: constructOpenRouterStream({ text: fixtureGenerationText() }) });
    const { response, settled } = await lab.startGenerate({ runId: run.runId, attempt: 0 });
    await response.text();
    await settled;

    const poem = (trimmedFossilBody(entry("poetrydb")) as readonly { title: string }[])[0];
    const title: Block = { kind: "title", text: poem?.title ?? "x" };
    const button: Block = { kind: "button", label: "Next", action: "next" };
    const result: Result = [
      [title, { kind: "text", text: "Verse 1" }, button],
      [title, { kind: "text", text: "Verse 2" }, button],
    ];
    counter.reset();
    expect((await publish(lab, { runId: run.runId, attempt: 0, state: "alive", expectedResult: result })).status).toBe(200);
    // Run + inputs (1), the Attempt's copy (1), the batch (1) and its write counter (1); no image Block, so no image query.
    expect(counter.queries()).toBe(4);

    lab.upstream.answer = catalogAnswer([entry("poetrydb")]);
    lab.clock.advance(1000);
    const dead = await (await lab.postRun({ a: "quotable", b: "poetrydb" })).json<RunResponse>();
    counter.reset();
    expect((await publish(lab, { runId: dead.runId, attempt: 0, state: "buried", stage: "fetch", errorType: "fetch-failed" })).status).toBe(200);
    expect(counter.queries()).toBe(3);
  });
});
