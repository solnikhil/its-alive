# Handoff: steps only the user can run

This file lists the steps the build cannot finish on its own because they need
something only the user has: the OpenRouter key, a paid model call, a
Cloudflare login or an approval. Each section gives the exact commands, what
they write, and what to do with the result.

## Phase 0 model gate (task 7)

**Status: blocked on the OpenRouter key.** `.env` does not exist yet, so no
paid call has been made, no model has been chosen and `config/model.json`
still holds `"modelId": null`. Task 7 stays `[~]` in
`.kiro/specs/its-alive/tasks.md` until the steps below are done. Everything
the run needs is built and tested with a fake OpenRouter (tasks 6.1 to 6.10).

### 1. Put the key in `.env`

Create `/Users/nikhil/its-alive/.env` yourself, with one line:

```
OPENROUTER_API_KEY=<your key>
```

`.env*` is ignored by git (`.gitignore` line 3). Nothing in the repository
reads the file directly: `npm run phase0` starts Node with `--env-file=.env`,
and the CLI never prints, logs or writes the key. Give the key a daily credit
limit of USD 1 in the OpenRouter dashboard (build-plan.md, "Cost caps").

### 2. Check the machine first

```
cd /Users/nikhil/its-alive
npm run --silent check:node
npm run typecheck && npm run lint && npm test && npm run test:props && npm run check:secrets
```

`check:node` must exit 0 (Node 26.13.1 or later; the sandbox runner needs
it). The CLI refuses an older Node before it reads the key or calls a model.

### 3. Approve the models and the spend, then run the gate

The candidates and prices are fixed in `tools/phase0/cost.ts` and
`.kiro/steering/build-plan.md`. Only these ids are accepted:

| Model id | Input $/M | Output $/M |
|---|---|---|
| `anthropic/claude-haiku-5.5` | 0.10 | 0.50 |
| `openai/gpt-6-luna` | 0.10 | 0.50 |
| `deepseek/deepseek-v4.1-flash-1017` | 0.15 | 0.60 |
| `openai/gpt-oss-120b` | 0.05 | 0.25 |

Run all four in one go, with the whole run capped at $1:

```
npm run phase0 -- anthropic/claude-haiku-5.5 openai/gpt-6-luna deepseek/deepseek-v4.1-flash-1017 openai/gpt-oss-120b --cap 1
```

Or run a subset first, for example the two cheapest per output token:

```
npm run phase0 -- openai/gpt-oss-120b anthropic/claude-haiku-5.5 --cap 1
```

What the command does:

- On the first run it draws 10 Pairs of Live_Cards from a fresh seed and saves
  the seed and the Pairs to `docs/phase0/pairs.json`. Later runs reuse that
  file, so every model and every re-run sees the same 10 Pairs. Add
  `--seed <n>` to choose the seed on the first run; `--redraw-pairs` replaces
  the file.
- For each model, in the order given, it generates, splits, parse-checks and
  runs each Pair in the Node sandbox, applies ALIVE checks 1 to 5, and uses up
  to two repairs. It prints the three panels of every Attempt, its verdict and
  the running cost.
- Every call reserves its worst-case cost first. The run stops before any call
  that would take the total past `--cap` (default and maximum $1; going higher
  needs `--allow-over-cap`, which needs your approval first).
- `--concurrency <1-3>` sets how many generations run at once (default 3).
  With `--concurrency 1` the panels stream live as tokens arrive; with more,
  each Attempt's panels print when it finishes.

Files it writes, per model (`/` in the id becomes `__`):

- `docs/phase0/pairs.json`: the seed and the 10 Pairs.
- `docs/phase0/report-<model>.md`, e.g. `docs/phase0/report-openai__gpt-oss-120b.md`:
  ALIVE count out of 10, first-attempt ALIVE count, failed checks and repairs
  per Pair, median time to first token, median and total generation time,
  output tokens, cost, and the full source of every creature that reached
  ALIVE.
- `docs/phase0/results-<model>.json`: the same facts in machine-readable form.

Exit status: 0 when every Pair of every model ran to ALIVE or burial; 1 when
the run was stopped (cost cap, credit limit, auth) or a sandbox host error
left a Pair unjudged; 2 for a usage error, a missing key or an old Node.

### 4. Write `docs/phase0/report.md`

Write this from the per-model reports. It gives, per model: ALIVE count out of
10; first-attempt ALIVE count; failed checks and repairs used; median time to
first token; median and total generation time; output tokens; cost. Then: the
recommended model and why; three example creatures copied from the reports,
including the weakest one that passed; and anything in the brief that turned
out wrong. The gate counts checks 1 to 5 only; check 6 (replay) comes with the
Bundle code in task 22.

### 5. Apply the gate

- **Pass:** at least one model reaches 7 of 10 ALIVE.
- **Fail:** one improvement to `.kiro/steering/creature-codegen.md` is allowed.
  Log it in `docs/kiro-log.md`, run `npm run prompt:generate`, and re-run the
  same command (it reuses `docs/phase0/pairs.json`). If the gate still fails,
  stop: the options are narrowing to curated Pairs or switching ideas.

### 6. Record the chosen model

Set the id in `config/model.json`, keeping the `$comment`:

```json
{
  "$comment": "...",
  "modelId": "<chosen model id>"
}
```

`scripts/lib/model-config.ts` validates the file. Once `modelId` is set, the
File Save hook on `creature-codegen.md` runs
`npm run phase0 -- --seed-pairs --model <id> --cap 0.25` on each save. The
same id becomes the Worker's `MODEL_ID` setting (design.md, `wrangler.toml`).
To check the chosen model by hand:

```
npm run phase0 -- --seed-pairs --model <chosen model id> --cap 0.25
```

Then add an evidence-log entry with the result (ALIVE counts, chosen model,
total cost, commit hash), commit `docs/phase0/`, `config/model.json` and the
log, and tick task 7 in `tasks.md`.
