// Task 6.4: prove the ALIVE checks can fail (R16.3, R16.5, R21.3–R21.7).
//
// Every fixture in `fixtures/` is a hand-written creature in the style the
// model writes, against the real shapes of one catalog Pair: USGS
// earthquakes (A) and PoetryDB (B), with their saved Fossils and
// Second_Samples. Each one goes through the same `evaluateCreature` the
// Phase 0 CLI uses: Parse_Check, then real locked-down sandbox children for
// the base, both swaps and every button, then `checkExecutions`. Nothing is
// mocked.
//
// For every broken fixture the test asserts three things:
//   1. the stage and the check number it is reported under;
//   2. that the error text names the cause, so the repair prompt can act on it;
//   3. that it fails for exactly the intended reason: every check that can
//      be evaluated on its own (see `independentFailures`) passes except the
//      intended one, so a fixture cannot pass this test by being broken in
//      some other, accidental way.
//
// Decisions (recorded in docs/kiro-log.md):
//   - `random-in-view` (Math.random in view) passes checks 1–5. The Harness
//     seeds Math.random identically for every Execution, so the value is the
//     same in the base view, both swaps and every press; it cannot fake
//     check 3 or break check 4, and it will replay (check 6). The Parse_Check
//     reports a "clock-or-random" warning, which the Phase 0 report shows.
//   - The network fixtures are caught where the first layer can see them:
//     a free `fetch`, `globalThis` or `import()` by the Parse_Check; the
//     `(() => {}).constructor` and sloppy-`this` routes, which name nothing
//     forbidden, by the Harness stubs at run time (check 5, forbidden-api),
//     even though each creature catches the error and returns a valid view.
//   - `net-import` is also run straight through the sandbox runner, skipping
//     the Parse_Check, to prove the runtime layer reports import() on its
//     own (this test found that it did not; see the evidence log).
//
// The fixtures run concurrently over one shared limiter, so the three 10 s
// timeouts of `loops-forever` overlap the rest and the file takes about as
// long as one timeout.

import { readFile } from "node:fs/promises";
import process from "node:process";
import { beforeAll, describe, expect, it } from "vitest";

import type { AliveCheckNumber } from "@its-alive/shared";
import type { VerdictInput } from "@its-alive/shared/verdict";
import {
  VerdictInputError,
  checkBothInputsMatter,
  checkBothInputsRead,
  checkButtonsDoSomething,
  checkNoFaults,
  checkShowsSomethingReal,
} from "@its-alive/shared/verdict";

import type { ChecksStageEvaluation, CreatureEvaluation, PairSamples, ParseStageEvaluation } from "./evaluate.ts";
import { createLimiter, evaluateCreature } from "./evaluate.ts";
import { loadPairSamples } from "./pair-samples.ts";
import { OS_INJECTED_ENV, SANDBOX_TIMEOUT_MS, runExecution } from "./sandbox-runner.ts";

const limiter = createLimiter(8);
let samples: PairSamples;

beforeAll(async () => {
  samples = await loadPairSamples("usgs-earthquakes", "poetrydb");
});

function fixture(name: string): Promise<string> {
  return readFile(new URL(`./fixtures/${name}.creature.js`, import.meta.url), "utf8");
}

const evaluations = new Map<string, Promise<CreatureEvaluation>>();

/** One evaluation per fixture, shared by the tests that read it. */
function evaluateFixture(name: string): Promise<CreatureEvaluation> {
  let evaluation = evaluations.get(name);
  if (evaluation === undefined) {
    evaluation = fixture(name).then((code) => evaluateCreature(code, samples, { limiter }));
    evaluations.set(name, evaluation);
  }
  return evaluation;
}

function checksStage(evaluation: CreatureEvaluation): ChecksStageEvaluation {
  if (evaluation.stage !== "checks") {
    const why = evaluation.stage === "parse" ? evaluation.failure.errorText : evaluation.message;
    throw new Error(`expected the checks stage, got ${evaluation.stage}: ${why}`);
  }
  return evaluation;
}

function parseStage(evaluation: CreatureEvaluation): ParseStageEvaluation {
  if (evaluation.stage !== "parse") throw new Error(`expected the parse stage, got ${evaluation.stage}`);
  return evaluation;
}

/**
 * Every check that fails when evaluated on its own. Checks 2–4 read views,
 * so they are evaluated only on records that have them; check 3 and 4 also
 * assume check 2 passed. A check that cannot be evaluated on this record
 * (VerdictInputError: a faulted Execution has no view) is left out.
 */
function independentFailures(input: VerdictInput): AliveCheckNumber[] {
  const failed: AliveCheckNumber[] = [];
  const attempt = (number: AliveCheckNumber, check: () => unknown): boolean => {
    try {
      if (check() !== undefined) {
        failed.push(number);
        return false;
      }
      return true;
    } catch (error) {
      if (error instanceof VerdictInputError) return false;
      throw error;
    }
  };
  attempt(5, () => checkNoFaults(input));
  attempt(1, () => checkBothInputsRead(input.base));
  if (attempt(2, () => checkShowsSomethingReal(input))) {
    attempt(3, () => checkBothInputsMatter(input));
    attempt(4, () => checkButtonsDoSomething(input));
  }
  return failed.sort((a, b) => a - b);
}

const TEST_TIMEOUT_MS = SANDBOX_TIMEOUT_MS * 3;

describe.concurrent("evaluateCreature: the good creature", () => {
  it(
    "passes checks 1–5 with every Execution run in the sandbox",
    async () => {
      const evaluation = checksStage(await evaluateFixture("good"));
      expect(evaluation.failure).toBeNull();
      expect(evaluation.passed).toBe(true);
      expect(evaluation.meta).toEqual({ name: "Seismic Scribe", mood: "ominous" });
      expect(evaluation.warnings).toEqual([]);
      expect(independentFailures(evaluation.input)).toEqual([]);

      // Base, A swap, B swap, then one press per button in Block order.
      expect(evaluation.executions.map((e) => e.role)).toEqual([
        { kind: "base" },
        { kind: "a-swapped" },
        { kind: "b-swapped" },
        { kind: "button", index: 0, action: "next" },
        { kind: "button", index: 1, action: "aftershock" },
      ]);
      expect(evaluation.input.base.fetchLog).toEqual(["A", "B"]);
      for (const button of evaluation.input.buttons) expect(button.execution.fetchLog).toEqual([]);
      expect(evaluation.setupState).toMatchObject({ mag: 1.3, title: "Ozymandias", verse: 0, aftershocks: 0 });

      // The swaps really saw the Second_Samples.
      expect(JSON.stringify(evaluation.input.aSwapped?.view?.value)).toContain("70 km WSW of Modisi, Indonesia");
      expect(JSON.stringify(evaluation.input.bSwapped?.view?.value)).toContain("The Raven");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "gives no sandbox child the parent's OPENROUTER_API_KEY",
    async () => {
      const saved = process.env.OPENROUTER_API_KEY;
      process.env.OPENROUTER_API_KEY = "dummy-value-set-by-the-evaluate-test";
      try {
        const evaluation = checksStage(await evaluateCreature(await fixture("good"), samples, { limiter }));
        expect(evaluation.executions).toHaveLength(5);
        for (const { result } of evaluation.executions) {
          const keys = result.diagnostics.childEnvKeys;
          expect(keys).not.toBeNull();
          expect(keys).not.toContain("OPENROUTER_API_KEY");
          for (const key of keys ?? []) expect(OS_INJECTED_ENV).toContain(key);
        }
      } finally {
        if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
        else process.env.OPENROUTER_API_KEY = saved;
      }
    },
    TEST_TIMEOUT_MS,
  );
});

interface CheckFailureCase {
  readonly name: string;
  readonly check: AliveCheckNumber;
  readonly errorType: string;
  /** Every fragment must appear in the error text. */
  readonly mentions: readonly string[];
  /** The checks that fail when evaluated on their own; usually only `check`. */
  readonly independent: readonly AliveCheckNumber[];
}

const CHECK_FAILURES: readonly CheckFailureCase[] = [
  { name: "never-fetches-b", check: 1, errorType: "check-failed", mentions: ["fetched A once and B 0 times", "requests in order: A"], independent: [1, 3] },
  { name: "shows-undefined", check: 2, errorType: "invalid-blocks", mentions: ["the first call", "$[1].value", "(wrong-type)", "got undefined"], independent: [2] },
  { name: "shows-nan", check: 2, errorType: "invalid-blocks", mentions: ["$[1].value", "(not-finite)", "NaN"], independent: [2] },
  { name: "shows-undefined-text", check: 2, errorType: "invalid-blocks", mentions: ["$[1].by", "(placeholder-text)", '"by undefined"'], independent: [2] },
  { name: "image-not-from-data", check: 2, errorType: "invalid-blocks", mentions: ["$[1].src", "(image-src-unknown)"], independent: [2] },
  { name: "two-titles", check: 2, errorType: "invalid-blocks", mentions: ["$[1]", "(single-title)"], independent: [2] },
  { name: "ignores-input", check: 3, errorType: "check-failed", mentions: ["sample B replaced", "must depend on values read from B"], independent: [3] },
  { name: "dead-button", check: 4, errorType: "check-failed", mentions: ['button 1 ("Next verse", action "next-verse")', "changed nothing but that button"], independent: [4] },
  { name: "own-label-only", check: 4, errorType: "check-failed", mentions: ['button 1 ("Listen", action "listen")', "Stop listening"], independent: [4] },
  { name: "throws", check: 5, errorType: "thrown", mentions: ["the first call", "an error in setup", "TypeError", "reading 'lines'"], independent: [5] },
  { name: "loops-forever", check: 5, errorType: "execution-timeout", mentions: ["a timeout", "did not finish within 10,000 ms"], independent: [5] },
  { name: "on-not-json", check: 5, errorType: "state-not-json", mentions: ['the press of button 2 (action "aftershock")', "a state that is not plain JSON in on"], independent: [5] },
  { name: "net-constructor", check: 5, errorType: "forbidden-api", mentions: ["a forbidden call in setup", "constructor is not allowed"], independent: [5] },
  { name: "net-sloppy-this", check: 5, errorType: "forbidden-api", mentions: ["a forbidden call in setup", "fetch is not allowed (network)"], independent: [5] },
];

describe.concurrent("evaluateCreature: broken creatures fail the intended check", () => {
  for (const c of CHECK_FAILURES) {
    it(
      `${c.name} fails check ${String(c.check)} (${c.errorType})`,
      async () => {
        const evaluation = checksStage(await evaluateFixture(c.name));
        expect(evaluation.passed).toBe(false);
        expect(evaluation.failure).toMatchObject({ kind: "check", check: c.check, errorType: c.errorType });
        for (const fragment of c.mentions) expect(evaluation.failure?.errorText).toContain(fragment);
        expect(independentFailures(evaluation.input)).toEqual(c.independent);
      },
      TEST_TIMEOUT_MS,
    );
  }

  it(
    "loops-forever is stopped by the 10 s watchdog in every setup Execution",
    async () => {
      const evaluation = checksStage(await evaluateFixture("loops-forever"));
      for (const record of [evaluation.input.base, evaluation.input.aSwapped, evaluation.input.bSwapped]) {
        expect(record?.faults.map((f) => f.kind)).toEqual(["execution-timeout"]);
        expect(record?.elapsedMs).toBeGreaterThanOrEqual(SANDBOX_TIMEOUT_MS);
        expect(record?.elapsedMs).toBeLessThan(SANDBOX_TIMEOUT_MS + 3_000);
      }
      expect(evaluation.input.buttons).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});

interface ParseFailureCase {
  readonly name: string;
  readonly rule: string;
  readonly mentions: string;
}

const PARSE_FAILURES: readonly ParseFailureCase[] = [
  { name: "net-fetch", rule: "forbidden-global", mentions: "fetch is not allowed (network)" },
  { name: "net-global-this", rule: "forbidden-global", mentions: "globalThis is not allowed" },
  { name: "net-import", rule: "forbidden-syntax", mentions: "import() is not allowed" },
];

describe.concurrent("evaluateCreature: network routes the Parse_Check sees", () => {
  for (const c of PARSE_FAILURES) {
    it(`${c.name} is rejected before it runs (${c.rule})`, async () => {
      const evaluation = parseStage(await evaluateFixture(c.name));
      expect(evaluation.failure.kind).toBe("parse");
      expect(evaluation.failure.errorType).toBe("contract");
      expect(evaluation.failure.issues.map((issue) => issue.rule)).toEqual([c.rule]);
      expect(evaluation.failure.errorText).toContain(c.mentions);
      expect(evaluation.failure.errorText).toMatch(/^line \d+, column \d+: /);
    });
  }

  it(
    "net-import, run in the sandbox without the Parse_Check, still faults although it catches the rejection",
    async () => {
      const code = await fixture("net-import");
      const execution = await limiter.run(() => runExecution({ creatureCode: code, mode: "setup", samples: samples.first }));
      if (execution.status !== "ran") throw new Error(execution.message);
      expect(execution.record.view).toBeNull();
      expect(execution.record.faults).toEqual([
        {
          kind: "forbidden-api",
          message: 'ForbiddenApiError: import() ("https://esm.sh/upper-case@2.0.2") is not allowed (network); creatures use only alive.fetch and plain JavaScript',
          fn: null,
        },
      ]);
      const failure = checkNoFaults({ samples, base: execution.record, aSwapped: null, bSwapped: null, buttons: [] });
      expect(failure).toMatchObject({ check: { number: 5 }, errorType: "forbidden-api" });
    },
    TEST_TIMEOUT_MS,
  );
});

describe.concurrent("evaluateCreature: allowed but discouraged", () => {
  it(
    "random-in-view passes checks 1–5 because the seed is the same in every Execution, with a warning",
    async () => {
      const evaluation = checksStage(await evaluateFixture("random-in-view"));
      expect(evaluation.failure).toBeNull();
      expect(evaluation.passed).toBe(true);
      expect(evaluation.warnings.map((w) => w.rule)).toEqual(["clock-or-random"]);
      expect(evaluation.warnings[0]?.message).toContain("Math.random");
      // The jittered meter is identical in the base view and after "next": randomness did not move it.
      const meter = (view: unknown): unknown => (view as { kind: string }[]).find((block) => block.kind === "meter");
      expect(meter(evaluation.input.buttons[0]?.execution.view?.value)).toEqual(meter(evaluation.input.base.view?.value));
    },
    TEST_TIMEOUT_MS,
  );
});

describe("evaluateCreature: parse failures start no Execution", () => {
  it("returns at the parse stage for code that does not parse", async () => {
    const evaluation = parseStage(await evaluateCreature("const meta = {;", samples, { limiter }));
    expect(evaluation.failure.errorType).toBe("syntax");
    expect(evaluation.failure.errorText).toMatch(/^line 1, column \d+: /);
  });
});

describe("createLimiter", () => {
  it("never runs more tasks at once than its size, and runs them all", async () => {
    const small = createLimiter(2);
    let active = 0;
    let peak = 0;
    const done = await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        small.run(async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setTimeout(resolve, 5));
          active--;
          return i;
        }),
      ),
    );
    expect(done).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(peak).toBe(2);
  });

  it("frees the slot when a task rejects", async () => {
    const one = createLimiter(1);
    await expect(one.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(one.run(() => Promise.resolve("next"))).resolves.toBe("next");
  });

  it("refuses a size below 1", () => {
    expect(() => createLimiter(0)).toThrow(RangeError);
  });
});
