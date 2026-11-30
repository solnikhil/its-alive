// The Phase 2 gate's logic (tools/lib/gate.ts, task 23.2): reading the run
// screen, the resumable results file, the call budget and the report. The
// browser half (tools/lib/gate-driver.ts) runs in tests/e2e/run-screen.spec.ts;
// the command line's usage errors run here as a child process.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MAX_MODEL_CALLS_PER_RUN, QUOTA_LIMITS } from "@its-alive/shared";
import { createPairsFile, serializePairsFile, type Phase0Pair } from "../phase0/pairs.ts";
import {
  GATE_DAILY_CALL_BUDGET,
  GATE_RESULTS_FILE_FROM_ROOT,
  GateFileError,
  GateUsageError,
  MAX_RECORDED_ERROR_TEXT,
  emptyGateFile,
  formatReport,
  loadGatePairs,
  nextUtcMidnight,
  parseGateArgs,
  parseGateFile,
  pendingPairs,
  planNextRun,
  readObservation,
  recordRun,
  resumeGateFile,
  serialiseGateFile,
  summarise,
  type GateFile,
  type RawScreenState,
  type ScreenObservation,
} from "./gate.ts";

const PAIRS = createPairsFile(20261130, new Date("2026-11-30T10:00:00.000Z"));
const BASE = "https://its-alive.example.com";
const NOW = new Date("2026-12-02T09:00:00.000Z");

function pair(index: number): Phase0Pair {
  const found = PAIRS.pairs.find((candidate) => candidate.index === index);
  if (found === undefined) throw new Error(`no Pair ${String(index)}`);
  return found;
}

function raw(overrides: Partial<RawScreenState>): RawScreenState {
  return {
    status: "alive",
    stage: "",
    attempt: "0",
    frameMessage: null,
    errorType: null,
    check: null,
    errorText: null,
    repairs: [],
    publish: "published",
    publishText: "Published to the Gallery.",
    generateRequests: 1,
    timedOut: false,
    ...overrides,
  };
}

const ALIVE: ScreenObservation = { kind: "alive", attempt: 0, repairs: [], publish: "published", publishText: "Published to the Gallery.", generateRequests: 1 };

function buried(overrides: Partial<Extract<ScreenObservation, { kind: "buried" }>> = {}): ScreenObservation {
  return {
    kind: "buried",
    attempt: 2,
    stage: "check",
    check: 4,
    errorType: "check-failed",
    errorText: "pressing button 1 changed nothing",
    repairs: [
      { attempt: 1, kind: "check", check: 4 },
      { attempt: 2, kind: "check", check: 4 },
    ],
    publish: "published",
    publishText: "Published to the Graveyard.",
    generateRequests: 3,
    ...overrides,
  };
}

describe("readObservation", () => {
  it("reads an ALIVE Run with its repairs and publish", () => {
    const observation = readObservation(
      raw({
        attempt: "2",
        repairs: [
          { attempt: "1", kind: "format", check: "" },
          { attempt: "2", kind: "check", check: "3" },
        ],
        generateRequests: 3,
      }),
    );
    expect(observation).toEqual({
      kind: "alive",
      attempt: 2,
      repairs: [
        { attempt: 1, kind: "format", check: null },
        { attempt: 2, kind: "check", check: 3 },
      ],
      publish: "published",
      publishText: "Published to the Gallery.",
      generateRequests: 3,
    });
  });

  it("reads a Tombstone: Stage, check, error type and text", () => {
    const observation = readObservation(raw({ status: "buried", stage: "check", attempt: "0", errorType: "thrown", check: "5", errorText: "TypeError: x is undefined", publish: "refused", publishText: "409" }));
    expect(observation).toMatchObject({ kind: "buried", stage: "check", check: 5, errorType: "thrown", errorText: "TypeError: x is undefined", publish: "refused" });
  });

  it("reads a burial with no check and no publish (Stage fetch before any Run_Id)", () => {
    expect(readObservation(raw({ status: "buried", stage: "fetch", errorType: "fetch-failed", check: "", publish: null, publishText: null, generateRequests: 0 }))).toMatchObject({
      kind: "buried",
      check: null,
      publish: "none",
      generateRequests: 0,
    });
  });

  it("puts a frame that cannot run before anything else", () => {
    expect(readObservation(raw({ status: "active", frameMessage: "This creature can't wake up in this browser. (timeout: …)" }))).toMatchObject({ kind: "frame-unavailable" });
  });

  it("reports a Run the screen never finished, with where it was", () => {
    const observation = readObservation(raw({ status: "active", stage: "generate", attempt: "1", timedOut: true, publish: null }));
    expect(observation.kind).toBe("no-end");
    if (observation.kind === "no-end") expect(observation.detail).toContain('stage "generate"');
    expect(readObservation(raw({ status: "alive", timedOut: true, publish: "sending" })).kind).toBe("no-end");
  });

  it.each([
    [{ attempt: "3" }, /not 0, 1 or 2/],
    [{ status: "buried", stage: "lunch", errorType: "thrown" }, /burial Stage "lunch"/],
    [{ status: "buried", stage: "check", errorType: "sad" }, /error type "sad"/],
    [{ status: "buried", stage: "check", errorType: "thrown", check: "7" }, /not an ALIVE check number/],
    [{ status: "buried", stage: "check", errorType: "thrown", check: "04" }, /not an ALIVE check number/],
    [{ repairs: [{ attempt: "0", kind: "check", check: "1" }] }, /repair for Attempt 0/],
    [{ repairs: [{ attempt: "1", kind: "tune", check: "" }] }, /repair kind "tune"/],
    [{ repairs: [{ attempt: "1", kind: "check", check: "" }] }, /check repair without a check number/],
    [{ repairs: [{ attempt: "1", kind: "parse", check: "2" }] }, /parse repair with a check number/],
    [{ publish: "sending" }, /publish "sending"/],
  ] as [Partial<RawScreenState>, RegExp][])("refuses a screen this gate does not know: %j", (overrides, message) => {
    expect(() => readObservation(raw(overrides))).toThrow(message);
  });
});

describe("the call budget", () => {
  const withCalls = (calls: Record<string, number>): GateFile => ({ ...emptyGateFile(BASE, PAIRS), calls });

  it("plans within the tighter quota limit, a whole Run's worth at a time", () => {
    expect(GATE_DAILY_CALL_BUDGET).toBe(Math.min(QUOTA_LIMITS.visitor, QUOTA_LIMITS.global));
    expect(planNextRun(withCalls({}), NOW)).toEqual({ ok: true, usedToday: 0 });
    const last = GATE_DAILY_CALL_BUDGET - MAX_MODEL_CALLS_PER_RUN;
    expect(planNextRun(withCalls({ "2026-12-02": last }), NOW)).toEqual({ ok: true, usedToday: last });
    expect(planNextRun(withCalls({ "2026-12-02": last + 1 }), NOW)).toEqual({ ok: false, usedToday: last + 1, opensAt: new Date("2026-12-03T00:00:00.000Z") });
  });

  it("counts by UTC day, as the Quota_Guard does", () => {
    expect(planNextRun(withCalls({ "2026-12-01": GATE_DAILY_CALL_BUDGET }), NOW).ok).toBe(true);
    // 04:00 IST on 3 Dec is still 2 Dec in UTC.
    expect(planNextRun(withCalls({ "2026-12-02": GATE_DAILY_CALL_BUDGET }), new Date("2026-12-02T22:30:00.000Z")).ok).toBe(false);
    expect(nextUtcMidnight(new Date("2026-12-31T23:59:59.999Z"))).toEqual(new Date("2027-01-01T00:00:00.000Z"));
  });
});

describe("recordRun", () => {
  it("records an ALIVE Run and adds its calls to the ledger", () => {
    const { file, stop } = recordRun(emptyGateFile(BASE, PAIRS), pair(1), ALIVE, NOW);
    expect(stop).toBeNull();
    expect(file.calls).toEqual({ "2026-12-02": 1 });
    expect(file.results).toEqual([
      {
        index: 1,
        a: pair(1).a,
        b: pair(1).b,
        ranAt: NOW.toISOString(),
        outcome: "alive",
        attempt: 0,
        stage: null,
        check: null,
        errorType: null,
        errorText: null,
        repairs: [],
        publish: "published",
        publishText: "Published to the Gallery.",
        modelCalls: 1,
      },
    ]);
  });

  it("records a burial, cutting a long error text", () => {
    const long = "é".repeat(MAX_RECORDED_ERROR_TEXT + 10);
    const { file } = recordRun(emptyGateFile(BASE, PAIRS), pair(2), buried({ errorText: long }), NOW);
    expect(file.results[0]).toMatchObject({ outcome: "buried", stage: "check", check: 4, errorType: "check-failed", modelCalls: 3 });
    expect(file.results[0]?.errorText).toBe(`${"é".repeat(MAX_RECORDED_ERROR_TEXT)}…`);
  });

  it.each([
    ["out-of-quota", "quota"],
    ["provider-credit-limit", "cost-cap"],
  ] as const)("stops on %s without a result, but keeps the calls in the ledger", (errorType, reason) => {
    const { file, stop } = recordRun(emptyGateFile(BASE, PAIRS), pair(3), buried({ stage: "repair", check: null, errorType, generateRequests: 2 }), NOW);
    expect(stop?.reason).toBe(reason);
    expect(stop?.detail).toMatch(/^Pair 3: /);
    expect(file.results).toEqual([]);
    expect(file.calls).toEqual({ "2026-12-02": 2 });
  });

  it("stops when the frame cannot run or the Run never ended", () => {
    expect(recordRun(emptyGateFile(BASE, PAIRS), pair(1), { kind: "frame-unavailable", message: "no frame", repairs: [], generateRequests: 0 }, NOW).stop?.reason).toBe("frame-unavailable");
    const noEnd = recordRun(emptyGateFile(BASE, PAIRS), pair(1), { kind: "no-end", detail: "stuck", repairs: [], generateRequests: 1 }, NOW);
    expect(noEnd.stop).toEqual({ reason: "no-end", detail: "Pair 1: stuck" });
    expect(noEnd.file.results).toEqual([]);
  });
});

describe("the results file", () => {
  const done = recordRun(recordRun(emptyGateFile(BASE, PAIRS), pair(1), ALIVE, NOW).file, pair(2), buried(), NOW).file;

  it("round-trips through its text", () => {
    expect(parseGateFile(serialiseGateFile(done), "results.json", PAIRS)).toEqual(done);
    expect(serialiseGateFile(done).endsWith("}\n")).toBe(true);
  });

  it("refuses results of another Pair draw, a changed Pair, a mismatched repair list or another version", () => {
    const text = serialiseGateFile(done);
    const other = createPairsFile(7, new Date("2026-11-30T10:00:00.000Z"));
    expect(() => parseGateFile(text, "r.json", other)).toThrow(/another Pair draw/);
    const edit = (change: (value: Record<string, unknown>) => void): string => {
      const value = JSON.parse(text) as Record<string, unknown>;
      change(value);
      return JSON.stringify(value);
    };
    const firstResult = (value: Record<string, unknown>): Record<string, unknown> => (value.results as Record<string, unknown>[])[0] ?? {};
    expect(() =>
      parseGateFile(
        edit((value) => {
          firstResult(value).a = "nasa-apod-not-a-pair";
        }),
        "r.json",
        PAIRS,
      ),
    ).toThrow(GateFileError);
    expect(() =>
      parseGateFile(
        edit((value) => {
          firstResult(value).attempt = 1;
        }),
        "r.json",
        PAIRS,
      ),
    ).toThrow(/one per repair Attempt/);
    expect(() =>
      parseGateFile(
        edit((value) => {
          const second = (value.results as Record<string, unknown>[])[1] ?? {};
          second.repairs = [
            { attempt: 1, kind: "check", check: null },
            { attempt: 2, kind: "check", check: 4 },
          ];
        }),
        "r.json",
        PAIRS,
      ),
    ).toThrow(/repairs is not valid/);
    expect(() =>
      parseGateFile(
        edit((value) => {
          value.version = 2;
        }),
        "r.json",
        PAIRS,
      ),
    ).toThrow(/version 2/);
    expect(() =>
      parseGateFile(
        edit((value) => {
          value.results = [firstResult(value), firstResult(value)];
        }),
        "r.json",
        PAIRS,
      ),
    ).toThrow(/two results/);
    expect(() => parseGateFile("{", "r.json", PAIRS)).toThrow(/not JSON/);
  });

  it("resumes the same deployment's results, restarts on request keeping the ledger, and refuses another deployment", () => {
    expect(resumeGateFile(null, BASE, PAIRS, false)).toEqual(emptyGateFile(BASE, PAIRS));
    expect(resumeGateFile(done, BASE, PAIRS, false)).toBe(done);
    expect(resumeGateFile(done, BASE, PAIRS, true)).toEqual({ ...emptyGateFile(BASE, PAIRS), calls: done.calls });
    expect(() => resumeGateFile(done, "https://other.example.com", PAIRS, false)).toThrow(GateUsageError);
  });

  it("lists the Pairs with no result, in draw order", () => {
    expect(pendingPairs(done, PAIRS).map((candidate) => candidate.index)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe("the report", () => {
  it("counts ALIVE by Attempt, burials by Stage, repairs by kind and every failed check", () => {
    let file = emptyGateFile(BASE, PAIRS);
    file = recordRun(file, pair(1), ALIVE, NOW).file;
    file = recordRun(file, pair(2), { ...ALIVE, attempt: 1, repairs: [{ attempt: 1, kind: "check", check: 3 }], generateRequests: 2 }, NOW).file;
    file = recordRun(file, pair(3), buried(), NOW).file;
    file = recordRun(file, pair(4), buried({ attempt: 1, stage: "generate", check: null, errorType: "provider-error", repairs: [{ attempt: 1, kind: "parse", check: null }], generateRequests: 2 }), NOW).file;
    const summary = summarise(file, PAIRS);
    expect(summary).toMatchObject({
      total: 10,
      done: 4,
      alive: 2,
      buried: 2,
      aliveOnAttempt: [1, 1, 0],
      repairs: 4,
      repairsByKind: { format: 0, parse: 1, check: 3 },
      failedChecks: { 3: 1, 4: 3 },
      burialsByStage: { check: 1, generate: 1 },
      modelCalls: 8,
    });
    const report = formatReport(file, PAIRS, { reason: "budget", detail: "the quota opens again at 2026-12-03T00:00:00.000Z" });
    expect(report[0]).toBe(`gate: ${BASE}, Pairs drawn with seed 20261130`);
    expect(report[1]).toMatch(/^ 1\. .+ × .+: ALIVE on attempt 1; no repairs; publish published/);
    expect(report[3]).toContain('BURIED at check, check 4 "button does something" (check-failed) on attempt 3; repairs: 1 check check 4');
    expect(report[5]).toMatch(/: not run yet$/);
    expect(report).toContain("ALIVE: 2 of 4 run (10 Pairs); on attempt 1: 1, 2: 1, 3: 0");
    expect(report).toContain('failed checks: 3 "both inputs matter": 1, 4 "button does something": 3');
    expect(report).toContain("stopped (budget): the quota opens again at 2026-12-03T00:00:00.000Z");
    expect(report.at(-1)).toBe("pending: 5, 6, 7, 8, 9, 10; run the same command again to continue");
  });

  it("hands the decision to the user once every Pair has a result", () => {
    let file = emptyGateFile(BASE, PAIRS);
    for (const candidate of PAIRS.pairs) file = recordRun(file, candidate, ALIVE, NOW).file;
    expect(formatReport(file, PAIRS, null).at(-1)).toBe("all Pairs have a result; the user decides whether the gate passes");
  });
});

describe("parseGateArgs and loadGatePairs", () => {
  it("reads the base URL and the options", () => {
    expect(parseGateArgs([BASE])).toEqual({ baseUrl: BASE, out: GATE_RESULTS_FILE_FROM_ROOT, pairs: "docs/phase0/pairs.json", restart: false });
    expect(parseGateArgs(["--restart", BASE, "--out", "/tmp/g.json", "--pairs", "p.json"])).toEqual({ baseUrl: BASE, out: "/tmp/g.json", pairs: "p.json", restart: true });
  });

  it.each([[[]], [["--out"]], [[BASE, "--out", "--restart"]], [[BASE, "--headless"]], [[BASE, BASE]]])("refuses %j", (argv) => {
    expect(() => parseGateArgs(argv)).toThrow(GateUsageError);
  });

  it("says where the Pairs come from when the file is missing, and refuses a broken one", () => {
    expect(() => loadGatePairs(null, "docs/phase0/pairs.json")).toThrow(/npm run phase0/);
    expect(() => loadGatePairs("{}", "p.json")).toThrow(GateUsageError);
    expect(loadGatePairs(serializePairsFile(PAIRS), "p.json")).toEqual(PAIRS);
  });
});

describe("the command line (tools/gate/run-pairs.ts)", () => {
  const script = join(import.meta.dirname, "../gate/run-pairs.ts");
  const dir = mkdtempSync(join(tmpdir(), "gate-cli-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const run = (...argv: string[]) => spawnSync(process.execPath, [script, ...argv], { encoding: "utf8", timeout: 60_000 });

  it("exits 2 with the usage on bad arguments, before any browser starts", () => {
    const result = run();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage: npm run gate -- <base URL>");
    expect(run("not a url").status).toBe(2);
  });

  it("exits 2 when the Pairs file is missing or the results file belongs to another deployment", () => {
    const missing = run(BASE, "--pairs", join(dir, "absent.json"));
    expect(missing.status).toBe(2);
    expect(missing.stderr).toMatch(/does not exist/);
    const pairsPath = join(dir, "pairs.json");
    const outPath = join(dir, "results.json");
    writeFileSync(pairsPath, serializePairsFile(PAIRS));
    writeFileSync(outPath, serialiseGateFile(emptyGateFile("https://other.example.com", PAIRS)));
    const other = run(BASE, "--pairs", pairsPath, "--out", outPath);
    expect(other.status).toBe(2);
    expect(other.stderr).toMatch(/--restart/);
  });
});
