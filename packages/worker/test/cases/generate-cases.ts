// POST /api/generate through the real router (tasks 17.2, 18.3), shared by
// src/generate.test.ts (Node, node:sqlite D1) and src/generate.runtime.test.ts
// (workerd, local D1). Runs are created through /api/run with the Fossils as
// upstream answers, so the prompt is built from real stored samples. The
// model is a fake OpenRouter (test/fake-openrouter.ts) streaming events built
// in OpenRouter's documented format; nothing reaches the network and no key
// exists. Deadlines are shortened through `createRoutes` so these cases run
// in real time in both runtimes; generate.test.ts checks the real 45 s,
// 30 s and 10 s values with a fake clock.

import {
  API_ERRORS,
  extractGeneration,
  getCatalogEntry,
  GUARD_EVENT_NAME,
  OPENROUTER_CHAT_COMPLETIONS_URL,
  type CatalogEntry,
  type RunResponse,
} from "@its-alive/shared";
import {
  constructOpenRouterStream,
  contentEvent,
  FIXTURE_CREATURE_CODE,
  fixtureGenerationText,
  KEEP_ALIVE,
  midStreamErrorEvent,
} from "@its-alive/shared/testing/openrouter-stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { utcDay } from "../../src/db.ts";
import type { WorkerEnv } from "../../src/env.ts";
import { STREAM_HEADERS, type GenerationDeadlines } from "../../src/generate.ts";
import { CREATURE_CODEGEN_PROMPT } from "../../src/generated/creature-codegen.prompt.ts";
import { buildFirstGenerationMessages, buildRepairMessages, type PromptInput } from "../../src/prompt.ts";
import { GLOBAL_QUOTA_SCOPE, newClaimMarker, QUOTA_LIMITS } from "../../src/quota.ts";
import { visitorKey } from "../../src/visitor-key.ts";
import { catalogAnswer, trimmedFossilBody } from "../upstream-spy.ts";
import { CLIENT_IP, expectApiError, openLab, type Lab, type LabOptions, type WorkerHarness } from "./lab.ts";

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`no Catalog entry ${id}`);
  return found;
}

const USGS = entry("usgs-earthquakes");
const POETRY = entry("poetrydb");
const DOG = entry("dog-ceo");
const QUOTABLE = entry("quotable");

/** A model id of the documented shape; the fake OpenRouter accepts any. */
export const TEST_MODEL_ID = "test-vendor/test-model-1";
/** A distinctive placeholder in the key's place, so tests can prove it never leaks. Not key-shaped on purpose. */
export const TEST_OPENROUTER_KEY = "test-only-openrouter-placeholder-7f3a9c";

/** Short deadlines so these cases run in real time; the real values are tested with a fake clock in generate.test.ts. */
const DEADLINES: GenerationDeadlines = {
  first: { totalMs: 1_500, idleMs: 300 },
  repair: { totalMs: 1_200, idleMs: 300 },
};

const MODEL_ENV: Partial<WorkerEnv> = { MODEL_ID: TEST_MODEL_ID, OPENROUTER_API_KEY: TEST_OPENROUTER_KEY };
const OTHER_IP = "198.51.100.23";

const encoder = new TextEncoder();

async function newRun(lab: Lab, a: CatalogEntry, b: CatalogEntry): Promise<string> {
  const response = await lab.postRun({ a: a.id, b: b.id });
  expect(response.status).toBe(200);
  const body: RunResponse = await response.json();
  // The next Run must not be held back by the 1 s host spacing.
  lab.clock.advance(1000);
  return body.runId;
}

function promptInputs(a: CatalogEntry, b: CatalogEntry): Record<"A" | "B", PromptInput> {
  const input = (e: CatalogEntry): PromptInput => ({ entry: { name: e.name, description: e.description }, sample: trimmedFossilBody(e) });
  return { A: input(a), B: input(b) };
}

async function storedCopy(lab: Lab, runId: string, attempt: number): Promise<string | null> {
  const row = await lab.db.prepare("SELECT raw_sse FROM generation_text WHERE run_id = ?1 AND attempt = ?2").bind(runId, attempt).first<{ raw_sse: string }>();
  return row?.raw_sse ?? null;
}

async function quotaCounts(lab: Lab): Promise<{ global: number; visitor: number }> {
  const day = utcDay(lab.clock.now());
  const key = await visitorKey(CLIENT_IP, lab.env.IP_SALT);
  const count = async (scope: string): Promise<number> =>
    (await lab.db.prepare("SELECT count FROM quota_day WHERE utc_day = ?1 AND scope = ?2").bind(day, scope).first<{ count: number }>())?.count ?? 0;
  return { global: await count(GLOBAL_QUOTA_SCOPE), visitor: await count(key) };
}

async function seedQuota(lab: Lab, scope: string, count: number): Promise<void> {
  await lab.db.prepare("INSERT INTO quota_day (utc_day, scope, count) VALUES (?1, ?2, ?3)").bind(utcDay(lab.clock.now()), scope, count).run();
}

/**
 * Runs one generation to its end: the Page reads the whole stream and the
 * stored copy is written. The returned response is a copy holding the text,
 * so it can still be read as an API error.
 */
async function generate(lab: Lab, body: unknown, init: RequestInit = {}): Promise<{ response: Response; text: string }> {
  const { response, settled } = await lab.startGenerate(body, init);
  const text = await response.text();
  await settled;
  return { response: new Response(text, { status: response.status, headers: response.headers }), text };
}

const repairOf = (check: 1 | 2 | 3 | 4 | 5 | 6, errorText: string): { kind: "check"; check: typeof check; errorText: string } => ({ kind: "check", check, errorText });

export function defineGenerateCases(harness: WorkerHarness): void {
  let lab: Lab;
  let runId: string;
  const creatureText = fixtureGenerationText();
  const goodEvents = constructOpenRouterStream({ text: creatureText, reasoningTokens: 2 });
  const goodStream = goodEvents.join("");

  async function openGenerateLab(options: LabOptions = {}): Promise<Lab> {
    const opened = await openLab(harness, { env: MODEL_ENV, generationDeadlines: DEADLINES, ...options });
    opened.upstream.answer = catalogAnswer([USGS, POETRY, DOG]);
    return opened;
  }

  beforeEach(async () => {
    lab = await openGenerateLab();
    runId = await newRun(lab, USGS, POETRY);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("the stream and the Server's copy (R13.4, R13.7)", () => {
    it("streams the upstream bytes to the Page unchanged and stores the same raw text when the stream ends", async () => {
      lab.openRouter.streams({ events: goodEvents, chunkBytes: 37 });
      const { response, settled } = await lab.startGenerate({ runId, attempt: 0 });
      expect(response.status).toBe(200);
      for (const [name, value] of Object.entries(STREAM_HEADERS)) expect(response.headers.get(name)).toBe(value);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(encoder.encode(goodStream));
      await settled;
      expect(await storedCopy(lab, runId, 0)).toBe(goodStream);
      expect(extractGeneration(goodStream)).toMatchObject({ status: "complete", text: creatureText });
    });

    it("stores the complete copy even when the Page never reads its branch", async () => {
      lab.openRouter.streams({ events: goodEvents });
      const { settled } = await lab.startGenerate({ runId, attempt: 0 });
      await settled;
      expect(await storedCopy(lab, runId, 0)).toBe(goodStream);
    });

    it("copies no upstream response header to the Page", async () => {
      lab.openRouter.streams({ events: goodEvents });
      const { response } = await generate(lab, { runId, attempt: 0 });
      expect([...response.headers.keys()].sort()).toEqual(Object.keys(STREAM_HEADERS).map((name) => name.toLowerCase()).sort());
    });

    it("passes a mid-stream provider error through unchanged, and the copy records it", async () => {
      const events = [KEEP_ALIVE, contentEvent("@@REQUIREMENTS@@\n"), midStreamErrorEvent({ code: 502, message: "Provider overloaded", errorType: "provider_overloaded" })];
      lab.openRouter.streams({ events });
      const { text } = await generate(lab, { runId, attempt: 0 });
      expect(text).toBe(events.join(""));
      expect(extractGeneration((await storedCopy(lab, runId, 0)) ?? "")).toMatchObject({ status: "failed", failure: { kind: "provider-unavailable", errorType: "provider-error" } });
    });
  });

  describe("the model call (R13.1-R13.3, R28.7, R29.1)", () => {
    it("makes exactly one call to the fixed endpoint, with the configured model, the secret key, max_tokens 2000, low reasoning and a prompt built from the stored samples", async () => {
      lab.openRouter.streams({ events: goodEvents });
      await generate(lab, { runId, attempt: 0 });
      expect(lab.openRouter.calls).toHaveLength(1);
      const call = lab.openRouter.calls[0];
      expect(call?.url).toBe(OPENROUTER_CHAT_COMPLETIONS_URL);
      expect(call?.headers.get("Authorization")).toBe(`Bearer ${TEST_OPENROUTER_KEY}`);
      const body = lab.openRouter.requestBody();
      expect(body).toMatchObject({ model: TEST_MODEL_ID, stream: true, max_tokens: 2000, reasoning: { effort: "low" } });
      expect(body.messages).toEqual(buildFirstGenerationMessages({ creatureCodegenPrompt: CREATURE_CODEGEN_PROMPT, inputs: promptInputs(USGS, POETRY) }));
      expect(body.messages[0]).toEqual({ role: "system", content: CREATURE_CODEGEN_PROMPT });
    });

    it("answers 503 model-not-configured without any call when MODEL_ID or the key is missing (R29.1, R29.3)", async () => {
      for (const [env, reason] of [
        [{ MODEL_ID: "" }, "model-id"],
        [{ MODEL_ID: "not a model id" }, "model-id"],
        [{ OPENROUTER_API_KEY: "" }, "api-key"],
        [{ OPENROUTER_API_KEY: "has spaces in it" }, "api-key"],
      ] as const) {
        const other = await openGenerateLab({ env: { ...MODEL_ENV, ...env } });
        const otherRun = await newRun(other, USGS, POETRY);
        other.openRouter.streams({ events: goodEvents });
        const { response } = await generate(other, { runId: otherRun, attempt: 0 });
        expect((await expectApiError(response, "model-not-configured")).reason).toBe(reason);
        expect(response.status).toBe(503);
        expect(other.openRouter.calls).toHaveLength(0);
      }
    });
  });

  describe("the Quota_Guard before the call (R28.1-R28.4, R28.8)", () => {
    it(`answers 429 with the reset time and makes no call once the day's ${String(QUOTA_LIMITS.global)} calls are used`, async () => {
      await seedQuota(lab, GLOBAL_QUOTA_SCOPE, QUOTA_LIMITS.global);
      lab.openRouter.streams({ events: goodEvents });
      const { response } = await generate(lab, { runId, attempt: 0 });
      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe(String(12 * 3600 - 1));
      expect(await expectApiError(response, "quota-exceeded")).toEqual({
        code: "quota-exceeded",
        message: API_ERRORS["quota-exceeded"].message,
        reason: "daily-limit",
        resetsAt: "2026-12-02T00:00:00.000Z",
      });
      expect(lab.openRouter.calls).toHaveLength(0);
      expect(await storedCopy(lab, runId, 0)).toBeNull();
    });

    it(`answers 429 with no call once this visitor's ${String(QUOTA_LIMITS.visitor)} calls are used, while another visitor still gets one`, async () => {
      await seedQuota(lab, await visitorKey(CLIENT_IP, lab.env.IP_SALT), QUOTA_LIMITS.visitor);
      lab.openRouter.streams({ events: goodEvents });
      const refused = await generate(lab, { runId, attempt: 0 });
      expect((await expectApiError(refused.response, "quota-exceeded")).reason).toBe("visitor-limit");
      expect(lab.openRouter.calls).toHaveLength(0);
      const allowed = await generate(lab, { runId, attempt: 0 }, { headers: { "CF-Connecting-IP": OTHER_IP } });
      expect(allowed.response.status).toBe(200);
      expect(lab.openRouter.calls).toHaveLength(1);
    });

    it("counts first generations and repairs alike (R28.1)", async () => {
      lab.openRouter.streams({ events: goodEvents });
      await generate(lab, { runId, attempt: 0 });
      await generate(lab, { runId, attempt: 1, repair: repairOf(2, "check 2 failed") });
      await generate(lab, { runId, attempt: 2, repair: { kind: "parse", errorText: "Unexpected token (4:2)" } });
      expect(lab.openRouter.calls).toHaveLength(3);
      expect(await quotaCounts(lab)).toEqual({ global: 3, visitor: 3 });
    });

    it("refuses a second call for the same Attempt with 409 and no call (R13.2)", async () => {
      lab.openRouter.streams({ events: goodEvents });
      await generate(lab, { runId, attempt: 0 });
      const again = await generate(lab, { runId, attempt: 0 });
      await expectApiError(again.response, "attempt-already-made");
      expect(again.response.status).toBe(409);
      expect(lab.openRouter.calls).toHaveLength(1);
      expect(await quotaCounts(lab)).toEqual({ global: 1, visitor: 1 });
    });

    it("maps OpenRouter's credit-limit refusals to the quota error (R28.8)", async () => {
      for (const [status, body] of [
        [402, { error: { code: 402, message: "Insufficient credits" } }],
        [403, { error: { code: 403, message: "Key limit exceeded", metadata: { limit_source: "openrouter_key_limit" } } }],
      ] as const) {
        const other = await openGenerateLab();
        const otherRun = await newRun(other, USGS, POETRY);
        other.openRouter.fails(status, body);
        const { response } = await generate(other, { runId: otherRun, attempt: 0 });
        expect(await expectApiError(response, "quota-exceeded")).toMatchObject({ reason: "credit-limit", resetsAt: "2026-12-02T00:00:00.000Z" });
        expect(other.openRouter.calls).toHaveLength(1);
        expect(extractGeneration((await storedCopy(other, otherRun, 0)) ?? "").failure?.kind).toBe("credit-limit");
      }
    });
  });

  describe("repairs (R22.2, R22.7)", () => {
    it("builds the repair prompt from the Server's copy of the previous Attempt, the failed check and the error text cut to 2,000 characters", async () => {
      lab.openRouter.streams({ events: goodEvents });
      await generate(lab, { runId, attempt: 0 });
      const errorText = `${"x".repeat(2_000)}TAIL`;
      const repair = { ...repairOf(3, errorText), previousCode: "stolen()" };
      const { response } = await generate(lab, { runId, attempt: 1, repair, previousCode: "stolen()" });
      expect(response.status).toBe(200);
      const messages = lab.openRouter.requestBody(1).messages;
      expect(messages).toEqual(
        buildRepairMessages({ creatureCodegenPrompt: CREATURE_CODEGEN_PROMPT, inputs: promptInputs(USGS, POETRY), previousCode: FIXTURE_CREATURE_CODE, failure: repairOf(3, errorText) }),
      );
      const user = messages[1]?.content ?? "";
      expect(user).toContain(FIXTURE_CREATURE_CODE);
      expect(user).toContain('check 3, "');
      expect(user).toContain("x".repeat(2_000));
      expect(user).not.toContain("TAIL");
      expect(user).not.toContain("stolen()");
    });

    it("refuses a repair with no stored previous Attempt, and makes no call", async () => {
      lab.openRouter.streams({ events: goodEvents });
      const { response } = await generate(lab, { runId, attempt: 1, repair: repairOf(1, "x") });
      expect((await expectApiError(response, "previous-attempt-unfinished")).reason).toBe("missing");
      expect(lab.openRouter.calls).toHaveLength(0);
      expect(await quotaCounts(lab)).toEqual({ global: 0, visitor: 0 });
    });

    it("refuses a repair while the previous Attempt is still being stored", async () => {
      await lab.db.prepare("INSERT INTO generation_text (run_id, attempt, raw_sse) VALUES (?1, 0, ?2)").bind(runId, newClaimMarker()).run();
      lab.openRouter.streams({ events: goodEvents });
      const { response } = await generate(lab, { runId, attempt: 1, repair: repairOf(1, "x") });
      expect((await expectApiError(response, "previous-attempt-unfinished")).reason).toBe("in-progress");
      expect(lab.openRouter.calls).toHaveLength(0);
    });

    it("refuses a repair after a generation failure, which buries the Run instead (R22.7)", async () => {
      lab.openRouter.streams({ events: goodEvents, hangAfter: 4 });
      await generate(lab, { runId, attempt: 0 });
      lab.openRouter.streams({ events: goodEvents });
      const { response } = await generate(lab, { runId, attempt: 1, repair: repairOf(1, "x") });
      expect((await expectApiError(response, "previous-attempt-unfinished")).reason).toBe("failed");
      expect(lab.openRouter.calls).toHaveLength(1);
    });
  });

  describe("the Run (R10.8, R22.6)", () => {
    it("answers 404 for an unknown or abandoned Run, and 409 once it has ended, without any call", async () => {
      lab.openRouter.streams({ events: goodEvents });
      await expectApiError((await generate(lab, { runId: "no-such-run", attempt: 0 })).response, "run-not-found");
      for (const [update, code] of [
        ["UPDATE runs SET state = 'abandoned' WHERE run_id = ?1", "run-not-found"],
        ["UPDATE runs SET state = 'buried' WHERE run_id = ?1", "run-closed"],
        ["UPDATE runs SET state = 'open', published = 1 WHERE run_id = ?1", "run-closed"],
      ] as const) {
        await lab.db.prepare(update).bind(runId).run();
        await expectApiError((await generate(lab, { runId, attempt: 0 })).response, code);
      }
      expect(lab.openRouter.calls).toHaveLength(0);
    });

    it("answers 409 inputs-missing without any call when a Dead_Card left the Run without an Input_Record", async () => {
      lab.upstream.answer = (url, init) => (url === QUOTABLE.url ? new Response("gone", { status: 410 }) : catalogAnswer([DOG])(url, init));
      const deadRun = await newRun(lab, DOG, QUOTABLE);
      lab.openRouter.streams({ events: goodEvents });
      const { response } = await generate(lab, { runId: deadRun, attempt: 0 });
      await expectApiError(response, "inputs-missing");
      expect(lab.openRouter.calls).toHaveLength(0);
      expect(await quotaCounts(lab)).toEqual({ global: 0, visitor: 0 });
    });
  });

  describe("deadlines and cancellation (R13.5, R13.6, R13.8)", () => {
    it("ends a stream that goes quiet at the idle deadline, cancels the call, and tells the Page and the copy why", async () => {
      lab.openRouter.streams({ events: goodEvents, hangAfter: 5 });
      const { text } = await generate(lab, { runId, attempt: 0 });
      expect(text.startsWith(goodEvents.slice(0, 5).join(""))).toBe(true);
      expect(text).toContain(`event: ${GUARD_EVENT_NAME}`);
      expect(lab.openRouter.lastSignal?.aborted).toBe(true);
      expect(extractGeneration(text).failure).toMatchObject({ kind: "idle-timeout", errorType: "generation-timeout" });
      expect(await storedCopy(lab, runId, 0)).toBe(text);
    });

    it("ends a stream that keeps going past the total deadline", async () => {
      const slow = await openGenerateLab({ generationDeadlines: { first: { totalMs: 400, idleMs: 300 }, repair: DEADLINES.repair } });
      const slowRun = await newRun(slow, USGS, POETRY);
      slow.openRouter.streams({ events: goodEvents, gapMs: 40 });
      const { text } = await generate(slow, { runId: slowRun, attempt: 0 });
      expect(extractGeneration(text).failure?.kind).toBe("total-timeout");
      expect(slow.openRouter.lastSignal?.aborted).toBe(true);
      expect(await storedCopy(slow, slowRun, 0)).toBe(text);
    });

    it("uses the repair deadlines for a repair", async () => {
      const strict = await openGenerateLab({ generationDeadlines: { first: DEADLINES.first, repair: { totalMs: 300, idleMs: 250 } } });
      const strictRun = await newRun(strict, USGS, POETRY);
      strict.openRouter.streams({ events: goodEvents });
      await generate(strict, { runId: strictRun, attempt: 0 });
      strict.openRouter.streams({ events: goodEvents, gapMs: 40 });
      const { text } = await generate(strict, { runId: strictRun, attempt: 1, repair: repairOf(4, "x") });
      expect(extractGeneration(text).failure?.kind).toBe("total-timeout");
    });

    it("answers 502 generation-failed with the category when the response never starts, and records it", async () => {
      lab.openRouter.streams({ events: goodEvents, headersAfterMs: "hang" });
      const { response } = await generate(lab, { runId, attempt: 0 });
      expect(response.status).toBe(502);
      expect((await expectApiError(response, "generation-failed")).reason).toBe("idle-timeout");
      expect(lab.openRouter.lastSignal?.aborted).toBe(true);
      expect(extractGeneration((await storedCopy(lab, runId, 0)) ?? "").failure?.kind).toBe("idle-timeout");
    });

    it("answers 502 generation-failed network when OpenRouter cannot be reached", async () => {
      lab.openRouter.unreachable();
      const { response } = await generate(lab, { runId, attempt: 0 });
      expect((await expectApiError(response, "generation-failed")).reason).toBe("network");
    });

    it("cancels the model call when the visitor's connection closes, and the copy records the abort", async () => {
      lab.openRouter.streams({ events: goodEvents, gapMs: 20 });
      const visitor = new AbortController();
      const { response, settled } = await lab.startGenerate({ runId, attempt: 0 }, { signal: visitor.signal });
      const reader = response.body?.getReader();
      expect(reader).toBeDefined();
      await reader?.read();
      expect(lab.openRouter.lastSignal?.aborted).toBe(false);
      visitor.abort();
      await reader?.cancel().catch(() => undefined);
      await settled;
      expect(lab.openRouter.lastSignal?.aborted).toBe(true);
      const copy = (await storedCopy(lab, runId, 0)) ?? "";
      expect(extractGeneration(copy).failure).toMatchObject({ kind: "aborted", errorType: "lost-connection" });
      expect(copy.length).toBeLessThan(goodStream.length);
    });
  });

  describe("secrets (R13.9, R29.2)", () => {
    it("keeps the key and provider headers out of error responses, stored copies and logs", async () => {
      const logged: string[] = [];
      for (const method of ["log", "info", "warn", "error"] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(" "));
        });
      }
      const providerHeaders = { "X-Provider-Secret": "provider-header-value-41", "Set-Cookie": "session=provider-cookie-77" };
      for (const status of [400, 401, 429, 500, 503]) {
        const other = await openGenerateLab();
        const otherRun = await newRun(other, USGS, POETRY);
        other.openRouter.fails(status, { error: { code: status, message: `Bad key ${TEST_OPENROUTER_KEY} (Bearer ${TEST_OPENROUTER_KEY})` } }, providerHeaders);
        const { response, text } = await generate(other, { runId: otherRun, attempt: 0 });
        expect(response.status).toBe(502);
        const stored = (await storedCopy(other, otherRun, 0)) ?? "";
        for (const output of [text, stored, JSON.stringify([...response.headers])]) {
          expect(output).not.toContain(TEST_OPENROUTER_KEY);
          expect(output).not.toContain("provider-header-value-41");
          expect(output).not.toContain("provider-cookie-77");
        }
        expect(response.headers.get("Set-Cookie")).toBeNull();
        expect(response.headers.get("X-Provider-Secret")).toBeNull();
      }
      for (const line of logged) expect(line).not.toContain(TEST_OPENROUTER_KEY);
    });
  });
}
