# Phase 0 model gate: summary

The gate passed. `openai/gpt-oss-120b` brought 10 of 10 Pairs to ALIVE; the gate needs at least 7 of 10. It is the chosen model: `config/model.json` and `MODEL_ID` in `wrangler.toml` name it.

Only this model was run. The other Phase 0 candidates in `tools/phase0/cost.ts` were not run, so this summary makes no comparison.

The full per-Pair and per-Attempt report, with every failure and every ALIVE creature's code, is [`report-openai__gpt-oss-120b.md`](report-openai__gpt-oss-120b.md). The raw results are [`results-openai__gpt-oss-120b.json`](results-openai__gpt-oss-120b.json), and the 10 Pairs are in [`pairs.json`](pairs.json) (seed 1230830019).

## Result

| Measure | `openai/gpt-oss-120b` |
| --- | --- |
| ALIVE | 10 of 10 |
| First-attempt ALIVE | 6 of 10 |
| Model calls (repairs) | 15 (5) |
| Median time to first token | 0.58 s |
| Median generation time | 4.11 s |
| Total generation time | 62.77 s |
| Output tokens | 12,668 |
| Cost | $0.008209 |

Run on 3 Dec 2026, 16:45:41 to 16:46:13 UTC, on Node 26.13.1, with a cost cap of $0.25.

## Repairs

Four Pairs needed repairs:

- Pairs 2 and 10 failed check 4 (button does something): a Reset button changed nothing from the setup state. Pair 2 lived after one repair and Pair 10 after two.
- Pairs 5 and 6 failed check 2 (shows something real): an empty `unit` (Pair 5) and a `by` field of the wrong type (Pair 6). Each lived after one repair.

No Pair was buried, and there were no host errors.

## Example creatures

The full report shows each creature's REQUIREMENTS, DESIGN and CODE under "ALIVE creatures":

- Pair 1, sunrise-sunset + usgs-earthquakes: "Sunquake" (ominous), ALIVE on the first attempt.
- Pair 3, cleveland-art + poetrydb: "Canvas & Verse" (cute), ALIVE on the first attempt.
- Pair 10, open-meteo + poetrydb: "Weather Poet" (cute). This is the weakest that passed: it needed both repairs.

## Limits of this gate

- ALIVE here means checks 1 to 5. Check 6 (replay) is not part of Phase 0; the Verdict_Engine adds it in the app.
- Every Pair ran on its saved Fossils and Second_Samples, not live fetches.
- Whether anything in the brief turned out wrong was not assessed in this summary.
