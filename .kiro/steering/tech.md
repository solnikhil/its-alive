---
inclusion: always
---

# Tech: IT'S ALIVE!

Design is the source of truth: `.kiro/specs/its-alive/design.md`. Phases and gates: `#build-plan`. Sandbox rules load from `sandbox-rules.md` when frame/worker files are touched; the creature contract lives in `creature-codegen.md`.

## Stack (R41.1, R41.4)

- Static front end: React 19 + Vite 8 SPA (`packages/page`), plus one static Locked_Frame document (`packages/frame`).
- Cloudflare free plan only: static assets (with `public/_headers` for the Frame_Policy), **one** Worker, **one** D1 database. No other paid or extra services. A custom domain is required (the Cache API is a no-op on `*.workers.dev`); D1 is the source of truth for caching.
- Model: OpenRouter chat-completions, streamed; model id comes from Server config (`MODEL_ID`), never hard-coded. The chosen id is recorded in the committed `config/model.json` (`{"modelId": null}` until checkpoint 7 sets it; reader `scripts/lib/model-config.ts`); repo tools and hooks read it from there, and the Worker's `MODEL_ID` is set from it.
- Pinned toolchain (installed versions): Node 26.13.1 (`.nvmrc`, `engines >=26.13.1`, `@types/node` 26; run `nvm use`), TypeScript 6.0.3, Vite 8.4, React 19.3, Vitest 5.1, fast-check 4.11, Playwright 1.65 (`@playwright/test`), Wrangler 4.169, `@cloudflare/vitest-plugin` 1.10 (the deprecated `@cloudflare/vitest-pool-workers` is not used), ESLint 10 with typescript-eslint, acorn 8.19, `@modelcontextprotocol/sdk` 1.32.1 and `zod` 4.6.6 (tools only, exact pins).
- Node version enforcement: the nvm default alias on the build machine is 26.13.1, so new shells and Kiro hooks (which inherit the user's shell environment) get it; Homebrew's `node` is 26.13.1 too. An older Node is refused with one message naming the version and the fix: `npm install` by `engine-strict=true` in `.npmrc`; `npm test` / `test:props` by the Vitest global setup `scripts/vitest-node-guard.ts`; every `.kiro/hooks` command by a leading `npm run --silent check:node &&`; `npm run phase0` before it draws Pairs or reads the key. The floor is read from `.nvmrc` and `engines.node` (`scripts/lib/node-version.ts`), which must agree, and a test ties them to the sandbox's `SANDBOX_MIN_NODE`. A new hook command must start with `npm run --silent check:node &&`.
- Language: TypeScript everywhere, ESM (`"type": "module"`). `tsconfig.base.json` is strict with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `erasableSyntaxOnly` and `allowImportingTsExtensions`. Node scripts run as `.ts` directly via Node's type stripping, so use erasable syntax only (no enums, namespaces or parameter properties) and import with the `.ts` extension.

## Module layout

npm workspaces: `packages/shared`, `packages/frame`, `packages/page`, `packages/worker`, `tools`. Source lives under each package's `src/`.

- `packages/shared`: anything that must behave identically in two runtimes. Catalog, fossils, worked examples and build-time validation; Block_Checker (Page and Server use the same function, R20.9); Pair_Scorer; Marker_Formatter + Stream_Splitter; Trimmed_Sample builder (1,536-byte cap); Bundle schema and serialiser; creature contract; types. Pure, no platform APIs.
- `packages/frame`: Locked_Frame HTML (inline script and style only, hashed into the CSP), Harness (built to one string), Renderer.
- `packages/page`: React SPA: deck, panels, run controller, parse check, verdict engine, gallery, graveyard.
- `packages/worker`: the Server: router, run/fetcher, media proxy, generate (SSE tee), publish, quota, provenance, db, prompt, build-time prompt import. Built so far (task 10): `index.ts` (entry: `/api/*` to the router, everything else to the `ASSETS` binding; `scheduled()` runs the sweep), `env.ts` (`WorkerEnv`, the bindings of the root `wrangler.toml`), `router.ts` (`defineRoute`, `createApiRouter`, `RequestContext` with the per-request `budget`, `db`, `now` and a memoised `visitorKey()`), `routes.ts` (the design's HTTP table; each later task swaps its endpoint's `notImplemented` for its handler), `requests.ts` (one `parse*` per endpoint, `newRunId`), `validate.ts` (hand-written checks, JSON body and query readers; unknown keys are ignored, never read), `http.ts` (`ApiError`, `errorResponse`), `db.ts` (`Budget`, `budgetedFetch`, `sql()` guards, `Db` with `first`/`all`/`write`, the `writes_day` guard, one row type per table), `visitor-key.ts` (HMAC-SHA256 via Web Crypto), `sweep.ts` (stub until task 22.3). Tasks 11 and 12 added `fetcher.ts` (the Fetcher: 10-minute cache in `fossils`, atomic per-host claims in `host_last_request` for 1 s spacing and JokeAPI's 120 a minute, Fossil fallback with the real error, Dead_Card failures; `platformFetch`), `run.ts` (`createRunHandler`, the `BotCheck` slot for task 29.4), `media.ts` (`createMediaHandler`, `sniffImageType`, 1,500,000-byte cap; `platformImageFetch`), `outbound.ts` (`assertCatalogUrl`, `assertMediaUrl` and their boolean twins) and `upstream-http.ts` (polite request options with `redirect: "manual"`, `Deadline`, `readCappedBody`, `describeFetchError`). `routes.ts` exports `createRoutes(deps)` (upstream and image fetch, clock, sleep, timeout, bot check; production defaults in `ROUTES`). Only `fetcher.ts` and `media.ts` may reference the global `fetch` (`scripts/worker-global-fetch.test.ts`). The repository's baseline samples reach the Worker through `@its-alive/shared/catalog-samples` (`packages/shared/src/catalog/samples.ts`, checked against the files by `scripts/catalog-samples.test.ts`). `test/` holds test-only helpers and the worker-runtime setup. Error codes the Page maps live in `packages/shared/src/api-errors.ts` (`API_ERRORS`, append-only). The D1 schema is `migrations/0001_init.sql`, kept equal to design.md "D1 schema" by `scripts/d1-migrations.test.ts`.
- `tools`: resurrect CLI, api-morgue MCP server, Phase 0 terminal harness. Never deployed to the edge. The api-morgue server lives in `tools/mcp/`: `tools.ts` holds the four tools' logic (no MCP code; `resurrect` calls `tools/lib/retest.ts`, `score_pair` the shared Pair_Scorer and Worked_Examples), `morgue-server.ts` registers them with input and output schemas on an `McpServer` from the official MCP TypeScript SDK (`@modelcontextprotocol/sdk`, pinned with `zod` as tools devDependencies; chosen over a hand-rolled JSON-RPC loop so protocol version negotiation, error codes and input/output schema checks follow the MCP spec as it moves), and `server.ts` connects it to stdio. `.kiro/settings/mcp.json` registers it as `api-morgue`, started by `npm run --silent mcp:morgue`, with no env values or secrets.
- `scripts`: repo checks (`check-no-secrets.ts`, `lint-changed.ts`, `check-node.ts`; the CSP hash check `check-csp-hashes.ts` comes later). `scripts/hooks/` holds entry points for Kiro command hooks that need more than a one-line command (`resurrect-on-save.ts`, `seed-pairs-on-save.ts`); their logic lives in `scripts/lib/` with unit tests, and the shared hook input, path and lock code in `scripts/lib/file-hook.ts`, child processes in `scripts/lib/run-command.ts`.

## npm scripts

| Script | Does |
| --- | --- |
| `build` | runs `validate:catalog`, then `prompt:generate`, then builds every workspace that has a build script |
| `validate:catalog` | build-time catalog validation (`scripts/validate-catalog.ts` → `validateCatalog` in `packages/shared/src/catalog/validate.ts`); lists every problem by entry, Pair or file and exits 1 |
| `prompt:generate` / `prompt:check` | build-time prompt import (R42): writes / checks the committed `packages/worker/src/generated/creature-codegen.prompt.ts` from `.kiro/steering/creature-codegen.md`; exits 1 naming the file when it is missing or its body is empty. Run `prompt:generate` after editing the steering file |
| `typecheck` | `tsc` at the root and in every workspace |
| `test` | `vitest --run` over all projects, including `worker-runtime` (needs a machine that allows workerd to listen on 127.0.0.1) |
| `test:props` | `vitest --run` on `*.prop.test.ts` only (run by the PostTaskExec hook) |
| `test:worker-runtime` | only the `worker-runtime` project: `*.runtime.test.ts` inside workerd with the local D1 (migrations applied per file) and the bindings of `wrangler.toml` |
| `worker:dev` | `npm run build`, then `wrangler dev --local` on the root `wrangler.toml`: the Worker, the local D1 and the built Page at http://localhost:8787. Local secrets come from Wrangler's own local secret loading; no repo code reads `.dev.vars` or `.env` |
| `db:migrate:local` | `wrangler d1 migrations apply its-alive --local`: applies `migrations/` to the local D1 in `.wrangler/state` (git-ignored) |
| `lint` / `lint:changed` | ESLint on the repo / on files changed against HEAD (run by the Stop hook) |
| `check:secrets` | scans staged files and the built front-end bundle for OpenRouter key patterns |
| `check:node` | `scripts/check-node.ts`: silent exit 0 on Node ≥ the `.nvmrc` pin; exit 1 with the version, binary and fix on an older Node; exit 2 when `.nvmrc` and `engines.node` disagree. Every Kiro hook command runs it first |
| `with-key` | `node --env-file=.env`; the only way Node tools get the key |
| `resurrect` | Resurrect_Script: `-- <id>... \| --all \| --from-path <path>` |
| `mcp:morgue` | api-morgue MCP server on stdio (`tools/mcp/server.ts`), after `scripts/check-node.ts`; the command `.kiro/settings/mcp.json` runs. Tools: `list_apis`, `inspect_api`, `resurrect` (same re-test and report as `resurrect`), `score_pair`. Needs no secrets; stdout carries only MCP messages, so run it with `--silent` |
| `phase0` | Phase 0 CLI (`tools/phase0/run.ts`, run as `node --env-file=.env`): `-- <model-id>...` runs the model gate over the Pairs in `docs/phase0/pairs.json` (drawn and saved on first use; `--seed`, `--redraw-pairs`), checks 1–5, up to two repairs, cost cap `--cap` (default and max $1); writes `docs/phase0/report-<model>.md` and `results-<model>.json`. `-- --seed-pairs --model <id>` prints only the survivors (File Save hook). Exit 0 complete, 1 stopped or host error, 2 usage. Makes paid calls: only at checkpoint 7 with the user's approval |
| `probe:permission` | shows what `--permission` with no grants blocks on the running Node (`scripts/probe-node-permission.ts`); exits 1 if any network, file, process or worker capability is allowed |
| `hook:resurrect-on-save` | File Save hook entry: reads the hook input JSON on stdin and re-tests the saved catalog file's API |
| `hook:seed-pairs-on-save` | File Save hook entry for `creature-codegen.md` (`scripts/hooks/seed-pairs-on-save.ts`): reads the hook input JSON on stdin, regenerates the prompt module (fails with no model call on a missing file, unclosed front matter or empty body), then, if `config/model.json` names a model, runs `phase0 -- --seed-pairs --model <id> --cap 0.25` and prints the survivors. Skips while `modelId` is null, within 60 s of the last run (debounce) or while a run holds the lock. Runs without `--env-file`; only the phase0 child loads `.env`. Each run is about ten paid calls |

## Testing conventions

- Vitest projects in `vitest.config.ts`: `shared`, `frame`, `worker` (Worker modules in Node, plus `packages/worker/test/**/*.test.ts`; `*.runtime.test.ts` excluded), `worker-runtime`, `page`, `tools`, `scripts`.
- Worker handlers are tested through the real router twice, with one set of cases in `packages/worker/test/cases/` (`lab.ts` builds the router from `createRoutes` with a recording `UpstreamSpy` from `test/upstream-spy.ts` and a hand-moved `TestClock`): in the Node `worker` project over `test/node-d1.ts`, a D1Database on Node's built-in `node:sqlite` with `migrations/` applied (its own tests in `test/node-d1.test.ts` pin the D1 semantics handlers rely on: binding and type conversion, result shapes, BLOBs as byte arrays, atomic `batch`, `meta.changes`, error prefixes), and in `worker-runtime` over the real local D1. A new handler adds `test/cases/<name>-cases.ts` and both a `<name>.test.ts` and a `<name>.runtime.test.ts` that call it. Upstream answers come from the spy, built from the repository's real Fossils and real image bytes; no test reaches the network.
- `worker-runtime` runs `packages/worker/src/**/*.runtime.test.ts` inside workerd through `@cloudflare/vitest-plugin`'s `cloudflareTest()`, with the bindings of the root `wrangler.toml`. `packages/worker/test/apply-migrations.ts` applies `migrations/` (read by `readD1Migrations`) to the local D1 before each file; `test/d1.ts` clears and inspects tables directly, so seeding never counts against a `Budget`. Test-only bindings: `IP_SALT` is the obvious test value in `test/test-salt.ts`, `OPENROUTER_API_KEY` is not bound, and `ASSETS` serves `test/assets/`. Use it for anything that touches D1, the assets binding or the scheduled handler; keep pure logic in the Node `worker` project. Node router tests use `test/node-env.ts`, whose `DB` and `ASSETS` throw on any use.
- Workers-runtime limitation of the agent sandbox: it denies `listen()` on every socket (EPERM), so workerd, `wrangler dev` and `wrangler d1 migrations apply --local` cannot start there. In that sandbox run `vitest --run --project '!worker-runtime'` and hand `npm run test:worker-runtime` to the user (`docs/handoff.md`); on a normal machine `npm test` runs everything.
- Unit tests: `*.test.ts(x)`, co-located with the code. Property tests: `*.prop.test.ts`, one property per file. Browser tests: Playwright `*.spec.ts` on Chromium, WebKit and Firefox, never collected by Vitest.
- Property tests use fast-check with at least 100 runs and carry the tag comment `Feature: its-alive, Property N: <text>` plus `**Validates: Requirements X.Y**`. Implement only the numbered properties in design.md.
- No mocks or fake data to make a test pass; tests check real behaviour of the code under test.
- Every property-test counterexample goes into `docs/kiro-log.md` with the shrunk value.

## Secrets (R29)

- The OpenRouter key exists only in `.env` as `OPENROUTER_API_KEY`, in Wrangler's local secret loading for `wrangler dev`, and in production via a user-run `wrangler secret put OPENROUTER_API_KEY`. The Worker binding is `OPENROUTER_API_KEY`.
- Never open, read, print, log, copy or commit `.env`, `.dev.vars` or the key. Never put it in responses, error messages, the front-end bundle or the repo. OpenRouter errors surface as a category only, never raw provider headers.
- `IP_SALT` is a secret too. Store only `Visitor_Key = HMAC-SHA256(IP, IP_SALT)`, never the raw IP.
- On the pinned Node 26.13.1, `--permission` with no grants denies the network (TCP, Unix sockets, UDP, DNS, fetch, WebSocket) as well as the file system, child processes and workers; `npm run probe:permission` proves it. Node 24 did **not** deny the network. The Phase 0 sandbox runner refuses older Nodes and still keeps its other isolation layers; see `docs/node-permission-model.md`.

## Platform limits (Workers + D1 free plan, R27)

- **10 ms CPU** per request. Stream bytes, don't parse them: `/api/generate` tees the OpenRouter SSE and stores the raw text; text extraction happens in the browser.
- **50 D1 queries** and **50 outgoing subrequests** per invocation. `db.batch()` counts as one query. At most 100 bound parameters per query. Enforced by `Budget` in `packages/worker/src/db.ts`: reach D1 only through `Db` and upstreams only through `budgetedFetch(context.budget, ...)`; `Db.write()` costs two queries (the batch and the `writes_day` counter).
- **2 MB** max per row/BLOB: Bundles, Generation_Text and images each in rows of at most 2 MB; upstream images over 1.5 MB are refused.
- **100,000 rows written per UTC day** (account-wide, resets 00:00 UTC). At 95,000 the Server stops creating Runs and shows the quota message. 500 MB per database.
- Model quota: 150 calls/day global, 10/day per Visitor_Key, `max_tokens = 2000`, OpenRouter key capped at USD 1/day.
- Upstream politeness: User-Agent naming IT'S ALIVE! with a contact URL, 4 s timeout, at least 1 s between requests to one host, 10-minute sample cache, JokeAPI at most 120 req/min. Outbound URLs come only from the Catalog, never from client input.
- `compatibility_date` 2026-11-17 or later so `request.signal` fires on client disconnect. The Worker's config is the root `wrangler.toml` (Worker `its-alive`, D1 binding `DB` to database `its-alive`, assets binding `ASSETS`, var `MODEL_ID`, secrets `OPENROUTER_API_KEY` and `IP_SALT` by name only); `scripts/wrangler-config.test.ts` checks it with Wrangler's own reader.

## Licence constraints

- Repo is MIT. Open-Meteo's free tier is non-commercial and requires CC BY 4.0 credit: no ads, payments or subscriptions, ever.
- Museum images only from CC0/public-domain sources (Cleveland `cc0=1`, Met public-domain objects).
