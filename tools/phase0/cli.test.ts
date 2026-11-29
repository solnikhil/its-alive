// Task 6.8: the Phase 0 CLI end to end, against a fake OpenRouter.
//
// No test makes a paid call. The fake is a `fetch` replacement that answers
// the real OpenRouter client (packages/shared/src/openrouter.ts) with
// recorded-format SSE bodies: content deltas split across chunks, a final
// usage chunk with `cost` and `completion_tokens`, then `data: [DONE]`. What
// it streams is a scripted Generation_Text around the task 6.4 fixture
// creatures, so everything after the transport is real: the Prompt_Builder,
// the Stream_Splitter, the Parse_Check, the locked-down sandbox children, the
// ALIVE checks 1–5, the cost ledger, the report writers and the pairs file.
//
// The fixtures are written against usgs-earthquakes + poetrydb, so the tests
// inject a sample loader that gives every Pair those two cards' saved
// samples. The Pairs themselves (ids, order, prompt text naming the cards)
// are still the recorded draw; `loadPairSamples` is covered by task 6.4.

import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OpenRouterKey, web, type WebFetch, type WebFetchInit } from "@its-alive/shared";

import { UsageError, parsePhase0Args, runPhase0, type Phase0Deps, type Phase0Outcome } from "./cli.ts";
import type { PairSamples } from "./evaluate.ts";
import { createLimiter } from "./evaluate.ts";
import { loadPairSamples, REPO_ROOT } from "./pair-samples.ts";
import { drawPairs, liveCardIds, parsePairsFile } from "./pairs.ts";
import type { ResultsFile } from "./report.ts";
import { reportFileName, resultsFileName } from "./report.ts";
import { createRunSession, runModel } from "./runner.ts";
import { SANDBOX_TIMEOUT_MS, sandboxRuntimeProblem } from "./sandbox-runner.ts";

// Not key-shaped on purpose, so the secret scan stays quiet; the tests only need a recognisable value.
const KEY_TEXT = "fake-openrouter-key-for-the-phase0-cli-tests";
const MODEL_1 = "openai/gpt-oss-120b";
const MODEL_2 = "anthropic/claude-haiku-5.5";
const SEED = 20261130;
const CALL_COST_USD = 0.0004;
const TIMEOUT_MS = SANDBOX_TIMEOUT_MS * 6;

const limiter = createLimiter(8);
let samples: PairSamples;
const code: Record<string, string> = {};
const dirs: string[] = [];

beforeAll(async () => {
  samples = await loadPairSamples("usgs-earthquakes", "poetrydb");
  for (const name of ["good", "ignores-input"]) {
    code[name] = await readFile(new URL(`./fixtures/${name}.creature.js`, import.meta.url), "utf8");
  }
});

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "phase0-cli-"));
  dirs.push(dir);
  return dir;
}

// ---------------------------------------------------------------------------
// The fake OpenRouter

function generationText(creature: string, options: { omitEnd?: boolean } = {}): string {
  return [
    "@@REQUIREMENTS@@",
    "WHEN the creature wakes THE SYSTEM SHALL read the quake and the poem",
    "@@DESIGN@@",
    "Magnitude sets how many lines show and how hard the title shakes.",
    "@@CODE@@",
    creature.trimEnd(),
    ...(options.omitEnd === true ? [] : ["@@END@@"]),
    "",
  ].join("\n");
}

function sseBody(text: string): string {
  const pieces: string[] = [];
  // Cut the text into uneven chunks, so markers and lines straddle deltas.
  for (let i = 0, size = 7; i < text.length; i += size, size = (size * 5) % 61 + 3) pieces.push(text.slice(i, i + size));
  const chunk = (delta: object, extra: object = {}): string =>
    `data: ${JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`;
  return [
    ": OPENROUTER PROCESSING\n\n",
    chunk({ reasoning: "thinking" }),
    ...pieces.map((content) => chunk({ content })),
    `data: ${JSON.stringify({
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { content: "" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 2100, completion_tokens: 640, cost: CALL_COST_USD },
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

interface Call {
  readonly model: string;
  readonly user: string;
  readonly repair: boolean;
  readonly authorization: string | undefined;
}

type Script = (call: Call, nthFirstGeneration: number) => { status: number; body: string };

interface FakeOpenRouter {
  readonly fetch: WebFetch;
  readonly calls: Call[];
}

function fakeOpenRouter(script: Script): FakeOpenRouter {
  const calls: Call[] = [];
  let firsts = 0;
  const fetch: WebFetch = async (_url: string, init: WebFetchInit) => {
    const body = JSON.parse(init.body) as { model: string; messages: { role: string; content: string }[] };
    const user = body.messages.find((m) => m.role === "user")?.content ?? "";
    const call: Call = { model: body.model, user, repair: user.includes("\n## Repair\n"), authorization: init.headers.Authorization };
    calls.push(call);
    const answer = script(call, call.repair ? -1 : firsts++);
    const bytes = new web.TextEncoder().encode(answer.body);
    // Give the event loop a turn, as a network would.
    await new Promise((resolve) => setTimeout(resolve, 1));
    return {
      status: answer.status,
      body: new web.ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    };
  };
  return { fetch, calls };
}

const ok = (text: string): { status: number; body: string } => ({ status: 200, body: sseBody(text) });

// ---------------------------------------------------------------------------
// Running the CLI

interface Captured {
  out: string;
  err: string;
}

async function run(argv: readonly string[], fake: FakeOpenRouter, extra: Partial<Phase0Deps> = {}): Promise<Phase0Outcome & Captured> {
  const captured: Captured = { out: "", err: "" };
  const command = parsePhase0Args(argv, REPO_ROOT, REPO_ROOT);
  const outcome = await runPhase0(command, {
    repoRoot: REPO_ROOT,
    out: { write: (text) => void (captured.out += text) },
    err: { write: (text) => void (captured.err += text) },
    key: () => new OpenRouterKey(KEY_TEXT),
    fetch: fake.fetch,
    freshSeed: () => SEED,
    sandboxLimiter: limiter,
    loadSamples: () => Promise.resolve(samples),
    nodeVersion: "test",
    ...extra,
  });
  return { ...outcome, ...captured };
}

async function readResults(dir: string, model: string): Promise<ResultsFile> {
  return JSON.parse(await readFile(join(dir, resultsFileName(model)), "utf8")) as ResultsFile;
}

// ---------------------------------------------------------------------------

describe.concurrent("phase0 CLI with a fake OpenRouter", () => {
  it(
    "runs two models over the same recorded Pairs: one ALIVE everywhere, one ALIVE only after a format or check repair",
    async () => {
      const dir = await tempDir();
      const fake = fakeOpenRouter((call, nth) => {
        if (call.model === MODEL_1) return ok(generationText(code.good ?? ""));
        if (call.repair) return ok(generationText(code.good ?? ""));
        // MODEL_2's first generations alternate: a missing @@END@@, then a creature that ignores B.
        return nth % 2 === 0 ? ok(generationText(code.good ?? "", { omitEnd: true })) : ok(generationText(code["ignores-input"] ?? ""));
      });
      const outcome = await run([MODEL_1, MODEL_2, "--out-dir", dir], fake);
      expect(outcome.err).toBe("");
      expect(outcome.exitCode).toBe(0);

      // The Pairs were drawn from the seed and saved.
      const pairs = parsePairsFile(await readFile(join(dir, "pairs.json"), "utf8"));
      expect(pairs.seed).toBe(SEED);
      expect(pairs.pairs).toEqual(drawPairs(SEED, liveCardIds()));
      expect(outcome.out).toContain(`Drew 10 Pairs from seed ${String(SEED)}`);

      // Model 1: ten ALIVE on the first attempt, ten calls.
      const first = await readResults(dir, MODEL_1);
      expect(first.summary).toMatchObject({ pairs: 10, alive: 10, firstAttemptAlive: 10, calls: 10, repairsUsed: 0, complete: true, outputTokens: 6400 });
      expect(first.summary.chargedUsd).toBeCloseTo(10 * CALL_COST_USD, 10);
      expect(first.checks).toBe("1-5");
      expect(first.pairs.map((p) => ({ a: p.pair.a, b: p.pair.b }))).toEqual(pairs.pairs.map((p) => ({ a: p.a, b: p.b })));
      const alive = first.pairs[0]?.attempts[0];
      expect(alive).toMatchObject({ stage: "alive", failedCheck: null, attempt: 0, outputTokens: 640, reportedCostUsd: CALL_COST_USD, meta: { name: "Seismic Scribe", mood: "ominous" } });
      expect(alive?.sections?.code.trim()).toBe(code.good?.trim());
      expect(alive?.firstTokenMs).not.toBeNull();

      // Model 2: every Pair needed exactly one repair; half for format, half for check 3.
      const second = await readResults(dir, MODEL_2);
      expect(second.summary).toMatchObject({ pairs: 10, alive: 10, firstAttemptAlive: 0, calls: 20, repairsUsed: 10, complete: true });
      const firstAttempts = second.pairs.map((p) => p.attempts[0]);
      expect(firstAttempts.filter((a) => a?.stage === "format")).toHaveLength(5);
      expect(firstAttempts.filter((a) => a?.stage === "checks" && a.check === 3)).toHaveLength(5);
      for (const pair of second.pairs) expect(pair).toMatchObject({ outcome: "alive", aliveAttempt: 1 });
      const format = firstAttempts.find((a) => a?.stage === "format");
      expect(format?.errorText).toContain("@@END@@");

      // The repair prompts named the failure and carried the previous code (R22.2).
      const repairs = fake.calls.filter((c) => c.model === MODEL_2 && c.repair);
      expect(repairs).toHaveLength(10);
      expect(repairs.filter((c) => c.user.includes("Failed check: format"))).toHaveLength(5);
      expect(repairs.filter((c) => c.user.includes('Failed check: check 3, "both inputs matter"'))).toHaveLength(5);
      for (const repair of repairs) expect(repair.user).toContain("=== BEGIN DATA previous-code ===");

      // Reports: the measures task 7 needs, and the full source of every ALIVE creature.
      const report = await readFile(join(dir, reportFileName(MODEL_2)), "utf8");
      expect(report).toContain("| ALIVE | 10 of 10 |");
      expect(report).toContain("| First-attempt ALIVE (no repair) | 0 of 10 |");
      expect(report).toContain("Median time to first token");
      expect(report).toContain("## ALIVE creatures");
      expect(report.split("const meta = { name: \"Seismic Scribe\"").length - 1).toBe(10);
      expect(report).toContain("check 3 (both inputs matter)");

      // Panels and the running total went to the terminal.
      expect(outcome.out).toContain("── REQUIREMENTS ──");
      expect(outcome.out).toContain("── CODE ──");
      expect(outcome.out).toContain("→ ALIVE (checks 1–5): Seismic Scribe (ominous)");
      expect(outcome.out).toContain("→ format failure:");
      expect(outcome.out).toMatch(/run total \$0\.\d+ of the \$1\.0000 cap/);
      expect(outcome.out).not.toContain("@@CODE@@");

      // The key went only into the Authorization header: nowhere in the output or the files.
      for (const call of fake.calls) expect(call.authorization).toBe(`Bearer ${KEY_TEXT}`);
      const files = await readdir(dir);
      expect(files.sort()).toEqual(["pairs.json", reportFileName(MODEL_2), reportFileName(MODEL_1), resultsFileName(MODEL_2), resultsFileName(MODEL_1)].sort());
      for (const file of files) expect(await readFile(join(dir, file), "utf8")).not.toContain(KEY_TEXT);
      expect(outcome.out).not.toContain(KEY_TEXT);
    },
    TIMEOUT_MS,
  );

  it(
    "stops before the call that could pass the cap, and keeps the reports honest",
    async () => {
      const dir = await tempDir();
      // Every generation fails the format check, so each Pair uses all three Attempts and no sandbox runs.
      const fake = fakeOpenRouter(() => ok("Here is a creature, without any markers.\n"));
      const capUsd = 0.006;
      const outcome = await run([MODEL_1, MODEL_2, "--out-dir", dir, "--cap", String(capUsd), "--concurrency", "1"], fake);
      expect(outcome.exitCode).toBe(1);
      expect(outcome.err).toContain("Run stopped (cost-cap)");

      const results = await readResults(dir, MODEL_1);
      const stop = results.stop;
      expect(stop?.kind).toBe("cost-cap");
      expect(stop?.message).toContain("no further call is made");
      const made = fake.calls.length;
      expect(results.summary.calls).toBe(made);
      // Every call made was charged its reported cost and the total stays within the cap...
      expect(outcome.spentUsd).toBeCloseTo(made * CALL_COST_USD, 10);
      expect(outcome.spentUsd).toBeLessThanOrEqual(capUsd);
      // ...and the refused call's worst case, on top of what was charged, would have passed it.
      const refusal = stop?.refusal;
      if (refusal === null || refusal === undefined) throw new Error("expected the ledger's refusal");
      expect(refusal.spentUsd).toBeCloseTo(outcome.spentUsd, 10);
      expect(refusal.reservedUsd).toBe(0);
      expect(refusal.spentUsd + refusal.worstCaseUsd).toBeGreaterThan(capUsd);
      // The last call made was allowed: what was charged before it plus its worst case fit the cap.
      const lastMade = results.pairs.flatMap((p) => p.attempts).at(-1);
      expect(outcome.spentUsd - CALL_COST_USD + (lastMade?.worstCaseUsd ?? Infinity)).toBeLessThanOrEqual(capUsd);
      expect(made).toBeGreaterThan(0);
      expect(made).toBeLessThan(30);
      expect(results.summary.complete).toBe(false);
      expect(results.pairs.some((p) => p.outcome === "stopped")).toBe(true);
      expect(await readFile(join(dir, reportFileName(MODEL_1)), "utf8")).toContain("**Incomplete.**");

      // The second model made no call and got no report.
      expect(fake.calls.every((c) => c.model === MODEL_1)).toBe(true);
      expect((await readdir(dir)).includes(reportFileName(MODEL_2))).toBe(false);

      // Concurrency 1 streams the panels live; the splitter's text, never the markers.
      expect(outcome.out).toContain("━━ openai/gpt-oss-120b · Pair 1/10");
    },
    TIMEOUT_MS,
  );

  it(
    "stops the whole run on a credit-limit answer",
    async () => {
      const dir = await tempDir();
      const fake = fakeOpenRouter(() => ({
        status: 402,
        body: JSON.stringify({ error: { code: 402, message: "Insufficient credits. Add more using https://openrouter.ai/credits" } }),
      }));
      const outcome = await run([MODEL_1, MODEL_2, "--out-dir", dir, "--concurrency", "1"], fake);
      expect(outcome.exitCode).toBe(1);
      expect(fake.calls).toHaveLength(1);
      const results = await readResults(dir, MODEL_1);
      expect(results.stop?.kind).toBe("credit-limit");
      expect(results.pairs[0]).toMatchObject({ outcome: "stopped" });
      expect(results.pairs[0]?.attempts[0]).toMatchObject({ stage: "generate", failedCheck: "credit-limit", errorType: "provider-credit-limit" });
      // No cost was reported, so the call is charged at its worst case.
      expect(results.pairs[0]?.attempts[0]?.chargedUsd).toBe(results.pairs[0]?.attempts[0]?.worstCaseUsd);
      expect(results.pairs.slice(1).every((p) => p.outcome === "not-run")).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "--seed-pairs prints only the survivors, writes nothing and needs the recorded Pairs",
    async () => {
      const dir = await tempDir();
      // The first three first generations live; every other call, repairs included, has no markers.
      const fake = fakeOpenRouter((call, nth) => (!call.repair && nth < 3 ? ok(generationText(code.good ?? "")) : ok("no markers\n")));

      // Without pairs.json it refuses before any call.
      const missing = await run(["--seed-pairs", "--model", MODEL_1, "--out-dir", dir], fake);
      expect(missing.exitCode).toBe(2);
      expect(missing.err).toContain("--seed-pairs needs the recorded Pairs");
      expect(fake.calls).toHaveLength(0);

      await writeFile(join(dir, "pairs.json"), `${JSON.stringify(
        { version: 1, algorithm: "xorshift32-fisher-yates-v1", seed: SEED, liveCards: liveCardIds(), samples: "fossil+second", drawnAt: "2026-11-30T00:00:00.000Z", pairs: drawPairs(SEED, liveCardIds()) },
        null,
        2,
      )}\n`);
      const outcome = await run(["--seed-pairs", "--model", MODEL_1, "--out-dir", dir], fake);
      expect(outcome.exitCode).toBe(0);
      const lines = outcome.out.trimEnd().split("\n");
      expect(lines.filter((l) => l.startsWith("ALIVE "))).toHaveLength(3);
      expect(lines.at(-2)).toBe(`3 of 10 Pairs ALIVE (checks 1–5) for ${MODEL_1}`);
      expect(lines.at(-1)).toMatch(/^Run total: \$0\.\d+ of the \$1\.0000 cap\.$/);
      expect(outcome.out).not.toContain("──");
      expect(await readdir(dir)).toEqual(["pairs.json"]);
    },
    TIMEOUT_MS,
  );

  it("refuses on a Node too old for the sandbox before drawing Pairs, reading the key or calling the model", async () => {
    const dir = await tempDir();
    const fake = fakeOpenRouter(() => ok(generationText(code.good ?? "")));
    let keyReads = 0;
    const outcome = await run([MODEL_1, "--out-dir", dir], fake, {
      sandboxRuntime: () => sandboxRuntimeProblem("24.12.0"),
      key: () => {
        keyReads += 1;
        return new OpenRouterKey(KEY_TEXT);
      },
    });
    expect(outcome.exitCode).toBe(2);
    expect(outcome.err).toContain("No model was called: the sandbox needs Node 26.13.1 or later");
    expect(outcome.err).toContain("this is Node 24.12.0");
    expect(fake.calls).toHaveLength(0);
    expect(keyReads).toBe(0);
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("phase0 CLI arguments", () => {
  const parse = (...argv: string[]): ReturnType<typeof parsePhase0Args> => parsePhase0Args(argv, REPO_ROOT, REPO_ROOT);

  it("refuses an unknown model id before anything runs", () => {
    expect(() => parse("openai/gpt-4o")).toThrow(UsageError);
    expect(() => parse("openai/gpt-4o")).toThrow(/No price is known for "openai\/gpt-4o"/);
    expect(() => parse("--seed-pairs", "--model", "")).toThrow(/model id is empty/);
  });

  it("refuses a model the runner has no price for, even when called directly", async () => {
    const fake = fakeOpenRouter(() => ok(""));
    const session = createRunSession({ key: new OpenRouterKey(KEY_TEXT), creatureCodegenPrompt: "x", capUsd: 1, loadSamples: () => Promise.resolve(samples), fetch: fake.fetch });
    await expect(runModel(session, "some/unpriced-model", drawPairs(SEED, liveCardIds()))).rejects.toThrow(RangeError);
    expect(fake.calls).toHaveLength(0);
  });

  it("keeps the cap at $1 unless --allow-over-cap is given", () => {
    expect(parse(MODEL_1).capUsd).toBe(1);
    expect(parse(MODEL_1, "--cap", "0.25").capUsd).toBe(0.25);
    expect(() => parse(MODEL_1, "--cap", "1.5")).toThrow(/needs the user's approval and --allow-over-cap/);
    expect(parse(MODEL_1, "--cap", "1.5", "--allow-over-cap").capUsd).toBe(1.5);
    expect(() => parse(MODEL_1, "--cap", "0")).toThrow(UsageError);
    expect(() => parse(MODEL_1, "--cap", "-1")).toThrow(UsageError);
  });

  it("checks concurrency, seeds and the seed-pairs mode's shape", () => {
    expect(parse(MODEL_1).concurrency).toBe(3);
    expect(() => parse(MODEL_1, "--concurrency", "4")).toThrow(UsageError);
    expect(() => parse(MODEL_1, "--seed", "0")).toThrow(UsageError);
    expect(parse(MODEL_1, "--seed", "42").seed).toBe(42);
    expect(() => parse("--seed-pairs", MODEL_1, MODEL_2)).toThrow(/exactly one model/);
    expect(() => parse("--seed-pairs", "--model", MODEL_1, "--seed", "4")).toThrow(UsageError);
    expect(() => parse(MODEL_1, MODEL_1)).toThrow(/named twice/);
    expect(parse(MODEL_1, "--model", MODEL_2).models).toEqual([MODEL_1, MODEL_2]);
  });

  it("refuses a --seed that differs from the recorded one, and reuses the recorded Pairs otherwise", async () => {
    const dir = await tempDir();
    const fake = fakeOpenRouter(() => ({ status: 401, body: JSON.stringify({ error: { code: 401, message: "No auth credentials found" } }) }));
    const first = await run([MODEL_1, "--out-dir", dir, "--seed", "7", "--concurrency", "1"], fake);
    // A bad key stops the run at the first call.
    expect(first.exitCode).toBe(1);
    expect(fake.calls).toHaveLength(1);
    expect(first.results[0]?.stop?.kind).toBe("auth");
    const recorded = await readFile(join(dir, "pairs.json"), "utf8");
    expect(parsePairsFile(recorded).seed).toBe(7);

    const mismatch = await run([MODEL_1, "--out-dir", dir, "--seed", "8"], fake);
    expect(mismatch.exitCode).toBe(2);
    expect(mismatch.err).toContain("records seed 7, not 8");

    const again = await run([MODEL_1, "--out-dir", dir], fake);
    expect(again.pairs?.pairs).toEqual(drawPairs(7, liveCardIds()));
    expect(await readFile(join(dir, "pairs.json"), "utf8")).toBe(recorded);
  });

});
