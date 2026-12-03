# Implementation Plan: IT'S ALIVE!

## Overview

The build follows the user's phase plan. All times are India time (IST).

- **Phase 0, foundation and model gate:** repo, steering, shared code, the terminal generation harness and the 7-of-10 model gate.
- **Phase 1, catalog + Worker + D1 + deploy:** api-morgue MCP, the Worker skeleton, D1, the Fetcher, the Media_Proxy, the Locked_Frame policy and the first deploy.
- **Phase 2, creature pipeline:** quota, generation, the Locked_Frame runtime, the Run_Controller, the ALIVE checks, Bundles, publishing and replay. The 10-pair gate is re-run on the deployed build by **7:00 PM IST, 2 Dec 2026**.
- **Phase 3, lab UI:** Deck, Panels, Renderer, ALIVE moment, Gallery, Graveyard, credits, reports, messages and seeds. Feature freeze is **11:00 PM IST, 3 Dec 2026**.
- **Final checks:** clean-browser tests, deployed smoke checks, and keeping the app free and online. The submission deadline is 4 Dec 2026 2:00 PM Pacific, which is **3:30 AM IST, 5 Dec 2026**. The app stays online until 29 Jan 2027.

Implementation language is TypeScript throughout, as in the design. Tests use Vitest, fast-check (at least 100 runs per property) and Playwright (Chromium, WebKit, Firefox). Each property test lives in its own file and carries the tag comment `Feature: its-alive, Property N: <text>`.

### Standing rules for every task

- **Secrets.** The OpenRouter key lives only in `.env` as `OPENROUTER_API_KEY`. Tasks load it only through the runtime: `node --env-file=.env` for Node tools, Wrangler's local secret loading for `wrangler dev`, and a user-run `wrangler secret put OPENROUTER_API_KEY` for production. No task opens, reads, prints, logs, copies or commits `.env`, `.dev.vars` or the key. The Worker binding is named `OPENROUTER_API_KEY` to match `.env` (the design's `OPENROUTER_KEY` is the same secret; task 10.2 records the rename).
- **Commits.** Commit small and often: at least once per finished sub-task that changes code, with a message naming the task id. Stage files by name. Never force-push, never skip hooks.
- **Evidence log.** Add a dated entry to `docs/kiro-log.md` whenever a hook blocks or catches something, a property test finds a counterexample (paste the shrunk counterexample), a spec change alters the design, or a mistake is corrected. Phase-end sub-tasks below sweep for missed entries.
- **Stop and ask the user** before: creating the GitHub repo or pushing; the first deploy; spending beyond the cost caps ($1 for the Phase 0 run, the USD 1/day OpenRouter key cap, 150 model calls/day); starting anything on the stretch list; loosening any sandbox rule (iframe attributes, Frame_Policy, Harness stubs, worker isolation). Checkpoint tasks 7, 8, 15, 20, 24 and 32 make these stops explicit, and the rule applies at every other point too.
- **Cut order** if the build falls behind, in this order: custom agent (task 31); bot check (task 29.4); shared Gallery becomes Seed_Creatures plus the visitor's own creatures kept in the browser (task 28); twelve Live_Cards become eight (task 3.4); two repairs become one (task 21.1); swiping becomes the Pick/Skip buttons only (task 25.1). **Never cut** the Locked_Frame (R15–R17), the ALIVE checks (R21) or the `/.kiro` directory. Any cut needs the user's approval and an evidence-log entry.

## Tasks

### Phase 0: Foundation and model gate

- [x] 1. Set up the repository foundation
  - [x] 1.1 Initialise git and write `.gitignore` before the first commit
    - Run `git init` in `/Users/nikhil/its-alive`
    - `.gitignore` ignores `.env*`, `.dev.vars*`, `node_modules/`, `dist/`, `.wrangler/`, `coverage/`, `playwright-report/`, `test-results/`; it never ignores `.kiro/` (add an explicit `!.kiro/` and `!.kiro/**` after any broad pattern)
    - Verify with `git check-ignore -v .env .dev.vars` (both ignored) and `git check-ignore .kiro/specs/its-alive/tasks.md` (not ignored) without opening `.env`
    - _Requirements: 29.2_
  - [x] 1.2 Write `LICENSE` (MIT) and `README.md`
    - README states that the research and the brief were prepared outside Kiro before the build and that everything in the repository was written with Kiro; gives a one-paragraph product summary and the local run commands
    - _Requirements: 43.1, 43.2_
  - [x] 1.3 Create the evidence log `docs/kiro-log.md`
    - Entry template: date/time IST, trigger (hook block or catch, property counterexample, spec change, corrected mistake), what happened, what changed, links to commit and files
    - First entry: repository created
    - _Requirements: 43.2_
  - [x] 1.4 Set up workspace tooling per the design's module layout
    - npm workspaces for `packages/shared`, `packages/frame`, `packages/page`, `packages/worker`, `tools`; root `tsconfig.base.json` with `strict`, per-package tsconfigs; `.nvmrc` pinning a Node version that supports `--env-file` and `--permission`
    - Dev dependencies: TypeScript, Vite, React, Vitest, fast-check, Playwright, Wrangler, `@cloudflare/vitest-plugin` (successor to the deprecated `@cloudflare/vitest-pool-workers`), ESLint, acorn
    - Root scripts: `build`, `typecheck`, `test`, `test:props` (runs only `*.prop.test.ts`, `--run`, `--passWithNoTests`), `lint`, `lint:changed` (ESLint on files changed against `HEAD`), `check:secrets`
    - `scripts/check-no-secrets.ts`: scans staged files and the built front-end bundle for OpenRouter key patterns and fails on a match, without reading `.env`
    - Node tools that need the key are invoked as `node --env-file=.env ...` in npm scripts only
    - _Requirements: 29.2, 41.4_
  - [x] 1.5 Create the Post Task Execution hook that runs the property tests
    - `.kiro/hooks/property-tests-after-task.json`: trigger `PostTaskExec`, command `npm run test:props`
    - _Requirements: 5.2, 20.8, 23.4, 30.4, 11.3_
  - [x] 1.6 Create the Agent Stop hook that lints changed files
    - `.kiro/hooks/lint-on-stop.json`: trigger `Stop`, command `npm run lint:changed`
    - _Requirements: 29.2_
  - [x] 1.7 Make the first commit
    - Re-run the `git check-ignore` checks from 1.1, then stage files by name and commit
    - _Requirements: 43.1, 43.2_

- [x] 2. Write the steering files in `.kiro/steering/`
  - [x] 2.1 Write `product.md` and `tech.md` (inclusion: always)
    - `product.md`: audience, tone, the Frankenstein-lab voice, the creature loop, what ALIVE means, the out-of-scope list
    - `tech.md`: stack (React + Vite, one Worker, one D1, static assets), module layout, testing conventions, the secret rules above, platform limits (10 ms CPU, 50 queries, 50 subrequests, 2 MB rows, 100,000 writes/day)
    - _Requirements: 27.2, 27.3, 27.4, 29.2, 41.1, 41.4_
  - [x] 2.2 Write `sandbox-rules.md` (inclusion: fileMatch)
    - fileMatch on `packages/frame/**`, `packages/page/src/run/frame-host*`, `public/_headers`, `packages/worker/src/**`, `tools/phase0/sandbox-runner*`
    - States the exact iframe attributes, the Frame_Policy verbatim, the Harness stub list, the 10 s watchdog, the Port-only rule, outbound URL rules, and "never loosen without the user's approval"
    - _Requirements: 11.1, 11.4, 15.2, 15.3, 15.6, 16.1, 16.2, 16.3, 16.4, 16.5, 17.3, 17.4_
  - [x] 2.3 Write `creature-codegen.md` holding the creature contract
    - Self-contained, with no file references or `#[[file:...]]` includes, because the Worker imports the body as text at build time with front matter stripped
    - Covers: the four Marker_Lines and their order; EARS-form requirements ("WHEN ... THE SYSTEM SHALL ..."); the four top-level names and `meta` shape; purity of `view` and `on`; no network, eval, timers or DOM; random numbers and the clock must not affect output; `alive.fetch("A")`/`alive.fetch("B")` exactly once each; JSON-safe state; the eight Block kinds and their fields; 3–8 Blocks with one leading title, a button and a Result_Block; the real-combination instruction with one good and one side-by-side (unwanted) example; the DESIGN statement of which value from which input changes which Block; the repair instruction to return a complete replacement with all four markers
    - _Requirements: 13.10, 19.1, 19.8, 20.1, 20.2, 20.3, 20.4, 22.3, 24.1, 24.2, 24.3, 42.1_
  - [x] 2.4 Write `build-plan.md` (inclusion: manual)
    - Phases 0–3 and final checks with IST deadlines, the Phase 0 gate (7 of 10 ALIVE on one model, one prompt improvement allowed), the Phase 2 gate (by 7 PM IST 2 Dec), feature freeze (11 PM IST 3 Dec), the stop-and-ask list, the cost caps, the cut order and the never-cut list
    - _Requirements: 41.2_
  - [x] 2.5 Commit the steering files and add an evidence-log entry
    - _Requirements: 43.2_

- [x] 3. Build shared types, the catalog and its saved samples
  - [x] 3.1 Write `packages/shared/types.ts` and `packages/shared/creature-contract.ts`
    - Types from the design's Data Models (`CatalogEntry`, `TrimmedSample`, `InputRecord`, `Block`, `Bundle`, `Mood`)
    - Fixed lists used across Page and Server: Block kinds, moods, Marker_Lines, ALIVE check numbers and names, Stages, error types, report reasons
    - _Requirements: 1.1, 19.3, 20.4, 25.4, 39.2_
  - [x] 3.2 Implement `packages/shared/trim.ts`
    - Keep only named fields; drop trailing array items until the UTF-8 JSON size is at most 1,536 bytes; support per-entry trimming rules such as PoetryDB's 12-line cap
    - _Requirements: 1.5, 2.6, 10.3, 10.4_
  - [x]* 3.3 Write property test for the Trimmed_Sample builder
    - **Property 8: Trimmed_Sample stays within budget and only drops trailing items**
    - **Validates: Requirements 10.3, 10.4, 1.5**
  - [x] 3.4 Write the 15 Catalog_Entries in `packages/shared/catalog/entries.ts`
    - Twelve Live_Cards and three Dead_Cards with exactly the URLs and parameter sets in R2 and R3, fields to keep, second URL or parameter set, Allowed_Image_Hosts, Credit_Lines (licence terms per R2.11), data-type tags, mood tags, join tags, alive flags
    - Cut point: twelve Live_Cards may become eight only with the user's approval
    - _Requirements: 1.1, 1.2, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 3.1, 3.2, 3.4_
  - [x] 3.5 Implement the Resurrect_Script in `tools/resurrect.ts` with its core in `tools/lib/retest.ts`
    - Live fetch of the fixed and second URL with a 4 s limit each and the IT'S ALIVE! User-Agent with contact URL; trim; replace `fossils/<id>.fossil.json` and `fossils/<id>.second.json` and record the test time only when both succeed with every field; otherwise keep files and print the real error; report alive-flag mismatch and change it only with `--update-alive`; non-zero exit with the valid-id list for an unknown id; print id, HTTP status, response time and whether the Fossil was refreshed
    - Accept either an id or a catalog file path, so the hook in 3.8 can pass the saved file
    - _Requirements: 4.1, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6_
  - [x]* 3.6 Write unit tests for the Resurrect_Script with a mocked fetch
    - Files untouched on failure, timeout and missing field; report fields; unknown id exit status; alive flag unchanged without the flag
    - _Requirements: 7.2, 7.3, 7.4, 7.5, 7.6_
  - [x] 3.7 Capture a Fossil and a Second_Sample for every Live_Card
    - Run the Resurrect_Script for all twelve Live_Cards; for the three Dead_Cards record the last-tested fixed URL and the real error observed, with no Fossil
    - If a Live_Card is dead today, stop, log it in the evidence log and ask the user before changing the catalog
    - _Requirements: 1.3, 1.4, 3.2, 3.3_
  - [x] 3.8 Create the File Save hook that re-tests a saved catalog API
    - `.kiro/hooks/resurrect-on-catalog-save.json`: trigger `PostFileSave`, matcher on `packages/shared/src/catalog/(entries\.ts|fossils/[^/]+\.json)$`, timeout about 180 s, command reads the saved path from stdin JSON and runs `npm run resurrect -- --from-path <path>`
    - _Requirements: 7.1, 7.2, 7.6_
  - [x] 3.9 Write the 66 Worked_Examples in `packages/shared/catalog/worked-examples.ts`
    - Keyed by the sorted id pair; each describes a value computed from one API's data that changes how the other's is shown
    - _Requirements: 6.1, 6.2_
  - [x] 3.10 Implement build-time catalog validation in `packages/shared/catalog/validate.ts`
    - Fail `npm run build` naming the entry or Pair when a field is missing, a Live_Card lacks a Fossil or Second_Sample, a Second_Sample equals its Fossil, a sample exceeds 1,536 bytes, an id repeats, or a live Pair lacks a Worked_Example
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 6.3_
  - [x]* 3.11 Write unit tests for catalog validation and contents
    - Each failure message names the offender; exactly 12 Live_Cards and 3 Dead_Cards; excluded APIs absent; JokeAPI URLs use safe-mode; Cleveland URLs carry cc0=1
    - _Requirements: 1.6, 2.1, 2.7, 2.8, 3.1, 3.4, 6.3_

- [x] 4. Build the shared pure logic used by the Phase 0 harness, the Page and the Server
  - [x] 4.1 Implement the Pair_Scorer in `packages/shared/pair-score.ts`
    - Sort by id first; score from data-type and mood tags only; join-tag bonus, mood-contrast bonus, both-plain-text penalty; clamp and round to an integer in [0, 100]; one-sentence reason naming the dominant term
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7_
  - [x]* 4.2 Write property test for pair score symmetry
    - **Property 1: Pair score is symmetric**
    - **Validates: Requirements 5.2**
  - [x]* 4.3 Write property test for pair score bounds and totality
    - **Property 2: Pair score is a bounded integer and total**
    - **Validates: Requirements 5.3**
  - [x]* 4.4 Write property test for pair score monotonicity
    - **Property 3: Pair score responds monotonically to each scoring factor**
    - **Validates: Requirements 5.4, 5.5, 5.6**
  - [x] 4.5 Implement the Block_Checker in `packages/shared/block-checker.ts`
    - All rules of R20; returns acceptance or the path of the first invalid field; wraps every property access so no input (proxies, getters that throw, cyclic objects, symbols) can make it throw; image `src` must equal a URL string present in the Run's Trimmed_Samples
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8, 20.9_
  - [x]* 4.6 Write property test that the Block_Checker never throws
    - **Property 4: Block_Checker is total**
    - Generators include `fc.anything()`, throwing getters and Proxies
    - **Validates: Requirements 20.8**
  - [x]* 4.7 Write property test that the Block_Checker accepts exactly the valid lists
    - **Property 5: Block_Checker accepts exactly the valid block lists**
    - **Validates: Requirements 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7**
  - [x]* 4.8 Write unit tests for Block_Checker edge cases
    - Empty list, 9 Blocks, two titles, no button, `value: NaN`, meter 1.01, list of 7 items, image src not in samples
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.6, 20.7_
  - [x] 4.9 Implement the Marker_Formatter and Stream_Splitter in `packages/shared/markers.ts`
    - Incremental splitter that buffers partial lines across chunks, recognises a marker only alone on its line, omits marker lines, emits per-panel append events, and reports a `format` failure naming the first missing or out-of-order marker
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5_
  - [x]* 4.10 Write property test for the marker round-trip
    - **Property 6: Marker format/split round-trip**
    - **Validates: Requirements 14.6**
  - [x]* 4.11 Write property test for chunk-boundary invariance
    - **Property 7: Stream splitting is invariant to chunk boundaries**
    - **Validates: Requirements 14.7**
  - [x]* 4.12 Write unit tests for the Stream_Splitter
    - Marker split across chunks, marker inside a line ignored, out-of-order markers, missing `@@END@@`
    - _Requirements: 14.2, 14.4_
  - [x] 4.13 Implement the Parse_Check in `packages/shared/parse-check.ts` using acorn
    - Lives in shared code so the Phase 0 harness and the Page run the same check; the Page's `parse-check/` module re-exports it
    - Parse without executing; exactly the four top-level declarations; `setup` the only async function; `meta` an object literal with string `name` and valid `mood`; failures carry the broken rule or the parser's message, line and column
    - _Requirements: 18.3, 18.4, 19.2, 19.3, 19.4, 19.5_
  - [x]* 4.14 Write unit tests for the Parse_Check
    - Syntax error with line/column; extra top-level statement; second async function; bad mood; `meta` not a literal
    - _Requirements: 18.4, 19.2, 19.3, 19.4, 19.5_

- [x] 5. Checkpoint - Ensure all shared-code tests pass
  - Ensure all tests pass, ask the user if questions arise. Commit, and log any property counterexamples found in tasks 3–4.

- [x] 6. Build the Phase 0 terminal generation harness
  - [x] 6.1 Implement the Harness in `packages/frame/harness.ts`
    - Written once and built to a single string used by both the Node sandbox runner and the Locked_Frame
    - Shadows and freezes `fetch`, `XMLHttpRequest`, `importScripts`, dynamic `import`, `WebSocket`, `EventSource`, `Worker`, `setTimeout`, `setInterval`, `eval`, `Function` and DOM globals with stubs that report a fault; seeded xorshift `Math.random`; fixed `Date`; provides `alive.fetch("A"|"B")` over a message channel; catches errors and unhandled rejections and reports type, message (at most 2,000 characters) and running function; checks JSON round-trip of `setup` and `on` state
    - _Requirements: 16.3, 16.4, 16.6, 18.1, 18.5, 19.6, 19.7_
  - [x] 6.2 Implement the Node sandbox runner in `tools/phase0/sandbox-runner.ts`
    - Runs each Execution in a fresh child process started with an empty environment (`env: {}`, so `OPENROUTER_API_KEY` is absent), `--permission` with no filesystem, child-process or worker grants, and `--disallow-code-generation-from-strings`; loads Harness + Creature_Code; kills the child after 10 s and reports a timeout fault; records every `alive.fetch` in a Fetch_Log in the parent
    - _Requirements: 16.3, 16.5, 17.5, 21.7_
  - [x] 6.3 Implement the shared verdict module `packages/shared/verdict.ts`
    - Pure checks 1–5 over Fetch_Logs, Results and fault reports, plus a slot for check 6 supplied by the caller; stops at the first failure with number, name and error text; compares image Blocks by `src`; ignores anything the creature claims
    - _Requirements: 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 21.9, 21.10, 24.4_
  - [x] 6.4 Prove the checks can fail using hand-written creatures
    - Fixtures in `tools/phase0/fixtures/`: one good creature, and broken ones that show undefined, ignore one input, have a dead button, throw, never fetch B, loop forever and try the network
    - Tests (required, not optional) run each through the sandbox runner and verdict module: the good one passes checks 1–5; each broken one fails the expected check (2, 3, 4, 5, 1, 5 timeout, 5 fault); a test asserts the child process sees no `OPENROUTER_API_KEY`
    - Log in the evidence log any check that wrongly passes a broken creature, and fix it before continuing
    - _Requirements: 16.3, 16.5, 21.3, 21.4, 21.5, 21.6, 21.7_
  - [x] 6.5 Implement the build-time prompt import and the Prompt_Builder
    - `packages/worker/src/prompt-import.ts` (used by the Worker build and the Phase 0 CLI): reads `.kiro/steering/creature-codegen.md`, strips front matter, embeds the body; fails naming the file when it is missing or the body is empty
    - `packages/worker/src/prompt.ts`: builds first-generation prompts from the body, both Trimmed_Samples and the Block list, and repair prompts adding the previous Creature_Code, failed check name and error text truncated to 2,000 characters
    - _Requirements: 13.1, 22.2, 42.1, 42.2_
  - [x]* 6.6 Write property test for front-matter stripping
    - **Property 13: Front-matter stripping yields the body**
    - **Validates: Requirements 42.3**
  - [x] 6.7 Implement the OpenRouter client in `packages/shared/openrouter.ts`
    - Fetch-based so it runs in Node and the Worker; one streamed chat-completions call with low reasoning effort and `max_tokens: 2000`; model id passed in; 45 s/10 s-idle and 30 s/10 s-idle timeouts; abort signal support; maps errors and credit-limit responses to categories; never logs or returns the key or raw provider headers; returns usage cost when the provider reports it
    - _Requirements: 13.2, 13.3, 13.5, 13.6, 13.8, 13.9, 28.7, 29.2_
  - [x] 6.8 Implement the Phase 0 CLI in `tools/phase0/run.ts`
    - Run as `node --env-file=.env` via an npm script; draws 10 Pairs of Live_Cards from a recorded seed (seed and pairs saved to `docs/phase0/pairs.json`); for each candidate model id passed on the command line, generates, splits, parse-checks, runs and applies checks 1–5 with up to two repairs; prints the three panels; keeps a running cost total and aborts before any call that would take the whole run past $1; writes a per-model report to `docs/phase0/report-<model>.md` without any key material
    - Each per-model report records: ALIVE count out of 10; first-attempt ALIVE count (no repair used); failed checks and repairs used per Pair; median time to first token; median and total generation time; output tokens; cost; and the full source of every creature that reached ALIVE, so task 7 can pick examples
    - Checks 1–5 only: check 6 (replay) needs the Bundle code from task 22 and is not run in Phase 0
    - A `--seed-pairs --model <id>` mode prints only survivors, for the hook in 6.9
    - _Requirements: 13.1, 13.2, 14.1, 14.4, 19.2, 21.2, 22.1, 22.4, 22.5, 28.7, 37.2_
  - [x] 6.9 Create the File Save hook on `creature-codegen.md`
    - `.kiro/hooks/seed-pairs-on-prompt-save.json`: trigger `PostFileSave`, matcher `\.kiro/steering/creature-codegen\.md$`, command `npm run phase0 -- --seed-pairs --model "$MODEL_ID"`, timeout 900 seconds; the CLI's cost cap still applies
    - _Requirements: 42.1, 42.3_
  - [x] 6.10 Commit Phase 0 work and write evidence-log entries
    - Sweep for hook catches, counterexamples, spec changes and corrected mistakes not yet logged
    - _Requirements: 43.2_

- [x] 7. Checkpoint - Phase 0 model gate
  - Ask the user to approve the candidate model list and the $1 spend before the first paid run. Run the CLI and write the Phase 0 report for the user in `docs/phase0/report.md`.
  - Per model, the report gives: ALIVE count out of 10; first-attempt ALIVE count; failed checks and repairs used; median time to first token; median and total generation time; output tokens; cost.
  - The report also gives: the recommended model and why; three example creatures, including the weakest one that passed; and anything in the brief that turned out wrong.
  - The gate counts checks 1–5 only. Check 6 (replay) is not part of the Phase 0 gate because it needs the Bundle code from task 22; the Verdict_Engine (task 21.3) adds it.
  - Gate: at least one model reaches 7 of 10 ALIVE. If none does, one prompt improvement to `creature-codegen.md` and one re-run are allowed (log the change). If the gate still fails, stop and ask the user. Do not spend past the cap without approval.
  - Record the chosen model id for `MODEL_ID` and log the result.

- [x] 8. Checkpoint - Approve GitHub repository creation and first push
  - Stop and ask the user before creating the GitHub repo or pushing. Before the push, run `npm run check:secrets` and confirm `.env*` and `.dev.vars*` are ignored and `.kiro/` is tracked.

### Phase 1: Catalog, Worker, D1 and deploy

- [x] 9. Build the api-morgue MCP server
  - [x] 9.1 Implement the server in `tools/mcp/server.ts`
    - stdio MCP server exposing exactly `list_apis`, `inspect_api`, `resurrect`, `score_pair`; `resurrect` calls `tools/lib/retest.ts` and returns the same report as the CLI; `score_pair` uses the shared Pair_Scorer and Worked_Examples; unknown ids return a tool error naming the id and listing valid ids
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_
  - [x] 9.2 Register the server in `.kiro/settings/mcp.json`
    - Server name `api-morgue`, command running the built server with Node; no secrets in the config
    - _Requirements: 8.1_
  - [x]* 9.3 Write unit tests for the MCP tools
    - Tool list, unknown-id error, `score_pair` parity with the Deck's scorer, `inspect_api` fields
    - _Requirements: 8.1, 8.2, 8.3, 8.5, 8.6_

- [x] 10. Build the Worker skeleton and the D1 schema
  - [x] 10.1 Write `wrangler.toml`
    - `compatibility_date` 2026-11-17 or later; static-assets binding for the built Page and Locked_Frame; D1 binding; `MODEL_ID` as a var; `OPENROUTER_API_KEY` and `IP_SALT` declared as secrets only (never given values in the file); cron trigger for the abandoned-run sweep; custom-domain route placeholder
    - _Requirements: 13.8, 29.1, 29.3, 41.1_
  - [x] 10.2 Write D1 migration `migrations/0001_init.sql`
    - Tables and indexes from the design, plus a `host_last_request` table (host, last request time, JokeAPI per-minute counter) for upstream politeness across isolates
    - Add the `host_last_request` table and the `OPENROUTER_API_KEY` binding name to design.md's Data Models and Platform sections, and log both as spec changes
    - _Requirements: 4.2, 4.5, 27.1, 27.2_
  - [x] 10.3 Implement `packages/worker/src/db.ts`
    - Typed query helpers; a per-request budget object that counts D1 queries and subrequests and throws a typed error before exceeding 50 of either; `db.batch` for multi-row writes; row-size guard at 2 MB; `writes_day` counter with the 95,000 stop
    - _Requirements: 27.2, 27.3, 27.5_
  - [x] 10.4 Implement the router `packages/worker/src/index.ts`
    - Routes from the design's HTTP table; schema validation of every browser value; stable error codes the Page maps to lab-voice messages; Visitor_Key as HMAC-SHA256 of the IP with `IP_SALT`; errors never include secrets or provider headers
    - _Requirements: 25.1, 28.6, 29.2, 40.1_
  - [x]* 10.5 Write Worker unit tests with `@cloudflare/vitest-plugin`
    - Query budget enforcement, write-guard cutoff at 95,000, Visitor_Key never stores the raw IP, unknown route handling
    - Written as the `worker-runtime` Vitest project (`*.runtime.test.ts`, part of `npm test`). The agent sandbox denies loopback `listen()`, so workerd could not start there; the first run is handed to the user (`npm run test:worker-runtime`, `docs/handoff.md`)
    - _Requirements: 27.3, 27.5, 28.6_

- [x] 11. Build the Fetcher and `/api/run`
  - [x] 11.1 Implement `packages/worker/src/fetcher.ts`
    - `assertCatalogUrl` as the only path to upstream `fetch`; parallel fetch with 4 s abort; User-Agent; 1 s per-host spacing and JokeAPI 120/min via `host_last_request`; 10-minute live-sample cache backed by the `fossils` table (Cache API optional on the custom domain); spacing or cache hit returns the cached sample or the labelled Fossil; Live_Card failure returns the Fossil with its original fetch time and real error; Dead_Card failure returns a failure Input_Record with the real error; falls back to the repo baseline Fossil when D1 has none
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 10.1, 10.2, 10.3, 10.4, 10.5, 10.7, 11.1, 11.2, 11.3_
  - [x] 11.2 Implement `packages/worker/src/run.ts`
    - Accept only two ids; 400 naming an unknown id with no upstream call; 400 for the same id twice; ignore any URL, host or path in the request; unguessable Run_Id from `crypto.getRandomValues`; store the run row and both Input_Records; return Input_Records with Second_Samples and Credit_Lines; write a new Fossil at most once per cache lifetime; refuse new Runs past the daily write guard; bot-check hook point (enabled in task 29.4)
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 10.6, 10.8, 25.2, 27.5_
  - [x]* 11.3 Write unit tests for `/api/run`
    - Unknown id, duplicate id, URL in body ignored, fossil fallback on timeout/invalid JSON/missing field, Dead_Card error text, cache and spacing behaviour
    - One set of cases (`packages/worker/test/cases/run-cases.ts`) runs through the real router in Node over the node:sqlite D1 adapter (`run.test.ts`) and in workerd over the local D1 (`run.runtime.test.ts`, handed to the user with the other runtime tests)
    - _Requirements: 4.3, 4.4, 9.2, 9.3, 10.5, 10.7, 11.2_

- [x] 12. Build the Media_Proxy
  - [x] 12.1 Implement `packages/worker/src/media.ts`
    - `assertMediaUrl` as the only path to image `fetch`: host in a Run entry's Allowed_Image_Hosts and exact URL present in a Trimmed_Sample the Server fetched for that Run; 403 with no upstream call otherwise; 4 s fetch; reject non-image content types and bodies over 1.5 MB, storing nothing; store bytes keyed by Run_Id and URL
    - _Requirements: 11.4, 11.5, 12.1, 12.2, 12.3, 12.4, 25.2_
  - [x]* 12.2 Write property test that no URL outside the catalog is requested
    - **Property 11: Outbound requests stay inside the catalog**
    - Covers both `/api/run` (arbitrary bodies, query strings, headers) and `/api/media` (arbitrary URLs), with a fetch spy asserting every outbound URL
    - **Validates: Requirements 11.3, 11.5, 11.1, 11.4**
  - [x]* 12.3 Write unit tests for the Media_Proxy
    - 403 cases, oversize and non-image rejection storing nothing, stored-bytes key
    - One set of cases (`packages/worker/test/cases/media-cases.ts`) runs through the real router in Node over the node:sqlite D1 adapter (`media.test.ts`, with the pure sniffing and header tests) and in workerd over the local D1 (`media.runtime.test.ts`, handed to the user with the other runtime tests)
    - _Requirements: 12.2, 12.3, 12.4_

- [x] 13. Deliver the Locked_Frame with its policy and build guards
  - [x] 13.1 Build the Locked_Frame document and `public/_headers`
    - `packages/frame/frame.html` with exactly one inline script (frame runtime + embedded Harness string) and one inline stylesheet, emitted byte-identically by the build; `_headers` serves the Frame_Policy verbatim from R15.3 on the frame path and a strict app CSP on the Page
    - `npm run csp:update` recomputes the two SHA-256 hashes into `_headers`
    - _Requirements: 15.1, 15.3, 15.4_
  - [x] 13.2 Implement `scripts/check-csp-hashes.ts` and wire it into `npm run build`
    - Fail with expected and actual hashes on drift; fail naming any token in the iframe sandbox attribute or Frame_Policy beyond those in R15.2 and R15.3
    - _Requirements: 15.5, 15.6, 15.7_
  - [x] 13.3 Implement `scripts/guard-frame-policy.ts` and create the Pre Tool Use hook
    - The script reads the tool call JSON from stdin; for writes to `public/_headers`, `packages/frame/**` or the Page's frame host it computes the resulting content and exits 2 with a reason when the change adds a sandbox token, removes or relaxes a Frame_Policy directive, adds `allow-same-origin`, removes a Harness stub or lengthens the watchdog; hash-only updates pass
    - `.kiro/hooks/guard-frame-policy.json`: trigger `PreToolUse`, matcher on the file write tools
    - Every block is logged in the evidence log
    - _Requirements: 15.3, 15.6, 15.7, 16.3, 16.4, 16.5_
  - [x]* 13.4 Write unit tests for the hash check and the policy guard
    - Drifted hash, extra sandbox token, extra policy token, `allow-same-origin` added, `connect-src` relaxed, hash-only change allowed
    - _Requirements: 15.5, 15.7_

- [x] 14. Prepare the first deploy
  - [x] 14.1 Write the deployed smoke script `tools/smoke.ts`
    - Against a base URL: Frame_Policy header served verbatim on the frame path; `/api/run` with an unknown id returns 400 naming it; `/api/gallery` and `/api/graveyard` respond; front-end bundle passes `check:secrets`
    - _Requirements: 9.2, 15.3, 29.2, 41.2_
  - [x] 14.2 Build a placeholder Page shell with Vite
    - React + Vite entry in `packages/page/src/main.tsx` that loads and embeds the Locked_Frame with the exact iframe attributes; replaced by the real UI in Phases 2 and 3
    - _Requirements: 15.2, 41.4_

- [~] 15. Checkpoint - Approve the first deploy
  - Stop and ask the user before deploying. List what will be created: the custom domain route, the D1 database, the remote migration, the `MODEL_ID` var. The user sets `OPENROUTER_API_KEY` and `IP_SALT` with `wrangler secret put` themselves, and confirms the USD 1/day cap is set on the OpenRouter key.

- [~] 16. Deploy Phase 1 and run the smoke checks
  - Run the build (catalog validation, CSP hash check, secret scan), apply migrations remotely, deploy, and run `tools/smoke.ts` against the custom domain. Log the result and commit.
  - _Requirements: 15.3, 27.4, 41.1, 41.2_

### Phase 2: Creature pipeline

- [x] 17. Build the Quota_Guard
  - [x] 17.1 Implement `packages/worker/src/quota.ts`
    - Count every model call in `quota_day`; refuse with 429 before any model call past 150/day global or 10/day per Visitor_Key; UTC_Day reset; response includes the reset time for the quota message
    - _Requirements: 22.8, 28.1, 28.2, 28.3, 28.4, 28.6_
  - [x]* 17.2 Write unit tests for the Quota_Guard
    - Both limits, repairs counted, UTC rollover, no model call on refusal
    - _Requirements: 28.1, 28.2, 28.3, 28.4_

- [x] 18. Build the Generator
  - [x] 18.1 Implement `packages/worker/src/generate.ts`
    - Quota check first; build the prompt from the build-time Creature_Codegen_Prompt and the Run's stored Trimmed_Samples (and, for repairs, the previous Attempt's Creature_Code extracted from the Server's own copy); one streamed call via the shared client; `body.tee()` with one branch returned unparsed and the other drained in `ctx.waitUntil` into `generation_text` as raw SSE keyed by Run_Id and Attempt; first-generation and repair timeouts; `request.signal` cancels the call; error categories only; credit-cap refusal mapped to the quota error
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 22.2, 25.2, 28.7, 28.8, 29.1, 29.2, 29.3_
  - [x] 18.2 Implement read-time SSE extraction in `packages/shared/sse-extract.ts`
    - Turns stored raw SSE into Generation_Text for the Page, the publish path and the Gallery viewer (design departure 3)
    - _Requirements: 13.7, 25.3_
  - [x]* 18.3 Write unit tests for the Generator and SSE extraction
    - Client stream byte-identical to upstream; stored copy complete on stream end; timeouts; disconnect cancels; error output contains no key or provider headers; extraction handles split events and `[DONE]`
    - _Requirements: 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 29.2_
  - [x] 18.4 Write the CPU budget harness for the generation path
    - Measures CPU time of the tee/accumulate path for a full 2,000-token stream and fails CI above the 10 ms budget with margin; log the measured number
    - _Requirements: 27.4_

- [x] 19. Build the Locked_Frame runtime and the Page host
  - [x] 19.1 Implement the frame runtime in `packages/frame/runtime.ts`
    - Post `ready` to the parent; accept one transferred Port and use only the Port afterwards; per Execution start a new Worker from a Blob of Harness + Creature_Code; relay `alive.fetch` over the Port; 10 s watchdog terminates and reports a timeout fault; terminate on finish; `securitypolicyviolation` listener reports directive and blocked resource type as a fault
    - _Requirements: 16.1, 16.2, 16.5, 16.7, 17.1, 17.4, 17.5, 18.2_
  - [x] 19.2 Implement a basic Renderer in `packages/frame/renderer.ts`
    - Draws all eight Block kinds with textContent only; images only from the Page-supplied data: URL with alt text; button activation sends the action over the Port (full visuals in task 27.1)
    - _Requirements: 33.2, 33.3, 33.6_
  - [x] 19.3 Implement the Page frame host in `packages/page/src/run/frame-host.ts`
    - Embed with exactly `sandbox="allow-scripts"` and `referrerpolicy="no-referrer"`; accept `ready` only from the frame's window with origin `"null"`; ignore all other messages; transfer one Port; keep the Fetch_Log; answer `fetch` with the matching sample; fetch media, scale to at most 512 px on a canvas and pass data: URLs
    - _Requirements: 12.5, 15.2, 15.6, 17.2, 17.3, 17.4, 17.5, 17.6_
  - [x]* 19.4 Write Playwright isolation tests on Chromium, WebKit and Firefox
    - Creature attempts at fetch, WebSocket, eval, setTimeout and DOM each produce a fault and no network request (interception spy); hanging creature terminated at 10 s; foreign-source and foreign-origin messages ignored; Frame_Policy present on the served frame
    - _Requirements: 15.3, 16.3, 16.4, 16.5, 17.2, 17.3_

- [~] 20. Checkpoint - Sandbox rules hold in every engine
  - Ensure all tests pass, ask the user if questions arise. If any engine cannot start the Blob worker or a test shows a leak, stop and ask the user. Never loosen the iframe attributes, Frame_Policy, Harness stubs or worker isolation without approval; the fallback is the in-character "can't wake up in this browser" message from design departure 5.

- [x] 21. Build the Run_Controller and wire the ALIVE checks in the Page
  - [x] 21.1 Implement the Run_Controller reducer in `packages/page/src/run/controller.ts`
    - Pure reducer over the design's state diagram: stages fetch, generate, parse, run, check, repair; repair on parse, format or check failure at Attempts 0 and 1; bury at Attempt 2; bury at fetch with no model call when an input is missing; bury at generate on timeout or OpenRouter error; bury at repair with "out of quota"; 300 s deadline buries with "ran out of time"; lost connection buries with "lost connection to the lab"; no effects after a terminal state except publish
    - Cut point: two repairs may become one only with the user's approval
    - _Requirements: 22.1, 22.4, 22.5, 22.6, 22.7, 22.8, 23.1, 23.2, 23.3, 40.3_
  - [x]* 21.2 Write property test for exactly one terminal state within the limit
    - **Property 12: Every Run reaches exactly one terminal state within its limit**
    - **Validates: Requirements 23.1, 23.4, 23.3**
  - [x] 21.3 Wire the Verdict_Engine in `packages/page/src/verdict/engine.ts`
    - Drives Executions through the frame host: first Execution, A-swapped and B-swapped Executions with Second_Samples, one `on` Execution per button in Block order; assembles the Result; runs shared checks 1–5 and check 6 by building and replaying the Bundle offline; runs the Parse_Check before any Execution
    - _Requirements: 18.3, 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 21.8, 21.9, 21.10_
  - [x]* 21.4 Write unit tests for the Verdict_Engine
    - Crafted Fetch_Logs, Results and faults for each check; first-failure reporting; image comparison by src
    - _Requirements: 21.3, 21.4, 21.5, 21.6, 21.7, 21.9, 21.10_

- [x] 22. Build Bundles, publishing and replay
  - [x] 22.1 Implement `packages/shared/bundle.ts`
    - Bundle schema version 1; `serialiseBundle`/`parseBundle` with canonical key order; loader rejects unknown versions
    - _Requirements: 30.1, 30.6_
  - [x]* 22.2 Write property test for the Bundle round-trip
    - **Property 9: Bundle serialise/load round-trip**
    - **Validates: Requirements 30.6**
  - [x] 22.3 Implement `packages/worker/src/publish.ts` and the abandoned-run sweep
    - Accept only Run_Id, Attempt, claimed state, Stage, check number and error type from fixed lists, and the expected Result; 409 for a claimed ALIVE without complete Generation_Text; 422 when the expected Result fails the Block_Checker; 409 on a second publish; build Bundles and Tombstones only from Server copies and the Catalog; Tombstone cause from fixed lists plus the Fetcher's real error for Stage fetch; scheduled handler marks Runs with no published state after 300 s as abandoned
    - _Requirements: 23.5, 25.2, 25.3, 25.4, 25.5, 25.6, 25.7, 25.8, 26.1, 26.2, 26.3, 26.4, 30.1_
  - [x]* 22.4 Write unit tests for publishing
    - Each rejection status; browser-sent text never stored; Dead_Card Tombstone shows the real upstream error; abandoned runs excluded
    - _Requirements: 23.5, 25.5, 25.6, 25.8, 26.3, 26.4_
  - [x] 22.5 Implement replay in `packages/page/src/run/replay.ts`
    - Load the Bundle and its image bytes only; no model, upstream or other Server request; run in the Locked_Frame; compare with the expected Result; show "failed to replay" with a gravestone badge outside the frame on mismatch or fault; button presses run `on` in a new Execution
    - _Requirements: 30.2, 30.3, 30.4, 30.5, 30.7_
  - [x]* 22.6 Write property test for replay determinism (Playwright)
    - **Property 10: Replay reproduces the expected Result**
    - Generated and seed Bundles replayed twice in the real Locked_Frame with the network blocked
    - Written as `tests/e2e/replay.prop.spec.ts` (100 generated Bundles per engine plus fixed examples; Seed_Creatures join the fixed examples with task 37), type-checked, linted and listed by `npx playwright test --list`. No browser can launch in the agent sandbox, so it has not run in a browser here; the run is handed to the user (`npm run test:e2e`, `docs/handoff.md`). In Node, `packages/page/src/run/replay.test.ts` checks the same template generator over 100 runs and replays fixed templates twice
    - **Validates: Requirements 30.4, 21.8, 16.6**

- [x] 23. Build the minimal run screen and the deployed gate script
  - [x] 23.1 Implement a minimal run screen in the Page
    - Two catalog selects and a Start button posting the ids to `/api/run`; three plain panels filled with textContent; final state and publish; replaced by the Deck and Panels in Phase 3
    - _Requirements: 31.7, 32.3_
  - [x] 23.2 Write the gate script `tools/gate/run-pairs.ts`
    - Playwright against a base URL drives the run screen for the 10 recorded Phase 0 Pairs and reports ALIVE count, failed checks and repairs; respects the quota and cost caps
    - Written as `tools/gate/run-pairs.ts` (`npm run gate -- <base URL>`) over `tools/lib/gate.ts` (screen reading, resumable results file `docs/phase2/gate-results.json`, a per-UTC-day call ledger that starts a Run only when 3 calls are left within 10 a day, stops on `out-of-quota` and `provider-credit-limit`, report) and `tools/lib/gate-driver.ts` (the Playwright driver). `tests/e2e/run-screen.spec.ts` drives the run screen through the same driver against the local Worker. The Node tests ran here; the browser half is type-checked, linted and listed by `npx playwright test --list`, and has not run in a browser here (no browser can launch in the agent sandbox; `docs/handoff.md`)
    - _Requirements: 21.2, 22.1, 37.2_

- [~] 24. Checkpoint - Phase 2 gate on the deployed build by 7 PM IST, 2 Dec
  - Deploy the Phase 2 build and run the smoke script, then the gate script against the deployed URL. Report the results to the user, who decides whether the gate passes. Ask before any spend past the daily caps. Log the result, commit, and sweep the evidence log.

### Phase 3: Lab UI

- [x] 25. Build the Deck
  - [x] 25.1 Implement `packages/page/src/deck/`
    - All fifteen cards with name, description and mood tags; Dead_Cards marked dead on the face; swipe right picks, left skips; always-present Pick and Skip buttons operable by mouse, touch and keyboard; re-picking keeps one selection and asks for a different card; after two picks show Pair_Score, reason and the Worked_Example for two Live_Cards with a Start button that posts to `/api/run`
    - Cut point: swiping may become the buttons only with the user's approval
    - _Requirements: 31.1, 31.2, 31.3, 31.4, 31.5, 31.6, 31.7_
  - [x]* 25.2 Write component tests for the Deck
    - Keyboard operation, dead marking, duplicate pick, pair-score display
    - _Requirements: 31.2, 31.4, 31.5, 31.6_

- [x] 26. Build the Panels and the ALIVE moment
  - [x] 26.1 Implement `packages/page/src/panels/`
    - Side by side at 1,024 px and wider, stacked below; active panel marked; textContent only; repair label with repair number and failed check; input sources shown as they arrive
    - _Requirements: 32.1, 32.2, 32.3, 32.4, 32.5_
  - [x] 26.2 Implement the ALIVE celebration and burial scene in `packages/page/src/verdict/`
    - At most 3 s celebration outside the frame; no flashing or movement under reduced motion; ALIVE badge listing the six checks; burial scene with the Tombstone showing Stage, failed check and full error text
    - _Requirements: 22.9, 34.1, 34.2, 34.3, 34.4, 40.4_
  - [x]* 26.3 Write component tests for Panels and the ALIVE moment
    - Repair relabel, textContent-only insertion, reduced-motion behaviour
    - _Requirements: 32.3, 32.4, 34.2_

- [~] 27. Finish the Renderer
  - [x] 27.1 Complete `packages/frame/renderer.ts` and the frame stylesheet
    - Distinct form for each of the eight Block kinds; shake and glow intensity proportional to value with 0 meaning none; static styling under reduced motion; distinct colour, type and motion for cute, ominous and absurd
    - Run `npm run csp:update` after the edit; the policy guard allows hash-only changes
    - _Requirements: 33.1, 33.4, 33.5, 33.7_
  - [~]* 27.2 Write Playwright tests for the Renderer
    - All eight kinds and three moods drawn; textContent only; images only from data: URLs; reduced-motion static styling
    - Written as `tests/e2e/renderer.spec.ts` (6 tests per engine: eight kinds with distinct computed forms in each mood, the moods' distinct colour, type and motion, hostile text in every field kept as text, images only from the supplied `data:` URLs with no request, shake and glow levels with 0 meaning none, and `emulateMedia({ reducedMotion: "reduce" })` with no animation and proportional static tilt and halo), type-checked, linted and listed by `npx playwright test --list` (111 tests). No browser can launch in the agent sandbox, so it has not run in a browser here; the run is handed to the user (`npm run test:e2e`, `docs/handoff.md` "Locked_Frame isolation in Chromium, WebKit and Firefox"). It stays `[~]` until it passes in all three engines. In Node, `packages/frame/src/node-tests/renderer-styles.test.ts` checks the same stylesheet behaviour in happy-dom
    - _Requirements: 33.1, 33.2, 33.3, 33.5, 33.7_

- [ ] 28. Build the Gallery and the Graveyard
  - [~] 28.1 Implement `/api/gallery` and `/api/graveyard` in `packages/worker/src/listings.ts`
    - Newest first, pages of at most 24; names and moods from the Bundle_Store; hidden and abandoned Runs excluded; seeds never hidden; image bytes endpoint for Bundles
    - Cut point: the shared Gallery may become Seed_Creatures plus the visitor's own creatures kept in the browser only with the user's approval
    - _Requirements: 23.5, 35.1, 35.2, 35.5, 36.1, 36.2, 37.5, 39.4_
  - [~] 28.2 Implement the Gallery and Graveyard views in `packages/page/src/gallery/` and `packages/page/src/graveyard/`
    - Gallery detail shows requirements, design, Creature_Code, Credit_Lines and each input's source and fetch time beside the replay; both views work with every upstream API and the model unreachable
    - _Requirements: 35.1, 35.3, 35.4, 36.1, 36.3_
  - [ ]* 28.3 Write Playwright tests for offline Gallery and Graveyard
    - Network to upstreams and OpenRouter blocked; list and replay still work; paging
    - _Requirements: 35.4, 35.5, 36.2, 36.3_

- [ ] 29. Build credits, reporting, messages and the bot check
  - [~] 29.1 Implement Credit_Line display in `packages/page/src/credits/`
    - Outside the frame for live Runs and replays; Open-Meteo CC BY 4.0 credit; visible sunrise-sunset.org link; fossil label with original fetch time
    - _Requirements: 38.1, 38.2, 38.3, 38.4_
  - [~] 29.2 Implement the Report_Button and `/api/report`
    - Outside the frame for Gallery creatures and finished Runs; reasons offensive, broken, other; one report per creature per Visitor_Key; hide a non-seed creature at 3 distinct Visitor_Keys
    - _Requirements: 39.1, 39.2, 39.3, 39.4_
  - [~] 29.3 Implement lab-voice messages in `packages/page/src/messages/`
    - Map every Server error code to a message saying what failed and what to do next; quota message with reset time and a Gallery link, used for 429, the OpenRouter cap and the daily write guard; all outside the frame
    - _Requirements: 27.5, 28.5, 28.8, 40.1, 40.2, 40.4_
  - [~] 29.4 Implement the bot check (Turnstile) behind a config flag
    - Worker verifies the token before creating a Run when enabled; Page shows the widget
    - Cut point: second in the cut order, only with the user's approval
    - _Requirements: 9.5_
  - [ ]* 29.5 Write tests for credits, reports and messages
    - Credit presence per entry, report dedupe and hide threshold, message mapping for every error code
    - _Requirements: 38.1, 39.3, 39.4, 40.1_

- [ ] 30. Create the Seed_Creatures
  - [~] 30.1 Write `tools/seed/` to produce and load six Seed_Creatures
    - Generate through the same pipeline as visitor Runs, keep only Runs that passed all six checks, and mark them `is_seed`; choose Pairs covering at least eight Live_Cards and all three moods with no Dog CEO images; ask the user before spending past the daily caps
    - _Requirements: 37.1, 37.2, 37.3, 37.4, 37.5_
  - [ ]* 30.2 Write a test asserting the seed constraints
    - Six Bundles, at least eight distinct Live_Cards, all three moods, no Dog CEO image Blocks, each replays to its expected Result
    - _Requirements: 37.1, 37.3, 37.4_

- [~] 31. Create the read-only sandbox reviewer agent (first to cut)
  - `.kiro/agents/sandbox-reviewer.md` (or `.json` per Kiro's agent format) with read-only tools only; it reviews changes to the frame, Harness, `_headers`, frame host and outbound URL guards against `sandbox-rules.md` and reports findings without editing
  - First item in the cut order; skip it with the user's approval if time is short
  - _Requirements: 15.6, 16.3, 17.3, 11.3_

- [~] 32. Checkpoint - Feature freeze at 11 PM IST, 3 Dec
  - Ensure all tests pass, ask the user if questions arise. After this point only fixes go in. Ask the user before starting anything on the stretch list (chaos slider, share cards, daily pair, voting, retry with another model, remix with a third API, family tree, packaging the MCP server as a Kiro power). Deploy the frozen build, run the smoke script, commit and sweep the evidence log.

### Final checks

- [ ] 33. Run the final checks
  - [~] 33.1 Run the clean-browser Playwright suite against the deployed build
    - Fresh profiles in Chromium, WebKit and Firefox: full Run from Deck to ALIVE or burial, Gallery replay, Graveyard, reduced motion, a Dead_Card Run showing the real upstream error
    - _Requirements: 22.9, 26.4, 30.2, 31.1, 34.1, 35.4_
  - [~] 33.2 Run the deployed smoke checks and the secret scan
    - `tools/smoke.ts` against the custom domain; `check:secrets` on the deployed front-end bundle; confirm no key in responses or error bodies
    - _Requirements: 15.3, 29.2, 41.2_
  - [~] 33.3 Keep the app free and online until 29 Jan 2027
    - Scheduled CI workflow running `tools/smoke.ts` daily until 29 Jan 2027 and opening an issue on failure; confirm no ads, payments or subscriptions; confirm Bundles and Tombstones are never deleted before 29 Jan 2027; finish the README with the deployed URL
    - _Requirements: 27.6, 41.2, 41.3, 43.2_
  - [~] 33.4 Write the final evidence-log entries and commit
    - _Requirements: 43.2_

- [~] 34. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster build. Task 6.4 (proving the checks can fail) is required.
- Each task references requirement clauses for traceability. Tasks for steering, hooks, the evidence log and tooling are brief deliverables, not product requirements; they cite the clauses they support.
- Property tests cover design Properties 1–13: P1–P3 in 4.2–4.4, P4–P5 in 4.6–4.7, P6–P7 in 4.10–4.11, P8 in 3.3, P9 in 22.2, P10 in 22.6, P11 in 12.2, P12 in 21.2, P13 in 6.6. The user's five key properties are P1 (symmetry), P4 (Block_Checker never throws), P12 (one terminal state), P10 (replay determinism) and P11 (no URL outside the catalog).
- Hooks: 1.5 Post Task Execution property tests; 1.6 Agent Stop lint; 3.8 catalog File Save re-test; 6.9 creature-codegen File Save seed pairs (900 s timeout); 13.3 Pre Tool Use frame-policy guard (exit 2).
- Spec adjustments made in this plan and logged by the tasks: the Parse_Check and verdict checks live in `packages/shared` so Phase 0 and the Page share them (4.13, 6.3); the `host_last_request` table and the `OPENROUTER_API_KEY` binding name are added to the design (10.2).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4"] },
    { "id": 2, "tasks": ["1.5", "1.6"] },
    { "id": 3, "tasks": ["1.7"] },
    { "id": 4, "tasks": ["2.1", "2.2", "2.3", "2.4"] },
    { "id": 5, "tasks": ["2.5"] },
    { "id": 6, "tasks": ["3.1"] },
    { "id": 7, "tasks": ["3.2", "3.4"] },
    { "id": 8, "tasks": ["3.3", "3.5"] },
    { "id": 9, "tasks": ["3.6", "3.7"] },
    { "id": 10, "tasks": ["3.8", "3.9"] },
    { "id": 11, "tasks": ["3.10"] },
    { "id": 12, "tasks": ["3.11", "4.1", "4.5", "4.9", "4.13"] },
    { "id": 13, "tasks": ["4.2", "4.3", "4.4", "4.6", "4.7", "4.10", "4.11", "4.14"] },
    { "id": 14, "tasks": ["4.8", "4.12"] },
    { "id": 15, "tasks": ["5"] },
    { "id": 16, "tasks": ["6.1", "6.3", "6.5", "6.7"] },
    { "id": 17, "tasks": ["6.2", "6.6"] },
    { "id": 18, "tasks": ["6.4"] },
    { "id": 19, "tasks": ["6.8"] },
    { "id": 20, "tasks": ["6.9"] },
    { "id": 21, "tasks": ["6.10"] },
    { "id": 22, "tasks": ["7"] },
    { "id": 23, "tasks": ["8"] },
    { "id": 24, "tasks": ["9.1", "10.1"] },
    { "id": 25, "tasks": ["9.2", "9.3", "10.2"] },
    { "id": 26, "tasks": ["10.3"] },
    { "id": 27, "tasks": ["10.4"] },
    { "id": 28, "tasks": ["10.5", "11.1"] },
    { "id": 29, "tasks": ["11.2"] },
    { "id": 30, "tasks": ["11.3", "12.1"] },
    { "id": 31, "tasks": ["12.2", "12.3", "13.1"] },
    { "id": 32, "tasks": ["13.2"] },
    { "id": 33, "tasks": ["13.3"] },
    { "id": 34, "tasks": ["13.4", "14.1", "14.2"] },
    { "id": 35, "tasks": ["15"] },
    { "id": 36, "tasks": ["16"] },
    { "id": 37, "tasks": ["17.1"] },
    { "id": 38, "tasks": ["17.2", "18.2"] },
    { "id": 39, "tasks": ["18.1"] },
    { "id": 40, "tasks": ["18.3", "18.4", "19.1"] },
    { "id": 41, "tasks": ["19.2"] },
    { "id": 42, "tasks": ["19.3"] },
    { "id": 43, "tasks": ["19.4"] },
    { "id": 44, "tasks": ["20"] },
    { "id": 45, "tasks": ["21.1", "22.1"] },
    { "id": 46, "tasks": ["21.2", "21.3", "22.2"] },
    { "id": 47, "tasks": ["21.4", "22.3"] },
    { "id": 48, "tasks": ["22.4", "22.5"] },
    { "id": 49, "tasks": ["22.6", "23.1"] },
    { "id": 50, "tasks": ["23.2"] },
    { "id": 51, "tasks": ["24"] },
    { "id": 52, "tasks": ["25.1", "26.1", "27.1"] },
    { "id": 53, "tasks": ["25.2", "26.2", "27.2", "28.1"] },
    { "id": 54, "tasks": ["26.3", "28.2", "29.1"] },
    { "id": 55, "tasks": ["28.3", "29.2"] },
    { "id": 56, "tasks": ["29.3"] },
    { "id": 57, "tasks": ["29.4"] },
    { "id": 58, "tasks": ["29.5", "30.1"] },
    { "id": 59, "tasks": ["30.2", "31"] },
    { "id": 60, "tasks": ["32"] },
    { "id": 61, "tasks": ["33.1", "33.2"] },
    { "id": 62, "tasks": ["33.3"] },
    { "id": 63, "tasks": ["33.4"] },
    { "id": 64, "tasks": ["34"] }
  ]
}
```
