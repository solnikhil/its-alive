// POST /api/generate in Node against the node:sqlite D1 (task 18.3). The
// shared cases also run inside workerd in generate.runtime.test.ts. This
// file adds what needs Node: the real 45 s, 30 s and 10 s deadlines on a
// fake clock, and the copy reader's edge cases.

import { extractGeneration, formatGuardEvent, getCatalogEntry, type CatalogEntry, type RunResponse } from "@its-alive/shared";
import { constructOpenRouterStream, fixtureGenerationText } from "@its-alive/shared/testing/openrouter-stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineGenerateCases, TEST_MODEL_ID, TEST_OPENROUTER_KEY } from "../test/cases/generate-cases.ts";
import { openLab, type Lab } from "../test/cases/lab.ts";
import { nodeHarness } from "../test/node-harness.ts";
import { migratedNodeD1 } from "../test/node-d1.ts";
import { catalogAnswer } from "../test/upstream-spy.ts";
import { Budget, Db, MAX_ROW_BYTES } from "./db.ts";
import { MAX_STORED_STREAM_BYTES, readStreamCopy, storeAttemptCopy } from "./generate.ts";
import { newClaimMarker } from "./quota.ts";

describe("POST /api/generate (Node, node:sqlite D1)", () => {
  defineGenerateCases(nodeHarness);
});

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`no Catalog entry ${id}`);
  return found;
}

describe("the real deadlines through the handler (R13.5, R13.6), on a fake clock", () => {
  const events = constructOpenRouterStream({ text: fixtureGenerationText(), reasoningTokens: 1 });
  let lab: Lab;
  let runId: string;

  beforeEach(async () => {
    lab = await openLab(nodeHarness, { env: { MODEL_ID: TEST_MODEL_ID, OPENROUTER_API_KEY: TEST_OPENROUTER_KEY } });
    lab.upstream.answer = catalogAnswer([entry("usgs-earthquakes"), entry("poetrydb")]);
    const response = await lab.postRun({ a: "usgs-earthquakes", b: "poetrydb" });
    runId = (await response.json<RunResponse>()).runId;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Starts a generation and waits in real time until the model call has been
   * made: the handler's HMAC (crypto.subtle) and D1 work complete outside
   * the fake clock, so the clock may move only once the deadlines are armed.
   * Returns the Page's whole stream, resolved once the copy is stored.
   */
  async function startGeneration(body: unknown): Promise<{ readonly text: Promise<string> }> {
    const before = lab.openRouter.calls.length;
    const started = lab.startGenerate(body);
    for (let turn = 0; turn < 10_000 && lab.openRouter.calls.length === before; turn += 1) {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
    expect(lab.openRouter.calls).toHaveLength(before + 1);
    const text = started.then(async ({ response, settled }) => {
      const all = await response.text();
      await settled;
      return all;
    });
    return { text };
  }

  it("ends a first generation 10 s after the last token", async () => {
    lab.openRouter.streams({ events, hangAfter: 3 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { text } = await startGeneration({ runId, attempt: 0 });
    await vi.advanceTimersByTimeAsync(9_990);
    expect(lab.openRouter.lastSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(extractGeneration(await text).failure?.kind).toBe("idle-timeout");
    expect(lab.openRouter.lastSignal?.aborted).toBe(true);
  });

  it("ends a first generation 45 s after the call started although tokens keep coming", async () => {
    // A token every 3 s (the two opening keep-alives take 6 s), never 10 s apart.
    lab.openRouter.streams({ events, gapMs: 3_000 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { text } = await startGeneration({ runId, attempt: 0 });
    await vi.advanceTimersByTimeAsync(44_990);
    expect(lab.openRouter.lastSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(extractGeneration(await text).failure?.kind).toBe("total-timeout");
  });

  it("ends a repair 30 s after the call started", async () => {
    lab.openRouter.streams({ events });
    expect(extractGeneration(await (await startGeneration({ runId, attempt: 0 })).text).status).toBe("complete");
    lab.openRouter.streams({ events, gapMs: 3_000 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { text } = await startGeneration({ runId, attempt: 1, repair: { kind: "parse", errorText: "Unexpected token" } });
    await vi.advanceTimersByTimeAsync(29_990);
    expect(lab.openRouter.lastSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(extractGeneration(await text).failure?.kind).toBe("total-timeout");
  });
});

/** A stream of the given chunks that records whether it was cancelled. */
function sourceOf(chunks: readonly Uint8Array[], options: { failAfter?: number } = {}): { stream: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  let sent = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (options.failAfter !== undefined && sent >= options.failAfter) {
        controller.error(new TypeError("network connection lost"));
        return;
      }
      const chunk = chunks[sent];
      sent += 1;
      if (chunk === undefined) controller.close();
      else controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, cancelled: () => cancelled };
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

describe("readStreamCopy (R13.7, R27.2)", () => {
  it("decodes UTF-8 split across chunks without parsing", async () => {
    const all = bytes("data: ü🧪\n\n");
    const { stream } = sourceOf([all.subarray(0, 7), all.subarray(7, 9), all.subarray(9)]);
    expect(await readStreamCopy(stream)).toBe("data: ü🧪\n\n");
  });

  it("keeps the first bytes of an oversized copy, ends it with a guard event, and leaves the Page's branch whole", async () => {
    const { stream, cancelled } = sourceOf([bytes("a".repeat(10)), bytes("b".repeat(10)), bytes("c".repeat(10))]);
    const [toPage, toCopy] = stream.tee();
    const [copy, page] = await Promise.all([readStreamCopy(toCopy, 25), readAll(toPage)]);
    expect(page).toBe(`${"a".repeat(10)}${"b".repeat(10)}${"c".repeat(10)}`);
    expect(copy.startsWith(`${"a".repeat(10)}${"b".repeat(10)}ccccc\n\nevent: its-alive-error\n`)).toBe(true);
    expect(extractGeneration(copy).failure).toMatchObject({ kind: "provider-format" });
    expect(extractGeneration(copy).failure?.message).toContain("25-byte storage limit");
    expect(cancelled()).toBe(false);
  });

  it("ends a copy whose stream broke with a network guard event", async () => {
    const { stream } = sourceOf([bytes("data: [DO")], { failAfter: 1 });
    const copy = await readStreamCopy(stream);
    expect(copy.startsWith("data: [DO")).toBe(true);
    expect(extractGeneration(copy).failure?.kind).toBe("network");
  });

  it("keeps room under the 2,000,000-byte row limit", () => {
    expect(MAX_STORED_STREAM_BYTES).toBe(MAX_ROW_BYTES - 16_384);
  });
});

describe("storeAttemptCopy", () => {
  it("writes over this request's claim marker only, and stores a guard event in place of a copy too large for a row", async () => {
    const d1 = await migratedNodeD1();
    const db = new Db(d1, new Budget());
    const marker = newClaimMarker();
    await d1.prepare("INSERT INTO generation_text (run_id, attempt, raw_sse) VALUES ('r1', 0, ?1), ('r1', 1, ?1)").bind(marker).run();
    await storeAttemptCopy(db, "r1", 0, marker, "data: [DONE]\n\n");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await storeAttemptCopy(db, "r1", 0, newClaimMarker(), "data: overwritten\n\n");
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    await storeAttemptCopy(db, "r1", 1, marker, "\u0800".repeat(700_000));
    const rows = await d1.prepare("SELECT attempt, raw_sse FROM generation_text ORDER BY attempt").all<{ attempt: number; raw_sse: string }>();
    expect(rows.results).toEqual([
      { attempt: 0, raw_sse: "data: [DONE]\n\n" },
      { attempt: 1, raw_sse: formatGuardEvent({ kind: "provider-format", message: "The stream was too large to store." }) },
    ]);
  });
});
