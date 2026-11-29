---
inclusion: manual
---

# Build plan: IT'S ALIVE!

Load with `#build-plan`. This file holds the schedule, the gates, the stop-and-ask list, the cost caps and the cut order. The work itself is in `.kiro/specs/its-alive/tasks.md`; requirements and design are beside it.

All times are India time (IST) unless marked otherwise.

## Spec structure

The brief planned three specs (`morgue-catalog`, `creature-pipeline`, `lab-ui`) after a vibe-coded Phase 0. The user chose one umbrella spec instead: `.kiro/specs/its-alive/` (requirements → design → tasks), covering all four parts of the product, with Phase 0 also built from it. The change is logged in `docs/kiro-log.md` (28 Nov 2026).

| Phase | Tasks | Checkpoints |
|---|---|---|
| Phase 0: foundation and model gate | 1–8 | 5 (shared-code tests), 7 (model gate), 8 (GitHub repo and first push) |
| Phase 1: catalog, Worker, D1, MCP, first deploy | 9–16 | 15 (approve first deploy) |
| Phase 2: creature pipeline | 17–24 | 20 (sandbox holds in every engine), 24 (deployed 10-pair gate) |
| Phase 3: lab UI | 25–32 | 32 (feature freeze) |
| Final checks | 33–34 | 34 (all tests pass) |

## Hard dates

| What | IST | Other zone |
|---|---|---|
| Phase 2 gate on the deployed build | 7:00 PM Wed 2 Dec 2026 | |
| Feature freeze | 11:00 PM Thu 3 Dec 2026 | |
| Submission deadline | 3:30 AM Sat 5 Dec 2026 | 2:00 PM Fri 4 Dec 2026 Pacific |
| App stays online and free until | 29 Jan 2027 | |

Fri 4 Dec (IST) is for clean-browser testing, the demo video and the write-up. No features go in after the freeze, only fixes.

## Judging

Judges score five things equally: potential impact, how well Kiro was used, design, originality and the demo video. They may judge from the video and write-up alone, so the video and the evidence log carry as much weight as the running app. Kiro use must be visible in the repository: specs, steering, hooks, the api-morgue MCP server and the evidence log.

## Phases

### Phase 0: foundation and model gate (tasks 1–8)

- Repository, licence, README, evidence log, tooling and hooks (task 1).
- Steering files (task 2).
- Shared types and the catalog, with a Fossil and a Second_Sample for every Live_Card (task 3).
- Shared pure logic: Pair_Scorer, Block_Checker, Stream_Splitter, Parse_Check (task 4).
- Terminal generation harness (task 6). Before any paid run, prove the checks can fail: hand-written broken creatures must each fail the expected check (task 6.4).
- The model gate (task 7), below.

#### Phase 0 model gate (task 7)

- Draw 10 Pairs of Live_Cards from a recorded seed. Save the seed and pairs in `docs/phase0/pairs.json` so the Phase 2 gate re-runs the same Pairs.
- Run each candidate model through generate, split, parse-check, run and ALIVE checks 1–5, with up to two repairs per Pair. Check 6 (replay) needs the Bundle code and is not part of Phase 0.
- Candidate models (price per million tokens, input/output):

  | Model id | Input | Output |
  |---|---|---|
  | `anthropic/claude-haiku-5.5` | $0.10 | $0.50 |
  | `openai/gpt-6-luna` | $0.10 | $0.50 |
  | `deepseek/deepseek-v4.1-flash-1017` | $0.15 | $0.60 |
  | `openai/gpt-oss-120b` | $0.05 | $0.25 |

- The whole run, across all models, costs under $1. The CLI aborts before any call that would pass $1.
- Report, per model: ALIVE count out of 10, first-attempt ALIVE count, median time to first token, median and total generation time, output tokens, cost. Then: the recommended model and why, three example creatures including the weakest pass, and anything in the brief that turned out wrong.
- **Gate:** at least one model reaches 7 of 10 ALIVE.
  1. If no model does, improve `creature-codegen.md` once, log the change, and re-run.
  2. If the gate still fails, stop and ask the user. The user's options are narrowing to curated Pairs or switching ideas.
- Set the chosen model id as `MODEL_ID` and log the result.

Resolved Phase 0 setup item: on Node 24, `--permission` does not block the network. The user chose to upgrade, so the pin is Node 26.13.1, whose `--permission` denies it, and the sandbox runner also keeps its other isolation layers (task 6.2, `docs/node-permission-model.md`). Every entry point refuses an older Node (task 6.10, `npm run check:node`).

### Phase 1: catalog, Worker, D1, MCP and first deploy (tasks 9–16)

- api-morgue MCP server (task 9), Worker skeleton and D1 schema (task 10), Fetcher and `/api/run` (task 11), Media_Proxy (task 12), Locked_Frame with its policy and build guards (task 13).
- Deploy at the end of Phase 1, before any UI polish (tasks 15–16). On the real platform, check that the Frame_Policy header is served verbatim on the frame path and that the model stream passes through the Worker unparsed.

### Phase 2: creature pipeline (tasks 17–24)

- Quota_Guard, Generator, Locked_Frame runtime and Page host, Run_Controller and ALIVE checks, Bundles, publishing and replay, a minimal run screen and the gate script.
- **Gate (task 24), by 7:00 PM IST Wed 2 Dec:** deploy, run the smoke script, then re-run the 10 recorded Phase 0 Pairs against the deployed build. Report ALIVE count, failed checks and repairs. The user decides whether the gate passes.

### Phase 3: lab UI (tasks 25–32)

- Deck, Panels, ALIVE moment, Renderer, Gallery, Graveyard, credits, reports, messages, bot check, Seed_Creatures, sandbox reviewer agent.
- The Renderer (task 27) deserves real design time. It is what the video shows.
- **Feature freeze (task 32), 11:00 PM IST Thu 3 Dec.**

### Final checks (tasks 33–34), Fri 4 Dec

- Clean-browser Playwright suite on Chromium, WebKit and Firefox against the deployed build.
- Deployed smoke checks and the secret scan.
- Daily smoke CI until 29 Jan 2027; no ads, payments or subscriptions; Bundles and Tombstones never deleted before 29 Jan 2027.
- Demo video and write-up.

## Stop and ask the user before

- creating the GitHub repository or pushing (task 8);
- the first deploy (task 15);
- starting anything on the stretch list;
- spending beyond any cost cap below;
- loosening any sandbox rule: the iframe attributes, the Frame_Policy, the Harness stubs or worker isolation.

These stops apply at every point in the build, not only at the checkpoints.

## Cost caps

- OpenRouter key: USD 1 per day, set in OpenRouter's key settings by the user.
- Model calls: 150 per UTC day across all visitors; 10 per UTC day per visitor (salted hash of the IP). Repairs count.
- `max_tokens` fixed at 2,000 on every call.
- Phase 0 run: under $1 in total.

## Cut order

If the build falls behind, cut in this order. Every cut needs the user's approval and an evidence-log entry.

1. Custom sandbox reviewer agent (task 31).
2. Bot check (task 29.4).
3. Shared Gallery becomes Seed_Creatures plus the visitor's own creatures kept in the browser (task 28).
4. Twelve Live_Cards become eight (task 3.4).
5. Two repairs become one (task 21.1).
6. Swiping becomes the Pick and Skip buttons only (task 25.1).

**Never cut:** the Locked_Frame (R15–R17), the ALIVE checks (R21), the `/.kiro` directory.

## Stretch list

Only when the user asks: chaos slider, share cards, daily pair, voting, retry with another model, remix with a third API, family tree, packaging the MCP server as a Kiro power.

## Evidence log

`docs/kiro-log.md` is the source for the write-up. Add a dated IST entry, using the template in the file, whenever:

- a hook blocks or catches something;
- a property test finds a counterexample (paste the shrunk counterexample);
- a spec change alters the design;
- a mistake is corrected.

Record failures and friction as honestly as successes. Each phase ends with a sweep for missed entries (tasks 2.5, 6.10, 24, 32, 33.4).

## README honesty statement

The README states that the research and the brief were prepared outside Kiro before the build, and that everything in the repository was written with Kiro (R43.2). Keep that statement true as the repository grows.
