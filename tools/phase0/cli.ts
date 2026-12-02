// The Phase 0 CLI (task 6.8): argument handling and the whole run, with every
// outside dependency (the key, fetch, the clock, the seed source, output)
// injected so tests drive it with a fake OpenRouter. `run.ts` is the entry
// point `npm run phase0` starts.
//
// Usage:
//   npm run phase0 -- <model-id>... [--model <id>]... [--seed <n> | --redraw-pairs]
//                     [--cap <usd>] [--concurrency <1-3>] [--out-dir <dir>]
//   npm run phase0 -- --seed-pairs --model <id> [--cap <usd>]
//
// Gate mode (the default) runs each model, in the order given, over the
// recorded Pairs. Pairs come from `docs/phase0/pairs.json`; when the file
// does not exist they are drawn from `--seed` or a fresh seed and saved
// first. `--seed` with an existing file must name its seed; `--redraw-pairs`
// replaces the file with a new draw (from `--seed` when given). It prints
// the three panels of every Attempt and its verdict with the running cost,
// and writes `report-<model>.md` and `results-<model>.json` per model.
//
// `--seed-pairs` mode is for the File Save hook on `creature-codegen.md`
// (task 6.9): exactly one model, the recorded Pairs (it never draws), no
// panels and no files written; it prints only the survivors (the Pairs that
// reached ALIVE) and the cost.
//
// Cost: every call is guarded by the ledger in cost.ts against `--cap`
// (default and maximum $1; a higher cap needs `--allow-over-cap`). Only
// models with a known price can be named, plus OpenRouter's `:free` ids,
// which are priced at $0 (cost.ts); any other id is refused before anything
// runs.
//
// Exit status: 0 when every Pair of every model ran to ALIVE or burial;
// 1 when the run was stopped (cost cap, credit limit, auth) or a sandbox
// host error left a Pair unjudged; 2 for a usage error, an unreadable prompt
// or pairs file, a Node too old for the sandbox (checked before any call), or
// a missing key.

import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { CatalogEntryId, OpenRouterKey, WebFetch } from "@its-alive/shared";
import { CREATURE_CODEGEN_PROMPT_PATH, PromptImportError } from "../../packages/worker/src/prompt-import.ts";
import { readCreatureCodegenPrompt } from "../../scripts/lib/creature-prompt.ts";
import { writeFileAtomically, writeFilesAtomically } from "../lib/atomic-write.ts";

import { PHASE0_COST_CAP_USD, PHASE0_MODEL_IDS, formatUsd, priceFor } from "./cost.ts";
import type { Limiter, PairSamples } from "./evaluate.ts";
import { loadPairSamples } from "./pair-samples.ts";
import { PairsFileError, createPairsFile, freshPairSeed, isPairSeed, parsePairsFile, serializePairsFile, type PairsFile } from "./pairs.ts";
import { survivorsText, terminalObserver, type TextSink } from "./panels.ts";
import { PHASE0_DIR_FROM_ROOT, buildResultsFile, renderReport, reportFileName, resultsFileName, serializeResultsFile, summarize, type RunFacts } from "./report.ts";
import { MAX_GENERATION_CONCURRENCY, createRunSession, promptSha256, runModel, type ModelResult, type RunSession } from "./runner.ts";
import { sandboxRuntimeProblem } from "./sandbox-runner.ts";

export const USAGE = [
  "Usage: npm run phase0 -- <model-id>... [--model <id>]... [--seed <n> | --redraw-pairs]",
  "                         [--cap <usd>] [--allow-over-cap] [--concurrency <1-3>] [--out-dir <dir>]",
  "       npm run phase0 -- --seed-pairs --model <id> [--cap <usd>]",
  `Models with a known price: ${PHASE0_MODEL_IDS.join(", ")}, or any <vendor>/<model>:free id ($0, rate-limited)`,
].join("\n");

export class UsageError extends Error {
  override readonly name = "UsageError";
}

export interface Phase0Command {
  readonly mode: "gate" | "seed-pairs";
  readonly models: readonly string[];
  readonly seed: number | null;
  readonly redrawPairs: boolean;
  readonly capUsd: number;
  readonly concurrency: number;
  /** Absolute directory for pairs.json and the reports. */
  readonly outDir: string;
}

function parseNumber(flag: string, text: string): number {
  if (!/^\s*[0-9]+(\.[0-9]+)?\s*$/.test(text)) throw new UsageError(`${flag} needs a number, not "${text}".\n${USAGE}`);
  return Number(text);
}

/** Parses the command line. Throws UsageError for anything invalid, before any file is read or call made. */
export function parsePhase0Args(argv: readonly string[], repoRoot: string, cwd: string): Phase0Command {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        model: { type: "string", multiple: true },
        seed: { type: "string" },
        "redraw-pairs": { type: "boolean", default: false },
        cap: { type: "string" },
        "allow-over-cap": { type: "boolean", default: false },
        concurrency: { type: "string" },
        "out-dir": { type: "string" },
        "seed-pairs": { type: "boolean", default: false },
        help: { type: "boolean", default: false },
      },
    });
  } catch (error: unknown) {
    throw new UsageError(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
  }
  const { values, positionals } = parsed;
  if (values.help) throw new UsageError(USAGE);

  const models = [...positionals, ...(values.model ?? [])];
  if (models.length === 0) throw new UsageError(`Name at least one model.\n${USAGE}`);
  for (const model of models) {
    if (model.trim() === "") throw new UsageError(`A model id is empty (is MODEL_ID set?).\n${USAGE}`);
    if (priceFor(model) === undefined) {
      throw new UsageError(`No price is known for "${model}", so the cost cap cannot guard its calls; it is refused.\n${USAGE}`);
    }
  }
  if (new Set(models).size !== models.length) throw new UsageError(`A model is named twice.\n${USAGE}`);

  const capUsd = values.cap === undefined ? PHASE0_COST_CAP_USD : parseNumber("--cap", values.cap);
  if (capUsd <= 0) throw new UsageError(`--cap must be above $0.\n${USAGE}`);
  if (capUsd > PHASE0_COST_CAP_USD && !values["allow-over-cap"]) {
    throw new UsageError(`--cap ${formatUsd(capUsd)} is above the ${formatUsd(PHASE0_COST_CAP_USD)} Phase 0 cap; that needs the user's approval and --allow-over-cap.`);
  }

  const concurrency = values.concurrency === undefined ? MAX_GENERATION_CONCURRENCY : parseNumber("--concurrency", values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_GENERATION_CONCURRENCY) {
    throw new UsageError(`--concurrency must be a whole number from 1 to ${String(MAX_GENERATION_CONCURRENCY)}.\n${USAGE}`);
  }

  let seed: number | null = null;
  if (values.seed !== undefined) {
    seed = parseNumber("--seed", values.seed);
    if (!isPairSeed(seed)) throw new UsageError(`--seed must be a whole number from 1 to 4294967295.\n${USAGE}`);
  }

  const mode = values["seed-pairs"] ? "seed-pairs" : "gate";
  if (mode === "seed-pairs") {
    if (models.length !== 1) throw new UsageError(`--seed-pairs runs exactly one model.\n${USAGE}`);
    if (seed !== null || values["redraw-pairs"]) throw new UsageError(`--seed-pairs uses the recorded Pairs; it takes no --seed or --redraw-pairs.\n${USAGE}`);
  }

  return {
    mode,
    models,
    seed,
    redrawPairs: values["redraw-pairs"],
    capUsd,
    concurrency,
    outDir: values["out-dir"] === undefined ? join(repoRoot, PHASE0_DIR_FROM_ROOT) : resolve(cwd, values["out-dir"]),
  };
}

// ---------------------------------------------------------------------------
// The run

export interface Phase0Deps {
  readonly repoRoot: string;
  readonly out: TextSink;
  readonly err: TextSink;
  /** Called once, after every check that needs no key has passed. */
  readonly key: () => OpenRouterKey;
  readonly fetch?: WebFetch;
  readonly now?: () => Date;
  readonly freshSeed?: () => number;
  readonly sandboxLimiter?: Limiter;
  readonly loadSamples?: (a: CatalogEntryId, b: CatalogEntryId) => Promise<PairSamples>;
  readonly nodeVersion?: string;
  /**
   * Why the sandbox cannot run on this host, or undefined when it can;
   * defaults to `sandboxRuntimeProblem` for the running Node. Checked before
   * the key is read, so an old Node costs no model call.
   */
  readonly sandboxRuntime?: () => string | undefined;
}

export interface Phase0Outcome {
  readonly exitCode: 0 | 1 | 2;
  readonly pairs: PairsFile | null;
  readonly results: readonly ModelResult[];
  readonly spentUsd: number;
}

/** A repo-relative path for messages and reports, or the absolute path when it is outside the repository. */
function shownPath(repoRoot: string, path: string): string {
  const rel = relative(repoRoot, path);
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? path : rel;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Loads the recorded Pairs or draws and saves new ones, as the command asks. */
async function obtainPairs(command: Phase0Command, deps: Phase0Deps, path: string): Promise<PairsFile> {
  const shown = shownPath(deps.repoRoot, path);
  const text = command.redrawPairs ? null : await readText(path);
  if (text !== null) {
    const file = parsePairsFile(text, shown);
    if (command.seed !== null && command.seed !== file.seed) {
      throw new UsageError(`${shown} records seed ${String(file.seed)}, not ${String(command.seed)}. Pass --redraw-pairs to replace it.`);
    }
    return file;
  }
  if (command.mode === "seed-pairs") {
    throw new UsageError(`--seed-pairs needs the recorded Pairs in ${shown}; run the gate once first (npm run phase0 -- <model-id>).`);
  }
  const file = createPairsFile(command.seed ?? (deps.freshSeed ?? freshPairSeed)(), (deps.now ?? (() => new Date()))());
  await writeFileAtomically(path, serializePairsFile(file));
  deps.out.write(`Drew ${String(file.pairs.length)} Pairs from seed ${String(file.seed)} and saved them to ${shown}.\n`);
  return file;
}

export async function runPhase0(command: Phase0Command, deps: Phase0Deps): Promise<Phase0Outcome> {
  const fail = (message: string): Phase0Outcome => {
    deps.err.write(`${message}\n`);
    return { exitCode: 2, pairs: null, results: [], spentUsd: 0 };
  };

  // Every Execution would be a host error on a Node whose --permission leaves
  // the network open, so refuse first: before the Pairs file is drawn or
  // written, the key is read or anything is spent.
  const runtimeProblem = (deps.sandboxRuntime ?? sandboxRuntimeProblem)();
  if (runtimeProblem !== undefined) return fail(`No model was called: ${runtimeProblem}.`);

  let prompt: string;
  try {
    prompt = readCreatureCodegenPrompt(deps.repoRoot);
  } catch (error) {
    if (error instanceof PromptImportError) return fail(error.message);
    throw error;
  }

  const pairsPath = join(command.outDir, "pairs.json");
  let pairs: PairsFile;
  try {
    pairs = await obtainPairs(command, deps, pairsPath);
  } catch (error) {
    if (error instanceof UsageError || error instanceof PairsFileError) return fail(error.message);
    throw error;
  }

  let key: OpenRouterKey;
  try {
    key = deps.key();
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }

  const gate = command.mode === "gate";
  const live = gate && command.concurrency === 1;
  // The observer prints the ledger's total, and the ledger is made with the session.
  const ledgerOf: { session?: RunSession } = {};
  const costSoFar = (): { spentUsd: number; capUsd: number } => ({ spentUsd: ledgerOf.session?.ledger.spentUsd ?? 0, capUsd: command.capUsd });
  const session = createRunSession({
    key,
    creatureCodegenPrompt: prompt,
    capUsd: command.capUsd,
    concurrency: command.concurrency,
    ...(deps.sandboxLimiter === undefined ? {} : { sandboxLimiter: deps.sandboxLimiter }),
    loadSamples: deps.loadSamples ?? ((a, b) => loadPairSamples(a, b, deps.repoRoot)),
    observer: gate ? terminalObserver({ out: deps.out, live, costSoFar }) : {},
    live,
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });

  ledgerOf.session = session;

  const facts: RunFacts = {
    pairsSeed: pairs.seed,
    pairsFile: shownPath(deps.repoRoot, pairsPath),
    promptFile: CREATURE_CODEGEN_PROMPT_PATH,
    promptSha256: promptSha256(prompt),
    capUsd: command.capUsd,
    concurrency: command.concurrency,
    nodeVersion: deps.nodeVersion ?? process.versions.node,
  };

  if (gate) {
    deps.out.write(
      `Phase 0 gate: ${command.models.join(", ")} over ${String(pairs.pairs.length)} Pairs (seed ${String(pairs.seed)}), ` +
        `checks 1–5, up to two repairs, cost cap ${formatUsd(command.capUsd)}.\n`,
    );
  }

  const results: ModelResult[] = [];
  for (const model of command.models) {
    const result = await runModel(session, model, pairs.pairs);
    results.push(result);
    const ran = result.pairs.some((pair) => pair.attempts.length > 0);
    if (gate && ran) {
      const file = buildResultsFile(result, facts);
      const report = join(command.outDir, reportFileName(model));
      const json = join(command.outDir, resultsFileName(model));
      await writeFilesAtomically([
        { path: json, text: serializeResultsFile(file) },
        { path: report, text: renderReport(file) },
      ]);
      deps.out.write(`\nWrote ${shownPath(deps.repoRoot, report)} and ${shownPath(deps.repoRoot, json)}.\n`);
    }
  }

  const spentUsd = session.ledger.spentUsd;
  if (gate) {
    deps.out.write("\nSummary (ALIVE = checks 1–5):\n");
    for (const result of results) {
      const s = summarize(result);
      const state = s.complete ? "" : `, incomplete (${String(s.stopped)} stopped, ${String(s.notRun)} not run, ${String(s.hostErrors)} host error)`;
      deps.out.write(`  ${result.model}: ${String(s.alive)}/${String(s.pairs)} ALIVE, ${String(s.firstAttemptAlive)} on the first attempt, ${formatUsd(s.chargedUsd)}${state}\n`);
    }
  } else {
    const [result] = results;
    if (result !== undefined) deps.out.write(survivorsText(result.model, result.pairs));
  }
  deps.out.write(`Run total: ${formatUsd(spentUsd)} of the ${formatUsd(command.capUsd)} cap.\n`);
  if (session.stop !== null) deps.err.write(`Run stopped (${session.stop.kind}): ${session.stop.message}.\n`);

  const complete = session.stop === null && results.every((result) => summarize(result).complete);
  return { exitCode: complete ? 0 : 1, pairs, results, spentUsd };
}
