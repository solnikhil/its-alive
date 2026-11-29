// Per-model Phase 0 reports (task 6.8): `docs/phase0/report-<model>.md` for
// people and `docs/phase0/results-<model>.json` for task 7, which builds the
// cross-model `docs/phase0/report.md` from the JSON files.
//
// Measures, per model (build-plan.md "Phase 0 model gate"):
// - ALIVE count out of the Pairs drawn, and first-attempt ALIVE count;
// - failed checks and repairs used, per Pair;
// - median time to first token: over calls that streamed at least one
//   token, counting reasoning tokens (the moment the model started work);
// - median and total generation time: over every call made, from the
//   request to the end of the stream;
// - output tokens, as OpenRouter reported them (completion tokens, which
//   include reasoning tokens), with the number of calls that reported none;
// - cost: what the ledger charged, i.e. OpenRouter's reported cost, or the
//   worst case for a call that reported none (stated separately).
//
// Neither file holds key material or provider headers: records carry only
// OpenRouter's cleaned failure category and message (openrouter-errors.ts).

import type { ModelPrice } from "./cost.ts";
import { formatUsd } from "./cost.ts";
import type { AttemptRecord, ModelResult, PairResult, RunStop } from "./runner.ts";

export const RESULTS_FILE_VERSION = 1;
export const PHASE0_DIR_FROM_ROOT = "docs/phase0";

/** A file-name-safe form of a model id: "/" becomes "__", anything else unsafe becomes "-". */
export function modelSlug(model: string): string {
  return model.replace(/\//g, "__").replace(/[^A-Za-z0-9._-]/g, "-");
}

export function reportFileName(model: string): string {
  return `report-${modelSlug(model)}.md`;
}

export function resultsFileName(model: string): string {
  return `results-${modelSlug(model)}.json`;
}

export interface ModelSummary {
  readonly pairs: number;
  readonly alive: number;
  readonly firstAttemptAlive: number;
  readonly buried: number;
  readonly hostErrors: number;
  readonly stopped: number;
  readonly notRun: number;
  /** True when every Pair ran to ALIVE or burial: no stop, no host error. */
  readonly complete: boolean;
  readonly calls: number;
  readonly repairsUsed: number;
  readonly medianFirstTokenMs: number | null;
  readonly medianGenerationMs: number | null;
  readonly totalGenerationMs: number;
  readonly outputTokens: number;
  /** Calls for which OpenRouter reported no completion token count. */
  readonly callsWithoutTokenCount: number;
  readonly chargedUsd: number;
  readonly reportedUsd: number;
  /** Calls for which OpenRouter reported no cost; each was charged at its worst case. */
  readonly callsWithoutReportedCost: number;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] ?? Number.NaN;
  return sorted.length % 2 === 1 ? upper : ((sorted[mid - 1] ?? Number.NaN) + upper) / 2;
}

export function summarize(result: ModelResult): ModelSummary {
  const attempts = result.pairs.flatMap((pair) => pair.attempts);
  const count = (outcome: PairResult["outcome"]): number => result.pairs.filter((pair) => pair.outcome === outcome).length;
  const numbers = (pick: (a: AttemptRecord) => number | null): number[] => attempts.map(pick).filter((v): v is number => v !== null);
  return {
    pairs: result.pairs.length,
    alive: count("alive"),
    firstAttemptAlive: result.pairs.filter((pair) => pair.aliveAttempt === 0).length,
    buried: count("buried"),
    hostErrors: count("host-error"),
    stopped: count("stopped"),
    notRun: count("not-run"),
    complete: result.pairs.every((pair) => pair.outcome === "alive" || pair.outcome === "buried"),
    calls: attempts.length,
    repairsUsed: attempts.filter((a) => a.attempt > 0).length,
    medianFirstTokenMs: median(numbers((a) => a.firstTokenMs)),
    medianGenerationMs: median(numbers((a) => a.generationMs)),
    totalGenerationMs: numbers((a) => a.generationMs).reduce((sum, v) => sum + v, 0),
    outputTokens: numbers((a) => a.outputTokens).reduce((sum, v) => sum + v, 0),
    callsWithoutTokenCount: attempts.filter((a) => a.outputTokens === null).length,
    chargedUsd: attempts.reduce((sum, a) => sum + a.chargedUsd, 0),
    reportedUsd: numbers((a) => a.reportedCostUsd).reduce((sum, v) => sum + v, 0),
    callsWithoutReportedCost: attempts.filter((a) => a.reportedCostUsd === null).length,
  };
}

export interface RunFacts {
  readonly pairsSeed: number;
  readonly pairsFile: string;
  readonly promptFile: string;
  readonly promptSha256: string;
  readonly capUsd: number;
  readonly concurrency: number;
  readonly nodeVersion: string;
}

export interface ResultsFile {
  readonly version: typeof RESULTS_FILE_VERSION;
  readonly model: string;
  readonly price: ModelPrice;
  /** Phase 0 applies ALIVE checks 1–5; check 6 (replay) needs the Bundle code (task 22). */
  readonly checks: "1-5";
  readonly samples: "fossil+second";
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly run: RunFacts;
  readonly summary: ModelSummary;
  readonly stop: RunStop | null;
  readonly pairs: readonly PairResult[];
}

export function buildResultsFile(result: ModelResult, facts: RunFacts): ResultsFile {
  return {
    version: RESULTS_FILE_VERSION,
    model: result.model,
    price: result.price,
    checks: "1-5",
    samples: "fossil+second",
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    run: facts,
    summary: summarize(result),
    stop: result.stop,
    pairs: result.pairs,
  };
}

export function serializeResultsFile(file: ResultsFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Markdown

function seconds(ms: number | null): string {
  return ms === null ? "–" : `${(ms / 1000).toFixed(2)} s`;
}

/** Table cell text: one line, pipes escaped, cut to `max` characters. */
function cell(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const cut = flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  return cut.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

/** A fence longer than any backtick run inside `text`. */
function fenced(text: string, lang: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${text.replace(/\n$/, "")}\n${fence}`;
}

function pairLabel(pair: PairResult["pair"]): string {
  return `${pair.a} + ${pair.b}`;
}

function outcomeLabel(pair: PairResult): string {
  switch (pair.outcome) {
    case "alive":
      return `ALIVE (attempt ${String(pair.aliveAttempt)})`;
    case "buried":
      return "buried";
    case "host-error":
      return "HOST ERROR";
    case "stopped":
      return "stopped";
    case "not-run":
      return "not run";
  }
}

export function renderReport(file: ResultsFile): string {
  const s = file.summary;
  const lines: string[] = [];
  const push = (...more: string[]): void => {
    lines.push(...more);
  };

  push(`# Phase 0 report: \`${file.model}\``, "");
  push(
    s.complete
      ? `Complete: all ${String(s.pairs)} Pairs ran to ALIVE or burial.`
      : `**Incomplete.** ${String(s.stopped)} Pair(s) stopped, ${String(s.notRun)} not run, ${String(s.hostErrors)} host error(s). The ALIVE count below is not a gate result until every Pair has run.`,
    "",
  );
  if (file.stop !== null) {
    const where = file.stop.pair === null ? "" : ` at Pair ${String(file.stop.pair.index)} (${pairLabel(file.stop.pair)}), attempt ${String(file.stop.attempt)}`;
    push(`Run stopped (${file.stop.kind})${where}: ${file.stop.message}.`, "");
  }
  push(
    "ALIVE here means ALIVE checks 1–5 passed. Check 6 (replay) needs the Bundle code from task 22 and is not part of Phase 0. " +
      "Every Pair ran on its saved Fossils and Second_Samples, not live fetches.",
    "",
  );

  push("## Run", "");
  push(
    `- Started ${file.startedAt}, finished ${file.finishedAt}`,
    `- Pairs: seed ${String(file.run.pairsSeed)} from \`${file.run.pairsFile}\``,
    `- Prompt: \`${file.run.promptFile}\`, SHA-256 \`${file.run.promptSha256}\``,
    `- Price used for the cost guard: $${String(file.price.inputPerMillion)} in / $${String(file.price.outputPerMillion)} out per million tokens`,
    `- Cost cap for the whole run: ${formatUsd(file.run.capUsd)}; generations in flight: up to ${String(file.run.concurrency)}; Node ${file.run.nodeVersion}`,
    "",
  );

  push("## Summary", "", "| Measure | Value |", "| --- | --- |");
  push(
    `| ALIVE | ${String(s.alive)} of ${String(s.pairs)} |`,
    `| First-attempt ALIVE (no repair) | ${String(s.firstAttemptAlive)} of ${String(s.pairs)} |`,
    `| Buried / host errors / stopped / not run | ${String(s.buried)} / ${String(s.hostErrors)} / ${String(s.stopped)} / ${String(s.notRun)} |`,
    `| Model calls (repairs) | ${String(s.calls)} (${String(s.repairsUsed)}) |`,
    `| Median time to first token | ${seconds(s.medianFirstTokenMs)} |`,
    `| Median generation time | ${seconds(s.medianGenerationMs)} |`,
    `| Total generation time | ${seconds(s.totalGenerationMs)} |`,
    `| Output tokens | ${String(s.outputTokens)}${s.callsWithoutTokenCount > 0 ? ` (${String(s.callsWithoutTokenCount)} call(s) reported no count)` : ""} |`,
    `| Cost | ${formatUsd(s.chargedUsd)}${s.callsWithoutReportedCost > 0 ? ` (reported ${formatUsd(s.reportedUsd)}; ${String(s.callsWithoutReportedCost)} call(s) reported no cost and are counted at their worst case)` : ""} |`,
    "",
  );
  push(
    "Time to first token counts the first content or reasoning token. Generation time runs from the request to the end of the stream. " +
      "Output tokens are OpenRouter's completion tokens, which include reasoning tokens.",
    "",
  );

  push("## Pairs", "", "| # | A + B | Outcome | Repairs used | Failed checks, in order | Creature |", "| --- | --- | --- | --- | --- | --- |");
  for (const pair of file.pairs) {
    const failed = pair.attempts.filter((a) => a.failedCheck !== null).map((a) => `${String(a.attempt)}: ${a.failedCheck ?? ""}`);
    const repairs = pair.attempts.filter((a) => a.attempt > 0).length;
    const alive = pair.attempts.find((a) => a.stage === "alive");
    const creature = alive?.meta === null || alive?.meta === undefined ? "–" : `${alive.meta.name} (${alive.meta.mood})`;
    push(`| ${String(pair.pair.index)} | ${pairLabel(pair.pair)} | ${outcomeLabel(pair)} | ${String(repairs)} | ${cell(failed.join("; ") || "–")} | ${cell(creature)} |`);
  }
  push("");

  push(
    "## Attempts",
    "",
    "| Pair | Attempt | First token | Generation | Checks run | Output tokens | Cost | Stage | Failed check | Error |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const a of file.pairs.flatMap((pair) => pair.attempts)) {
    const cost = a.reportedCostUsd === null ? `${formatUsd(a.chargedUsd)} (worst case)` : formatUsd(a.reportedCostUsd);
    push(
      `| ${String(a.pair.index)} | ${String(a.attempt)} | ${seconds(a.firstTokenMs)} | ${seconds(a.generationMs)} | ${seconds(a.evaluationMs)} | ` +
        `${a.outputTokens === null ? "–" : String(a.outputTokens)} | ${cost} | ${a.stage} | ${cell(a.failedCheck ?? "–")} | ${cell(a.errorText ?? "–")} |`,
    );
  }
  push("");

  const warned = file.pairs.flatMap((pair) => pair.attempts).filter((a) => a.warnings.length > 0);
  if (warned.length > 0) {
    push("## Parse_Check warnings", "");
    for (const a of warned) {
      for (const w of a.warnings) push(`- Pair ${String(a.pair.index)}, attempt ${String(a.attempt)}: ${w.rule} at line ${String(w.line)}: ${w.message}`);
    }
    push("");
  }

  const failures = file.pairs.flatMap((pair) => pair.attempts).filter((a) => a.errorText !== null);
  if (failures.length > 0) {
    push("## Failure details", "");
    for (const a of failures) {
      push(`### Pair ${String(a.pair.index)} (${pairLabel(a.pair)}), attempt ${String(a.attempt)}: ${a.failedCheck ?? a.stage}`, "", fenced(a.errorText ?? "", "text"), "");
    }
  }

  push("## ALIVE creatures", "");
  const aliveAttempts = file.pairs.flatMap((pair) => pair.attempts).filter((a) => a.stage === "alive");
  if (aliveAttempts.length === 0) push("None.", "");
  for (const a of aliveAttempts) {
    const meta = a.meta === null ? "" : `: ${a.meta.name} (${a.meta.mood})`;
    push(`### Pair ${String(a.pair.index)}, ${pairLabel(a.pair)}${meta}, attempt ${String(a.attempt)}`, "");
    if (a.sections !== null) {
      push("Requirements:", "", fenced(a.sections.requirements.trim(), "text"), "", "Design:", "", fenced(a.sections.design.trim(), "text"), "", "Code:", "", fenced(a.sections.code.trim(), "js"), "");
    }
  }
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}
