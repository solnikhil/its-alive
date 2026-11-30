// POST /api/publish and the abandoned-run sweep through the real router
// (task 22.4), shared by src/publish.test.ts (Node, node:sqlite D1) and
// src/publish.runtime.test.ts (workerd, local D1).
//
// Every Run is made the way the Page makes it: /api/run with the Fossils as
// upstream answers (and a Dead_Card that really fails), /api/generate with a
// fake OpenRouter streaming events in OpenRouter's documented format, and
// /api/media for the image, so the Server's copies are the ones its own
// handlers stored. The expected Result is what a browser sends: Blocks built
// from the Run's stored samples.

import {
  ALIVE_CHECK_NAMES,
  formatGenerationText,
  getCatalogEntry,
  parseBundle,
  type Block,
  type CatalogEntry,
  type InputRecord,
  type PublishResponse,
  type Result,
  type RunResponse,
} from "@its-alive/shared";
import { baselineSamples } from "@its-alive/shared/catalog-samples";
import { constructOpenRouterStream, FIXTURE_CREATURE_CODE, fixtureGenerationText, midStreamErrorEvent } from "@its-alive/shared/testing/openrouter-stream";
import { beforeEach, describe, expect, it } from "vitest";
import { Budget, Db, type BundleRow, type RunRow, type TombstoneRow } from "../../src/db.ts";
import worker from "../../src/index.ts";
import { newClaimMarker } from "../../src/quota.ts";
import { ABANDON_AFTER_MS, isExpired, sweepAbandonedRuns } from "../../src/sweep.ts";
import { columnsContaining } from "../d1.ts";
import { catalogAnswer, imageUpstream, PNG_1X1, trimmedFossilBody } from "../upstream-spy.ts";
import { TEST_MODEL_ID, TEST_OPENROUTER_KEY } from "./generate-cases.ts";
import { expectApiError, openLab, type Lab, type WorkerHarness } from "./lab.ts";

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`no Catalog entry ${id}`);
  return found;
}

const DOG = entry("dog-ceo");
const POETRY = entry("poetrydb");
const USGS = entry("usgs-earthquakes");
const QUOTABLE = entry("quotable");

/** The image URL in the dog-ceo Fossil, which the Fetcher stores as the Run's sample. */
const DOG_URL = (trimmedFossilBody(DOG) as { message: string }).message;
const POEM = (trimmedFossilBody(POETRY) as readonly { title: string; author: string; lines: readonly string[] }[])[0];
if (POEM === undefined) throw new Error("the poetrydb Fossil holds no poem");

/** A marker no Server copy can contain: every browser-sent text in these cases carries it. */
const BROWSER_TEXT = "browser-written-text-4c1e9b";

/** A Result a browser could send for a dog-ceo + poetrydb Run: valid Blocks, one button, so two lists. */
function dogPoemResult(): Result {
  const title: Block = { kind: "title", text: `${POEM?.title ?? "Untitled"}, fetched` };
  const picture: Block = { kind: "image", src: DOG_URL, alt: "the dog of the day" };
  const next: Block = { kind: "button", label: "Next line", action: "next" };
  return [
    [title, picture, { kind: "quote", text: POEM?.lines[0] ?? "", by: POEM?.author ?? "" }, next],
    [title, picture, { kind: "quote", text: POEM?.lines[1] ?? "", by: POEM?.author ?? "" }, next],
  ];
}

const DEADLINES = { first: { totalMs: 1_500, idleMs: 300 }, repair: { totalMs: 1_200, idleMs: 300 } } as const;

export function definePublishCases(harness: WorkerHarness): void {
  let lab: Lab;

  async function newRun(a: CatalogEntry, b: CatalogEntry): Promise<RunResponse> {
    const response = await lab.postRun({ a: a.id, b: b.id });
    expect(response.status).toBe(200);
    const body: RunResponse = await response.json();
    // The next request to a host must not be held back by its 1 s spacing.
    lab.clock.advance(1000);
    return body;
  }

  /** Streams `text` as one Attempt through /api/generate and waits until the Server's copy is stored. */
  async function generate(runId: string, attempt: 0 | 1 | 2, text = fixtureGenerationText(), events = constructOpenRouterStream({ text })): Promise<void> {
    lab.openRouter.streams({ events });
    const body = attempt === 0 ? { runId, attempt } : { runId, attempt, repair: { kind: "check", check: 3, errorText: "the view did not change" } };
    const { response, settled } = await lab.startGenerate(body);
    expect(response.status).toBe(200);
    await response.text();
    await settled;
  }

  function publish(body: unknown): Promise<Response> {
    return lab.send("/api/publish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }

  async function runRow(runId: string): Promise<RunRow | null> {
    return lab.db.prepare("SELECT * FROM runs WHERE run_id = ?1").bind(runId).first<RunRow>();
  }

  async function bundleRow(runId: string): Promise<BundleRow | null> {
    return lab.db.prepare("SELECT * FROM bundles WHERE run_id = ?1").bind(runId).first<BundleRow>();
  }

  async function tombstoneRow(runId: string): Promise<TombstoneRow | null> {
    return lab.db.prepare("SELECT * FROM tombstones WHERE run_id = ?1").bind(runId).first<TombstoneRow>();
  }

  /** A dog-ceo + poetrydb Run with Attempt 0 generated and the dog image fetched through the Media_Proxy. */
  async function aliveCandidate(): Promise<RunResponse> {
    const run = await newRun(DOG, POETRY);
    await generate(run.runId, 0);
    const media = await lab.getMedia(run.runId, DOG_URL);
    expect(media.status).toBe(200);
    return run;
  }

  beforeEach(async () => {
    lab = await openLab(harness, { env: { MODEL_ID: TEST_MODEL_ID, OPENROUTER_API_KEY: TEST_OPENROUTER_KEY }, generationDeadlines: DEADLINES });
    lab.upstream.answer = catalogAnswer([DOG, POETRY, USGS]);
    lab.images.answer = () => imageUpstream(PNG_1X1);
  });

  describe("an ALIVE publish builds the Bundle from the Server's own copies (R25.3, R26.1, R30.1)", () => {
    it("stores a Bundle that parseBundle loads, with the stored code, inputs, image and the Catalog's samples and credit lines", async () => {
      const run = await aliveCandidate();
      const expectedResult = dogPoemResult();
      const response = await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult });
      expect(response.status).toBe(200);
      expect(await response.json<PublishResponse>()).toEqual({ runId: run.runId, state: "alive" });

      const row = await bundleRow(run.runId);
      if (row === null) throw new Error("no Bundle row");
      expect(row).toMatchObject({ a_id: DOG.id, b_id: POETRY.id, name: "Seismic Scribe", mood: "ominous", created_at: lab.clock.now(), hidden: 0, is_seed: 0 });
      const bundle = parseBundle(row.bundle_json);
      const records = run.inputs.map((input) => input.record) as unknown as [InputRecord, InputRecord];
      expect(bundle).toEqual({
        schema: 1,
        runId: run.runId,
        pair: [DOG.id, POETRY.id],
        creature: { name: "Seismic Scribe", mood: "ominous" },
        creatureCode: FIXTURE_CREATURE_CODE,
        requirementsText: expect.stringContaining("WHEN the creature wakes") as unknown,
        designText: expect.any(String) as unknown,
        inputs: records,
        secondSamples: [baselineSamples(DOG.id)?.second, baselineSamples(POETRY.id)?.second],
        images: [{ src: DOG_URL, bytesKey: DOG_URL }],
        creditLines: [DOG.creditLine, POETRY.creditLine],
        expectedResult,
      });
      expect(await runRow(run.runId)).toMatchObject({ state: "alive", published: 1 });
      expect(await lab.count("tombstones")).toBe(0);
    });

    it("lists no image whose bytes the Server never fetched", async () => {
      const run = await newRun(DOG, POETRY);
      await generate(run.runId, 0);
      expect((await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() })).status).toBe(200);
      const row = await bundleRow(run.runId);
      expect(parseBundle(row?.bundle_json ?? "").images).toEqual([]);
    });

    it("stores no browser-sent text: extra fields are dropped and the name, code and samples are the Server's", async () => {
      const run = await aliveCandidate();
      const response = await publish({
        runId: run.runId,
        attempt: 0,
        state: "alive",
        expectedResult: dogPoemResult(),
        creatureCode: `const meta = { name: "${BROWSER_TEXT}", mood: "cute" };`,
        name: BROWSER_TEXT,
        mood: "cute",
        creature: { name: BROWSER_TEXT, mood: "cute" },
        requirementsText: BROWSER_TEXT,
        designText: BROWSER_TEXT,
        inputs: [{ sample: BROWSER_TEXT }],
        secondSamples: [BROWSER_TEXT, BROWSER_TEXT],
        images: [{ src: DOG_URL, bytesKey: BROWSER_TEXT }],
        creditLines: [{ text: BROWSER_TEXT }],
        fetchErrorText: BROWSER_TEXT,
      });
      expect(response.status).toBe(200);
      expect(await columnsContaining(lab.db, BROWSER_TEXT)).toEqual([]);
      expect(await bundleRow(run.runId)).toMatchObject({ name: "Seismic Scribe", mood: "ominous" });
    });
  });

  describe("rejections (R25.5, R25.6, R25.8, R25.4)", () => {
    it("answers 409 no-generation-text when the Server holds no copy of the claimed Attempt", async () => {
      const run = await newRun(DOG, POETRY);
      const error = await expectApiError(await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() }), "no-generation-text");
      expect(error.reason).toBe("missing");
      expect(await lab.count("bundles")).toBe(0);
      expect(await runRow(run.runId)).toMatchObject({ state: "open", published: 0 });
    });

    it("answers 409 no-generation-text while the Attempt's copy is still being stored", async () => {
      const run = await newRun(DOG, POETRY);
      await lab.db.prepare("INSERT INTO generation_text (run_id, attempt, raw_sse) VALUES (?1, 0, ?2)").bind(run.runId, newClaimMarker()).run();
      const response = await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() });
      expect(response.status).toBe(409);
      expect((await expectApiError(response, "no-generation-text")).reason).toBe("in-progress");
    });

    it("answers 409 no-generation-text for a stream that failed, text without the markers, and code that fails the Parse_Check", async () => {
      const failedRun = await newRun(DOG, POETRY);
      const text = fixtureGenerationText();
      const half = constructOpenRouterStream({ text }).slice(0, 10);
      await generate(failedRun.runId, 0, text, [...half, midStreamErrorEvent({ code: 502, message: "Provider returned error" })]);
      expect((await expectApiError(await publish({ runId: failedRun.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() }), "no-generation-text")).reason).toBe("failed");

      const formatRun = await newRun(DOG, POETRY);
      await generate(formatRun.runId, 0, `@@REQUIREMENTS@@\nonly requirements\n@@CODE@@\n${FIXTURE_CREATURE_CODE}\n@@END@@\n`);
      expect((await expectApiError(await publish({ runId: formatRun.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() }), "no-generation-text")).reason).toBe("format");

      const parseRun = await newRun(DOG, POETRY);
      await generate(parseRun.runId, 0, formatGenerationText({ requirements: "WHEN x THE SYSTEM SHALL y.", design: "d", code: "const meta = { name: 'Bad', mood: 'happy' };" }));
      expect((await expectApiError(await publish({ runId: parseRun.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() }), "no-generation-text")).reason).toBe("parse");
      expect(await lab.count("bundles")).toBe(0);
    });

    it("answers 422 invalid-result for an expected Result the Block_Checker rejects, and stores nothing", async () => {
      const run = await aliveCandidate();
      const [base, after] = dogPoemResult();
      const cases: readonly [unknown, string, string][] = [
        [[base], "expectedResult", "result-shape"],
        [[], "expectedResult", "result-shape"],
        [[base, [...(after ?? []).slice(0, 3)]], "expectedResult[1]", "needs-button"],
        [[base, (after ?? []).map((block, i) => (i === 2 ? { kind: "quote", text: "" } : block))], "expectedResult[1][2].text", "blank-text"],
        [[(base ?? []).map((block) => (block.kind === "image" ? { ...block, src: "https://images.dog.ceo/breeds/not-in-the-sample.jpg" } : block)), after], "expectedResult[0][1].src", "image-src-unknown"],
        [[base, (after ?? []).map((block, i) => (i === 2 ? { kind: "text", text: BROWSER_TEXT, html: "<b>x</b>" } : block))], "expectedResult[1][2].html", "unknown-field"],
      ];
      for (const [expectedResult, field, reason] of cases) {
        const response = await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult });
        expect(response.status, field).toBe(422);
        expect(await expectApiError(response, "invalid-result")).toMatchObject({ field, reason });
      }
      expect(await lab.count("bundles")).toBe(0);
      expect(await columnsContaining(lab.db, BROWSER_TEXT)).toEqual([]);
      // The Run is still open: a valid Result publishes afterwards.
      expect((await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() })).status).toBe(200);
    });

    it("answers 409 already-published to a second publish, ALIVE or Buried, and keeps the first", async () => {
      const run = await aliveCandidate();
      expect((await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() })).status).toBe(200);
      const first = await bundleRow(run.runId);
      await expectApiError(await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() }), "already-published");
      const second = await publish({ runId: run.runId, attempt: 0, state: "buried", stage: "check", check: 3, errorType: "check-failed" });
      expect(second.status).toBe(409);
      await expectApiError(second, "already-published");
      expect(await bundleRow(run.runId)).toEqual(first);
      expect(await lab.count("bundles")).toBe(1);
      expect(await lab.count("tombstones")).toBe(0);
    });

    it("lets exactly one of two concurrent publishes land", async () => {
      const run = await aliveCandidate();
      const responses = await Promise.all([
        publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() }),
        publish({ runId: run.runId, attempt: 0, state: "buried", stage: "check", check: 4, errorType: "check-failed" }),
      ]);
      expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
      expect((await lab.count("bundles")) + (await lab.count("tombstones"))).toBe(1);
    });

    it("answers 400 for values outside the fixed lists, naming the field, and stores nothing", async () => {
      const run = await aliveCandidate();
      const bodies: readonly [Record<string, unknown>, string][] = [
        [{ runId: run.runId, attempt: 0, state: "undead" }, "state"],
        [{ runId: run.runId, attempt: 3, state: "buried", stage: "check", check: 1, errorType: "check-failed" }, "attempt"],
        [{ runId: run.runId, attempt: 0, state: "buried", stage: "lunch", errorType: "check-failed" }, "stage"],
        [{ runId: run.runId, attempt: 0, state: "buried", stage: "check", check: 7, errorType: "check-failed" }, "check"],
        [{ runId: run.runId, attempt: 0, state: "buried", stage: "check", check: 1, errorType: BROWSER_TEXT }, "errorType"],
        [{ runId: run.runId, attempt: 0, state: "buried", stage: "parse", errorType: "check-failed" }, "errorType"],
        [{ runId: run.runId, attempt: 0, state: "buried", stage: "check", errorType: "check-failed" }, "check"],
        [{ runId: `${run.runId}/../x`, attempt: 0, state: "alive", expectedResult: [] }, "runId"],
        [{ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult(), stage: "check" }, "stage"],
      ];
      for (const [body, field] of bodies) {
        const response = await publish(body);
        expect(response.status, field).toBe(400);
        expect((await expectApiError(response, "invalid-request")).field).toBe(field);
      }
      expect((await lab.count("bundles")) + (await lab.count("tombstones"))).toBe(0);
      expect(await columnsContaining(lab.db, BROWSER_TEXT)).toEqual([]);
    });

    it("answers 404 run-not-found for an unknown Run", async () => {
      await expectApiError(await publish({ runId: "0".repeat(32), attempt: 0, state: "buried", stage: "fetch", errorType: "fetch-failed" }), "run-not-found");
    });
  });

  describe("claims the Server's records rule out (R25.1, R25.3)", () => {
    it("refuses any claim but a fetch burial for a Run missing an input, and a fetch burial for a Run with both", async () => {
      const dead = await newRun(QUOTABLE, POETRY);
      for (const body of [
        { runId: dead.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() },
        { runId: dead.runId, attempt: 0, state: "buried", stage: "generate", errorType: "provider-error" },
        { runId: dead.runId, attempt: 0, state: "buried", stage: "check", check: 1, errorType: "check-failed" },
      ]) {
        expect((await expectApiError(await publish(body), "claim-mismatch")).reason).toBe("inputs-missing");
      }
      const both = await newRun(DOG, POETRY);
      expect((await expectApiError(await publish({ runId: both.runId, attempt: 0, state: "buried", stage: "fetch", errorType: "fetch-failed" }), "claim-mismatch")).reason).toBe("inputs-present");
    });

    it("refuses a burial at a Stage whose Attempt was never made", async () => {
      const run = await newRun(DOG, POETRY);
      for (const body of [
        { runId: run.runId, attempt: 0, state: "buried", stage: "check", check: 2, errorType: "invalid-blocks" },
        { runId: run.runId, attempt: 0, state: "buried", stage: "parse", errorType: "syntax" },
        { runId: run.runId, attempt: 0, state: "buried", stage: "repair", errorType: "out-of-quota" },
        { runId: run.runId, attempt: 1, state: "buried", stage: "repair", errorType: "out-of-quota" },
        { runId: run.runId, attempt: 2, state: "buried", stage: "fetch", errorType: "fetch-failed" },
      ]) {
        const response = await publish(body);
        expect(response.status).toBe(409);
        expect((await expectApiError(response, "claim-mismatch")).reason).toMatch(/^(attempt-not-made|inputs-present)$/);
      }
      expect((await lab.count("tombstones")) + (await lab.count("bundles"))).toBe(0);
    });

    it("refuses a claim for an earlier Attempt than the Server holds", async () => {
      const run = await newRun(DOG, POETRY);
      await generate(run.runId, 0);
      await generate(run.runId, 1);
      const response = await publish({ runId: run.runId, attempt: 0, state: "buried", stage: "check", check: 3, errorType: "check-failed" });
      expect((await expectApiError(response, "claim-mismatch")).reason).toBe("later-attempt");
    });
  });

  describe("a Buried publish stores a Tombstone from fixed lists and the Server's records (R26.2-R26.4)", () => {
    it("shows the real upstream error the Fetcher recorded for a Dead_Card", async () => {
      const run = await newRun(QUOTABLE, POETRY);
      const failure = run.inputs[0].record;
      expect(failure.source).toBe("failed");
      const recorded = await lab.db.prepare("SELECT error_text FROM input_records WHERE run_id = ?1 AND slot = 'A'").bind(run.runId).first<{ error_text: string }>();
      expect(recorded?.error_text).toBe("HTTP 404 Not Found");
      const response = await publish({ runId: run.runId, attempt: 0, state: "buried", stage: "fetch", errorType: "fetch-failed", fetchErrorText: BROWSER_TEXT });
      expect(response.status).toBe(200);
      expect(await response.json<PublishResponse>()).toEqual({ runId: run.runId, state: "buried" });
      expect(await tombstoneRow(run.runId)).toEqual({
        run_id: run.runId,
        created_at: lab.clock.now(),
        a_id: QUOTABLE.id,
        b_id: POETRY.id,
        creature_name: null,
        stage: "fetch",
        check_name: null,
        error_type: "fetch-failed",
        fetch_error_text: `${QUOTABLE.name}: HTTP 404 Not Found`,
      });
      expect(await runRow(run.runId)).toMatchObject({ state: "buried", published: 1 });
      expect(await columnsContaining(lab.db, BROWSER_TEXT)).toEqual([]);
    });

    it("names the check and the creature for a check burial, with no fetch text", async () => {
      const run = await newRun(DOG, POETRY);
      await generate(run.runId, 0);
      expect((await publish({ runId: run.runId, attempt: 0, state: "buried", stage: "check", check: 3, errorType: "check-failed" })).status).toBe(200);
      expect(await tombstoneRow(run.runId)).toMatchObject({ stage: "check", check_name: ALIVE_CHECK_NAMES[3], error_type: "check-failed", creature_name: "Seismic Scribe", fetch_error_text: null });
    });

    it("buries at repair with out of quota after a finished Attempt, naming that Attempt's creature", async () => {
      const run = await newRun(DOG, POETRY);
      await generate(run.runId, 0);
      expect((await publish({ runId: run.runId, attempt: 1, state: "buried", stage: "repair", errorType: "out-of-quota" })).status).toBe(200);
      expect(await tombstoneRow(run.runId)).toMatchObject({ stage: "repair", error_type: "out-of-quota", creature_name: "Seismic Scribe", check_name: null });
    });

    it("buries at generate when the first generation was refused before any copy existed, with no name", async () => {
      const run = await newRun(DOG, POETRY);
      expect((await publish({ runId: run.runId, attempt: 0, state: "buried", stage: "generate", errorType: "out-of-quota" })).status).toBe(200);
      expect(await tombstoneRow(run.runId)).toMatchObject({ stage: "generate", error_type: "out-of-quota", creature_name: null });
    });

    it("names no creature for a parse burial, whose code did not parse", async () => {
      const run = await newRun(DOG, POETRY);
      await generate(run.runId, 0, formatGenerationText({ requirements: "r", design: "d", code: "function view( {" }));
      expect((await publish({ runId: run.runId, attempt: 0, state: "buried", stage: "parse", errorType: "syntax" })).status).toBe(200);
      expect(await tombstoneRow(run.runId)).toMatchObject({ stage: "parse", error_type: "syntax", creature_name: null });
    });
  });

  describe("abandoned Runs (R23.5, OD-4)", () => {
    /** Moves the clock to `offset` ms after the Run's stored created_at. */
    async function advanceToRunAge(runId: string, offset: number): Promise<void> {
      const row = await runRow(runId);
      if (row === null) throw new Error("no Run row");
      const target = row.created_at + offset;
      expect(target).toBeGreaterThanOrEqual(lab.clock.now());
      lab.clock.advance(target - lab.clock.now());
    }

    it("treats a Run as expired from exactly 300 s after its creation (isExpired, checked before the write guard)", () => {
      expect(isExpired(1_000, 1_000 + ABANDON_AFTER_MS - 1)).toBe(false);
      expect(isExpired(1_000, 1_000 + ABANDON_AFTER_MS)).toBe(true);
    });

    it("still accepts a publish 1 ms before the Run's 300 s limit", async () => {
      const run = await aliveCandidate();
      await advanceToRunAge(run.runId, ABANDON_AFTER_MS - 1);
      expect((await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() })).status).toBe(200);
    });

    it("refuses to publish a Run exactly 300 s after its creation, before any sweep", async () => {
      const run = await aliveCandidate();
      await advanceToRunAge(run.runId, ABANDON_AFTER_MS);
      await expectApiError(await publish({ runId: run.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() }), "run-not-found");
      expect(await lab.count("bundles")).toBe(0);
    });

    it("marks stale unpublished Runs abandoned from the scheduled handler, and they cannot publish afterwards", async () => {
      const stale = await aliveCandidate();
      const published = await aliveCandidate();
      expect((await publish({ runId: published.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() })).status).toBe(200);
      lab.clock.advance(ABANDON_AFTER_MS - 10_000);
      const young = await newRun(DOG, POETRY);
      lab.clock.advance(10_000);

      const context = harness.executionContext();
      worker.scheduled({ scheduledTime: lab.clock.now(), cron: "*/5 * * * *", noRetry: () => undefined }, lab.env, context);
      await harness.settle(context);

      expect(await runRow(stale.runId)).toMatchObject({ state: "abandoned", published: 0 });
      expect(await runRow(published.runId)).toMatchObject({ state: "alive", published: 1 });
      expect(await runRow(young.runId)).toMatchObject({ state: "open", published: 0 });
      await expectApiError(await publish({ runId: stale.runId, attempt: 0, state: "alive", expectedResult: dogPoemResult() }), "run-not-found");
      await expectApiError(await publish({ runId: stale.runId, attempt: 0, state: "buried", stage: "check", check: 1, errorType: "check-failed" }), "run-not-found");
      expect(await lab.count("bundles")).toBe(1);
      expect(await lab.count("tombstones")).toBe(0);
      // An abandoned Run takes no more Attempts and serves no more images either.
      await expectApiError(await lab.send("/api/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId: stale.runId, attempt: 0 }) }), "run-not-found");
    });

    it("counts what the sweep marked and marks nothing twice", async () => {
      await newRun(DOG, POETRY);
      await newRun(USGS, POETRY);
      lab.clock.advance(ABANDON_AFTER_MS);
      const db = (): Db => new Db(lab.db, new Budget(), lab.clock.now);
      expect(await sweepAbandonedRuns(db(), lab.clock.now())).toBe(2);
      expect(await sweepAbandonedRuns(db(), lab.clock.now())).toBe(0);
    });

    it("marks a Run at exactly 300 s and not 1 ms sooner", async () => {
      const run = await newRun(DOG, POETRY);
      const db = (): Db => new Db(lab.db, new Budget(), lab.clock.now);
      await advanceToRunAge(run.runId, ABANDON_AFTER_MS - 1);
      expect(await sweepAbandonedRuns(db(), lab.clock.now())).toBe(0);
      expect(await runRow(run.runId)).toMatchObject({ state: "open" });
      await advanceToRunAge(run.runId, ABANDON_AFTER_MS);
      expect(await sweepAbandonedRuns(db(), lab.clock.now())).toBe(1);
      expect(await runRow(run.runId)).toMatchObject({ state: "abandoned" });
    });
  });
}
