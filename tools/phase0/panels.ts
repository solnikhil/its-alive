// Terminal output for the Phase 0 CLI: the three panels (REQUIREMENTS,
// DESIGN, CODE) of every Attempt, its verdict and the run's cost so far.
//
// With one generation in flight (`--concurrency 1`) the panels stream token
// by token, as the lab's Panels do. With more in flight, streamed text from
// different Pairs would interleave into nonsense, so each Attempt's panels
// are printed whole when it ends. The text is the Stream_Splitter's, so
// markers never show and a format failure shows what each panel had
// received.

import type { Section, SplitEvent } from "@its-alive/shared";

import { formatUsd } from "./cost.ts";
import type { AttemptContext, AttemptRecord, PairResult, RunObserver, RunStop } from "./runner.ts";

export interface TextSink {
  write(text: string): void;
}

const TITLES: Readonly<Record<Section, string>> = { requirements: "REQUIREMENTS", design: "DESIGN", code: "CODE" };

function header(context: AttemptContext): string {
  const kind = context.attempt === 0 ? "first generation" : `repair ${String(context.attempt)}`;
  return `\n━━ ${context.model} · Pair ${String(context.pair.index)}/${String(context.pairCount)} · ${context.pair.a} + ${context.pair.b} · attempt ${String(context.attempt)} (${kind}) ━━\n`;
}

function panelTitle(section: Section): string {
  return `\n── ${TITLES[section]} ──\n`;
}

function seconds(ms: number | null): string {
  return ms === null ? "–" : `${(ms / 1000).toFixed(1)} s`;
}

/** One line saying how the Attempt ended. */
export function verdictLine(record: AttemptRecord): string {
  const facts =
    `[first token ${seconds(record.firstTokenMs)}, generation ${seconds(record.generationMs)}, ` +
    `${record.outputTokens === null ? "? tokens" : `${String(record.outputTokens)} tokens`}, ` +
    `${record.reportedCostUsd === null ? `${formatUsd(record.chargedUsd)} worst case (no cost reported)` : formatUsd(record.reportedCostUsd)}]`;
  const error = (record.errorText ?? "").split("\n")[0] ?? "";
  switch (record.stage) {
    case "alive":
      return `→ ALIVE (checks 1–5): ${record.meta?.name ?? "?"} (${record.meta?.mood ?? "?"}) ${facts}`;
    case "generate":
      return `→ generation failed (${record.failedCheck ?? "?"}): ${error} ${facts}`;
    case "format":
      return `→ format failure: ${error} ${facts}`;
    case "parse":
      return `→ parse failure: ${error} ${facts}`;
    case "checks":
      return `→ ${record.failedCheck ?? "a check"} failed: ${error} ${facts}`;
    case "host-error":
      return `→ HOST ERROR (the sandbox failed, not the creature): ${error} ${facts}`;
  }
}

export interface TerminalObserverOptions {
  readonly out: TextSink;
  /** Stream panels as tokens arrive (only with one generation in flight). */
  readonly live: boolean;
  /** The run's charged total and cap, printed after each Attempt. */
  readonly costSoFar: () => { readonly spentUsd: number; readonly capUsd: number };
}

/** Prints panels, verdicts and the running cost total. */
export function terminalObserver(options: TerminalObserverOptions): RunObserver {
  const { out, live } = options;
  const total = (): string => {
    const { spentUsd, capUsd } = options.costSoFar();
    return `   run total ${formatUsd(spentUsd)} of the ${formatUsd(capUsd)} cap\n`;
  };
  return {
    attemptStarted(context) {
      if (live) out.write(header(context));
    },
    streamEvents(_context, events: readonly SplitEvent[]) {
      for (const event of events) {
        if (event.type === "section") out.write(panelTitle(event.section));
        else if (event.type === "append") out.write(event.text);
      }
    },
    attemptFinished(context, record) {
      if (!live) {
        out.write(header(context));
        if (record.sections !== null) {
          for (const section of ["requirements", "design", "code"] as const) {
            out.write(panelTitle(section));
            out.write(record.sections[section].replace(/\n?$/, "\n"));
          }
        }
      }
      out.write(`\n${verdictLine(record)}\n`);
      out.write(total());
    },
    pairFinished(model, result: PairResult, pairCount) {
      out.write(`== ${model} · Pair ${String(result.pair.index)}/${String(pairCount)}: ${result.outcome.toUpperCase()}\n`);
    },
    runStopped(stop: RunStop) {
      out.write(`\n!! Run stopped (${stop.kind}): ${stop.message}\n`);
    },
  };
}

/** `--seed-pairs` output: nothing while running; the survivors at the end. */
export function survivorsText(model: string, pairs: readonly PairResult[]): string {
  const alive = pairs.filter((pair) => pair.outcome === "alive");
  const lines = alive.map((pair) => {
    const record = pair.attempts.find((a) => a.stage === "alive");
    const meta = record?.meta;
    return `ALIVE ${String(pair.pair.index)} ${pair.pair.a} + ${pair.pair.b}: ${meta?.name ?? "?"} (${meta?.mood ?? "?"}), attempt ${String(pair.aliveAttempt)}`;
  });
  lines.push(`${String(alive.length)} of ${String(pairs.length)} Pairs ALIVE (checks 1–5) for ${model}`);
  return `${lines.join("\n")}\n`;
}
