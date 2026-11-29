// POST /api/run (task 11.2; R9, R10.6, R10.8, R25.2, R27.5).
//
// By the time the handler runs, the router has validated the body into two
// different Catalog_Entries (unknown id and same id are 400s with no
// upstream request, R9.2-R9.3; any URL, host or path in the body, query or
// headers is never read, R11.2) and checked the daily write guard (R27.5).
// The handler then:
//
// 1. runs the bot check when one is configured (R9.5; disabled until task
//    29.4 passes one in);
// 2. computes the Visitor_Key, so a request without a client IP fails before
//    any upstream request;
// 3. fetches both Input_Records with the Fetcher (R10);
// 4. stores the Run row, both Input_Records and any new Fossils in one atomic
//    batch (R25.2, R10.6). The stored samples are the ones returned, and the
//    ones the Generator later reads for the prompt (R10.8);
// 5. returns the Run_Id and, per side, the Input_Record, the Second_Sample
//    and the Credit_Line (R9.1, R9.4).

import type { CatalogEntry, InputOutcome, RunInput, RunResponse, TrimmedSample } from "@its-alive/shared";
import { baselineSamples } from "@its-alive/shared/catalog-samples";
import { budgetedFetch, sql, type FetchFn, type Statement } from "./db.ts";
import { fetchPairInputs, fossilWriteStatement, type FetchedInput } from "./fetcher.ts";
import { ApiError, jsonResponse } from "./http.ts";
import { newRunId, type RunRequest } from "./requests.ts";
import type { Handler, RequestContext } from "./router.ts";

/**
 * The bot check slot (R9.5): resolves true when the request may create a
 * Run. Task 29.4 supplies one; without it the check is disabled.
 */
export type BotCheck = (token: string | undefined, context: RequestContext) => Promise<boolean>;

export interface RunHandlerDeps {
  /** The unbudgeted upstream fetch; the handler charges each call to the request's Budget. */
  readonly fetch: FetchFn;
  readonly clock: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly timeoutMs: number;
  readonly botCheck?: BotCheck;
}

export const SLOTS = ["A", "B"] as const;

function inputRecordStatement(runId: string, slot: (typeof SLOTS)[number], outcome: InputOutcome): Statement {
  const fetchedAt = Date.parse(outcome.source === "failed" ? outcome.attemptedAt : outcome.fetchedAt);
  const sample: TrimmedSample = outcome.source === "failed" ? null : outcome.sample;
  const errorText = outcome.source === "live" ? null : (outcome.errorText ?? null);
  return sql(
    "INSERT INTO input_records (run_id, slot, entry_id, source, fetched_at, error_text, sample_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    runId,
    slot,
    outcome.entryId,
    outcome.source,
    fetchedAt,
    errorText,
    JSON.stringify(sample),
  );
}

function runInput(entry: CatalogEntry, outcome: InputOutcome): RunInput {
  return { record: outcome, secondSample: baselineSamples(entry.id)?.second ?? null, creditLine: entry.creditLine };
}

export function createRunHandler(deps: RunHandlerDeps): Handler<RunRequest> {
  return async (input, context) => {
    if (deps.botCheck !== undefined && !(await deps.botCheck(input.botToken, context))) throw new ApiError("bot-check-failed");
    const visitorKey = await context.visitorKey();
    const runId = newRunId();

    const [a, b]: readonly [FetchedInput, FetchedInput] = await fetchPairInputs([input.a, input.b], {
      fetch: budgetedFetch(context.budget, deps.fetch),
      db: context.db,
      clock: deps.clock,
      sleep: deps.sleep,
      timeoutMs: deps.timeoutMs,
    });

    const fossils = [a, b].flatMap((side) => (side.freshFossil === undefined ? [] : [fossilWriteStatement(side.entry.id, side.freshFossil.sample, side.freshFossil.fetchedAt)]));
    await context.db.write(
      sql(
        "INSERT INTO runs (run_id, a_id, b_id, created_at, state, visitor_key, published) VALUES (?1, ?2, ?3, ?4, 'open', ?5, 0)",
        runId,
        input.a.id,
        input.b.id,
        context.now,
        visitorKey,
      ),
      inputRecordStatement(runId, "A", a.outcome),
      inputRecordStatement(runId, "B", b.outcome),
      ...fossils,
    );

    const body: RunResponse = { runId, inputs: [runInput(a.entry, a.outcome), runInput(b.entry, b.outcome)] };
    return jsonResponse(body);
  };
}
