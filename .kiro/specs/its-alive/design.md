# Design Document

## Overview

IT'S ALIVE! is a static React front end plus one Cloudflare Worker and one D1 database. A visitor matches two cards from a catalog of re-tested public APIs; the Worker fetches both, streams a model-written "creature" into three panels, the Page runs that creature inside a locked, network-less iframe, scores it against six ALIVE checks, and publishes the finished Run to a shared Gallery or Graveyard that replays from saved data alone.

This design settles the hard parts the requirements left to the design phase:

- The split between the Page, the Worker, and code shared by both (the Catalog, the Block_Checker, the Pair_Scorer and the Marker_Formatter/Stream_Splitter), so that one definition drives the browser, the Worker and the api-morgue MCP server (Requirements 20.9, 8.5).
- A D1 schema that holds Runs, provenance, Bundles and Tombstones within the free plan's 500 MB store, 2 MB row cap, 50 queries and 50 subrequests per invocation, and 10 ms CPU per request (Requirement 27).
- The Locked_Frame and Harness protocol: a static iframe, a Blob-built Creature_Worker, a MessageChannel Port, a 10 s execution deadline, frozen clock and seeded randomness, and the in-Page parse check (Requirements 15–19, OD-1).
- The Run as an explicit state machine with exactly one terminal state and hard time limits, plus the repair loop (Requirements 21–23).
- How the Worker tees the OpenRouter SSE stream to the client while keeping its own copy within the CPU limit (Requirement 25, OD-2), with a measurement plan and a fallback.
- The Bundle format, its versioning, and deterministic replay with no network (Requirement 30).

The design sections map to the requirement parts: Part A (morgue catalog), Part B (creature pipeline), Part C (lab UI), Part D (platform and delivery). Requirement references appear throughout as `R{n}.{c}`.

A dedicated **Departures from the requirements and brief** section near the end records every place this design must depart from, tighten, or add to the requirements, rather than changing anything silently. Readers reviewing whether the design honours the approved requirements should read that section.

### Key research findings informing the design

- **Cache API needs a custom domain.** The Workers Cache API (`caches.default`) only performs real cache operations on a Worker bound to a custom domain or route; on a plain `*.workers.dev` subdomain `cache.put`/`cache.match` are effectively no-ops ([Cloudflare Cache API docs](https://developers.cloudflare.com/workers/runtime-apis/cache), [R2 Cache API example](https://developers.cloudflare.com/r2/examples/cache-api/)). The design therefore makes upstream-politeness caching (R4.3) use D1 as the source of truth and treats the Cache API as an optional accelerator, and records a custom domain as a deployment requirement.
- **D1 free-plan hard limits** (from [D1 limits](https://developers.cloudflare.com/d1/platform/limits)): 500 MB per database, 2 MB max row/BLOB size, 50 queries per Worker invocation, 100 bound parameters per query, a `db.batch()` counts as one query against the 50-query budget, and up to six simultaneous D1 connections per invocation. These bound the schema and the per-request query plans below. Daily 100,000 rows-written / 5,000,000 rows-read caps are account-wide and reset at 00:00 UTC ([D1 free-tier rows-written](https://dev.to/signops/cloudflare-d1-free-tier-limits-what-counts-as-a-row-written-d6e)), which matches R27.5 and the UTC_Day definition (OD-8). Content rephrased for compliance with licensing restrictions.
- **Client disconnect signal.** `request.signal` fires on client disconnect and is on by default for compatibility dates of 2026-11-17 or later ([changelog](https://developers.cloudflare.com/changelog/post/2026-11-02-request-signal-default/)); the Worker uses it to cancel the OpenRouter call when the visitor leaves (R13.8).
- **Safari ignores `worker-src`.** Safari historically ignores the `worker-src` CSP directive and some mobile WebKit builds block `blob:` script execution inside a sandboxed iframe ([SO: Safari worker-src](https://stackoverflow.com/questions/67095697/safari-unable-to-create-worker-from-blob-due-to-content-security-policy-issue)). The Frame_Policy in R15.3 is kept exactly as specified (it is a valid superset), and the design adds a cross-browser verification gate (Playdwright/WebKit) plus a documented graceful-degradation path. An opaque-origin (sandboxed, no `allow-same-origin`) document can only start a worker from a `blob:` or `data:` URL, not an `https:` one ([Entrinsik WASM workers](https://docs.entrinsik.com/developer/guides/magic-apps/wasm-workers/)), which is exactly the Blob-worker approach R16.1 requires.

## Architecture

### System context

```mermaid
graph TB
  subgraph Browser["Visitor browser (app origin)"]
    Page["Page (React + Vite)"]
    Frame["Locked_Frame (static iframe, opaque origin)"]
    CW["Creature_Worker (Blob: Harness + Creature_Code)"]
    Page -- "iframe embed" --> Frame
    Frame -- "new Worker(Blob)" --> CW
    Frame <-- "MessageChannel Port" --> Page
    Frame <-- "postMessage data" --> CW
  end

  subgraph CF["Cloudflare (app origin, custom domain)"]
    Assets["Static assets + _headers (CSP)"]
    Worker["Server (one Worker, free plan)"]
    D1[("D1 database")]
    Worker --> D1
  end

  Page -->|"/api/run, /api/generate, /api/media, /api/publish, /api/report, /api/gallery, /api/graveyard"| Worker
  Assets --> Page
  Assets --> Frame
  Worker -->|"fetch with User-Agent, 4s timeout, 1s/host spacing"| Upstream["Public APIs"]
  Worker -->|"SSE chat-completions"| OpenRouter["OpenRouter"]

  subgraph Tools["Repo tooling (not deployed to the edge)"]
    Resurrect["resurrect script (Node CLI)"]
    MCP["api-morgue MCP server (Node)"]
    Phase0["Phase 0 terminal generation harness"]
  end
  Resurrect --> Upstream
  MCP --> Upstream
```

### Runtime pieces

- **Page** — React + Vite static SPA served from the app origin, outside the Locked_Frame. Owns the Deck, the streaming Panels, the Stream_Splitter, the Parse_Check, the Verdict_Engine, the Run_Controller, the Renderer host, the Gallery and the Graveyard (R15.1, R41.4).
- **Locked_Frame** — one static HTML document, byte-identical for every creature, embedded as `sandbox="allow-scripts" referrerpolicy="no-referrer"` and served with the Frame_Policy CSP header (R15.1–15.3). It starts the Creature_Worker from a Blob, holds the Renderer, and relays only data over the Port (R16.1, R17).
- **Creature_Worker** — a dedicated web worker built from `Harness source + Creature_Code`; the only place creature code runs (R16.1–16.2).
- **Server** — one Worker on the free plan behind a custom domain. Serves `/api/*`, fetches upstreams, proxies media, streams generation, and owns all provenance and publishing (Requirements 9–13, 25–28).
- **Database** — one D1 database holding Runs, Input_Records, Generation_Texts, image bytes, Bundles, Tombstones, Fossils, quota counters, reports and per-host politeness state (R27.1, R4.2).
- **Static assets + `_headers`** — the built Page and Locked_Frame plus the `_headers` file carrying the Frame_Policy, delivered through Cloudflare static assets (R15.3, R41.1).

### Repo tooling (shared code, run off the edge)

- **resurrect script** — Node CLI that re-tests one entry live and refreshes its Fossil and Second_Sample in the repo (Requirement 7).
- **api-morgue MCP server** — Node stdio MCP server exposing `list_apis`, `inspect_api`, `resurrect`, `score_pair` over the same Catalog and Pair_Scorer (Requirement 8).
- **Phase 0 terminal generation harness** — a Node CLI that drives the real generation prompt against OpenRouter for a pair and prints the three panels, used to pick the model and to produce Seed_Creatures through the same pipeline (R37.2). Out of scope as a product requirement; included here only as a module so it shares the prompt and splitter.

### Module layout

```
/
├─ packages/
│  ├─ shared/                 # imported by page, worker, mcp, scripts
│  │  ├─ catalog/
│  │  │  ├─ entries.ts        # 15 Catalog_Entries (R1, R2, R3)
│  │  │  ├─ fossils/          # <id>.fossil.json, <id>.second.json (R1.3)
│  │  │  ├─ samples.ts        # baseline Fossil/Second_Sample per Live_Card, subpath export (R1.3, R9.4, R10.5)
│  │  │  ├─ worked-examples.ts# 66 texts keyed by unordered pair (R6)
│  │  │  └─ validate.ts       # build-time catalog invariants (R1.6, R6.3)
│  │  ├─ block-checker.ts     # Block_Checker, pure, never throws (R20)
│  │  ├─ pair-score.ts        # Pair_Scorer (R5)
│  │  ├─ markers.ts           # Marker_Formatter + Stream_Splitter (R14)
│  │  ├─ trim.ts              # Trimmed_Sample builder, 1536-byte cap (R10.3–10.4)
│  │  ├─ bundle.ts            # Bundle schema + serialise/parse (R30.6)
│  │  ├─ creature-contract.ts # parse-check rules + block kinds (R19, R20)
│  │  ├─ api-errors.ts      # stable /api error codes the Page maps (R25.1, R40.1)
│  │  ├─ openrouter.ts openrouter-sse.ts openrouter-errors.ts # streamed client, SSE decoder, failure categories (R13)
│  │  ├─ sse-extract.ts       # read-time Generation_Text from a stored raw stream (R13.7, R25.3, R25.5)
│  │  ├─ testing/openrouter-stream-fixture.ts # tests only: streams in OpenRouter's documented format
│  │  └─ types.ts
│  ├─ frame/                  # Locked_Frame static document + Harness + Renderer
│  │  ├─ frame-document.ts    # the document template and reader: one inline script + one inline style only (R15.4)
│  │  ├─ frame-policy.ts      # FRAME_PATH /frame, the Frame_Policy template (R15.3), hashing, token check (R15.7)
│  │  ├─ runtime.ts frame-entry.ts frame.css # the inline script's runtime (R16.1, R16.5, R16.7, R17, R18.2) and stylesheet
│  │  ├─ harness.ts           # built to a string embedded by the frame (R16)
│  │  └─ renderer.ts          # eight blocks, three moods (data-mood), shake/glow levels 1-10 (R33)
│  ├─ page/                   # React + Vite SPA
│  │  ├─ deck/ panels/ run/ gallery/ graveyard/ verdict/ parse-check/
│  │  ├─ deck/deck-state.ts swipe.ts deck.tsx # the Deck: pure reducer and pair summary, swipe classification, the component (R31)
│  │  ├─ panels/panels.tsx    # REQUIREMENTS/DESIGN/CODE side by side from 1,024 px, active panel, repair label, input sources (R32)
│  │  ├─ verdict/alive-moment.tsx burial-scene.tsx # the ≤3 s celebration, the ALIVE badge, the Tombstone (R34, R22.9)
│  │  ├─ reduced-motion.ts lab.css # useReducedMotion (R34.2); the Page theme, system fonts only
│  │  ├─ run/frame-host.ts    # the Locked_Frame embed (R15.2) and the Port host with the Fetch_Log (R17)
│  │  ├─ run/frame-host-media.ts # /api/media images scaled to ≤512 px data: URLs (R12.5)
│  │  ├─ run/execution.ts     # DOM-free Execution types and the ExecutionDriver the engine, replay and session use
│  │  ├─ verdict/engine.ts    # the Verdict_Engine: Parse_Check first, Executions, checks 1-6 (R18.3, R21)
│  │  ├─ run/replay.ts player.ts replay-badge.tsx # replay from a Bundle, button presses, "failed to replay" (R30)
│  │  ├─ run/api.ts session.ts # Server requests mapped to error types; the Run_Controller's host (R22, R23, R40.3)
│  │  ├─ run/run-screen.tsx   # the run screen: Deck, Panels, verdict, Locked_Frame (R31.7, R32.3)
│  │  └─ main.tsx
│  └─ worker/                 # the Server
│     ├─ index.ts             # entry: /api/* to the router, the rest to ASSETS; scheduled sweep
│     ├─ router.ts routes.ts  # route table, per-request Budget/Db, error mapping
│     ├─ requests.ts validate.ts http.ts # browser-value validation, JSON errors (R25.1)
│     ├─ env.ts visitor-key.ts sweep.ts  # bindings, Visitor_Key (R28.6), sweep (R23.5)
│     ├─ run.ts fetcher.ts media.ts generate.ts publish.ts
│     ├─ outbound.ts upstream-http.ts # assertCatalogUrl/assertMediaUrl (R11), polite capped requests (R4.1, R10.2)
│     ├─ openrouter-fetch.ts  # the OpenRouter client's only platform fetch: the fixed endpoint, no redirects (R29.2)
│     ├─ quota.ts provenance.ts db.ts prompt.ts
│     └─ prompt-import.ts     # build-time steering import (R42)
├─ migrations/0001_init.sql   # D1 schema (below)
├─ tools/
│  ├─ resurrect.ts            # Resurrect_Script (R7)
│  ├─ mcp/                    # api-morgue MCP server (R8)
│  ├─ phase0/                 # terminal generation harness (R37.2)
│  ├─ gate/run-pairs.ts       # Phase 2 gate: the recorded Pairs through the deployed run screen (task 23.2)
│  ├─ lib/gate.ts gate-driver.ts # the gate's logic and its Playwright driver
│  └─ smoke.ts                # deployed smoke checks (R15.3, R29.2, R41.2)
├─ public/_headers            # Frame_Policy on /frame, app headers on /* (R15.3)
├─ scripts/build-frame.ts     # writes the frame document (R15.1, R15.4)
├─ scripts/check-csp-hashes.ts# build fails on hash drift or an extra token (R15.5, R15.7)
├─ scripts/update-csp-hashes.ts # npm run csp:update: rewrites the two hashes only (R15.4)
├─ scripts/hooks/guard-frame-policy.ts # PreToolUse guard against loosening the sandbox
├─ LICENSE  README.md         # (R43)
└─ wrangler.toml
```

`packages/shared` is the single source for anything that must behave identically in two runtimes: the Block_Checker runs in the Page and the Server (R20.9), the Pair_Scorer and Worked_Examples feed both the Deck and `score_pair` (R8.5), and the Marker_Formatter/Stream_Splitter pair gives the round-trip property (R14.6). The Harness is authored in TypeScript, built to a single string, and embedded into the frame document so its SHA-256 hash is stable (R15.4).

### Cloudflare platform configuration

- **Custom domain** required so the Cache API works and so static-asset caching is correct (research finding above). Recorded as a departure/addition, not in the original requirements.
- **`wrangler.toml`** (repository root, so every Wrangler command and the Workers-runtime tests run from the root): `compatibility_date = "2026-11-17"` or later so `request.signal` client-disconnect is on by default (R13.8); static-assets binding `ASSETS` for the built Page and frame (`packages/page/dist`, with `run_worker_first = ["/api/*"]` so only the API reaches the Worker); D1 binding `DB` to the database `its-alive` with `migrations/` as its migrations directory; `MODEL_ID` as a var (R29.3); `OPENROUTER_API_KEY` (R29.1) and `IP_SALT` (R28.6) as runtime secrets, listed by name under `[secrets] required` and never given a value in the file; a cron trigger every 5 minutes for the abandoned-run sweep (R23.5); a commented custom-domain route placeholder. The OpenRouter secret binding is named `OPENROUTER_API_KEY` to match the key's name in `.env`; earlier drafts of this design called it `OPENROUTER_KEY`.
- **`_headers`** sets the Frame_Policy on the Locked_Frame path exactly as R15.3 lists, and sets `Cross-Origin-Opener-Policy`/`Cross-Origin-Embedder-Policy` and a strict app-level CSP on the Page path. Decisions made in task 13: the frame document is `frame.html` in the assets directory, served on **`/frame`** by Cloudflare's `html_handling = "auto-trailing-slash"` (written out in `wrangler.toml`; `/frame.html` answers 307 to `/frame`), and the Page's iframe `src` is `/frame`. `public/_headers` lives at the repository root and Vite copies it into `packages/page/dist` (Vite's `publicDir` is set to it). Cloudflare applies every matching rule and joins a header two rules set with a comma, so `/*` carries the app CSP (`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self'; worker-src 'none'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`), COOP `same-origin`, COEP `require-corp`, `Cross-Origin-Resource-Policy: same-origin`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a Permissions-Policy denying camera, microphone, geolocation, payment and USB, and the `/frame` rule detaches the app CSP (`! Content-Security-Policy`) before it sets the Frame_Policy, so the frame carries exactly one CSP and keeps the other `/*` headers (COEP on the frame is required for a COEP page to embed it). The frame build bundles the runtime with Vite into one unminified IIFE and embeds the Harness as the exact string Node builds from `harness.ts`, so the inline script is byte-identical on every build; `npm run csp:update` rewrites the two hashes, `scripts/check-csp-hashes.ts` fails the build on drift or any extra token (in the policy that reaches `/frame`, or in any iframe sandbox attribute in the Page's source, read with the TypeScript parser), and a PreToolUse hook (`.kiro/hooks/guard-frame-policy.json`) blocks file writes that would loosen the policy, the embed, the Harness stubs or the watchdog. The deployed smoke script checks the served header against the served document's own hashes.

## Components and Interfaces

### Part A — Morgue catalog

#### Catalog and Catalog_Entry (R1, R2, R3)

`Catalog_Entry` is a plain record (see Data Models). The Catalog is a frozen array built into every runtime. `validate.ts` runs at build time and throws, failing the build, when any entry is missing a required field, any Live_Card lacks a Fossil or Second_Sample, any stored sample exceeds 1,536 UTF-8 bytes, or any of the 66 live pairs lacks a Worked_Example (R1.6, R1.5, R6.3). The Live/Dead sets and their fixed URLs and parameters are encoded as data exactly per R2 and R3, including the excluded APIs (R3.4) which are represented only as a test asserting their absence.

#### Pair_Scorer (R5)

Pure function `scorePair(a: Catalog_Entry, b: Catalog_Entry): { score: number; reason: string }`.

- Reads only data-type tags and mood tags (R5.1).
- Symmetric by construction: the first step sorts the two entries by id before scoring, so `(A,B)` and `(B,A)` take the same path (R5.2).
- Returns an integer clamped to `[0,100]` and never throws (R5.3); all arithmetic is on finite integers with a final `Math.max(0, Math.min(100, Math.round(x)))`.
- Scoring terms: `+` for a shared join tag (`place` or `time`), `+` for contrasting mood tags, `−` when both entries are tagged `plain-text`. This orders pairs exactly as R5.4–5.6 require, because each clause changes the score monotonically in the stated direction.
- The reason sentence names whichever term dominated (shared join tag or mood contrast) (R5.7).

#### Worked_Examples (R6)

A map keyed by the sorted id pair to one stored sentence per live pair (66 entries, OD-7). Shown on the Deck after matching and returned by `score_pair`; never added to the model prompt (OD-7).

#### Resurrect_Script (R7) and Morgue_MCP (R8)

`resurrect.ts` fetches the entry's fixed and second URLs live with a 4 s per-request limit and the polite User-Agent (R7.1, R4.1), trims to the kept fields, and replaces the repo Fossil/Second_Sample only when both fetches succeed with every field present (R7.2); otherwise it leaves files untouched and prints the real error (R7.3). It reports an alive/dead mismatch but never flips the alive flag without an explicit `--update-alive` flag (R7.4), exits non-zero with the list of valid ids for an unknown id (R7.5), and prints per-request HTTP status and timing and whether the Fossil was refreshed (R7.6).

The MCP server exposes exactly `list_apis`, `inspect_api`, `resurrect`, `score_pair` (R8.1). `resurrect` calls the same module as the CLI and returns the same report (R8.4); `score_pair` uses the shared Pair_Scorer and Worked_Examples (R8.5); unknown ids return a tool error naming the id and listing valid ids (R8.6).

### Part B — Creature pipeline (Server)

#### HTTP interface

| Endpoint | Method | Request | Response |
| --- | --- | --- | --- |
| `/api/run` | POST | `{ a: id, b: id, botToken? }` | `{ runId, inputs: [RunInput, RunInput] }` (each `{ record: Input_Record or failure, secondSample, creditLine }`) or 400 |
| `/api/generate` | POST | `{ runId, attempt: 0 }` or `{ runId, attempt: 1 \| 2, repair: { kind, check?, errorText } }` | SSE stream of model tokens, tee'd to D1; or 429 / 409 / 404 / 502 / 503 |
| `/api/media` | GET | `?runId=&url=` | image bytes or 403/error |
| `/api/publish` | POST | `{ runId, attempt, state: "alive", expectedResult }` or `{ runId, attempt, state: "buried", stage, check?, errorType }` | `{ runId, state }` or 400 / 404 / 409 / 422 |
| `/api/report` | POST | `{ creatureId, reason }` | 200 |
| `/api/gallery` | GET | `?page=` | list of ≤24 bundles |
| `/api/graveyard` | GET | `?page=` | list of ≤24 tombstones |

**/api/run (R9, R10, R11).** Accepts only two Catalog ids; rejects unknown ids (400, naming the id, no upstream call), identical ids (400), and ignores any URL/host/path in the body (R9.2, R9.3, R11.2). It fetches both fixed URLs in parallel with a 4 s abort each (R10.1–10.2), trims to kept fields, drops trailing array items until ≤1,536 bytes (R10.4), and falls back to the Fossil labelled `fossil` with the real error on any failure for a Live_Card (R10.5); a Dead_Card failure returns a failure Input_Record carrying the real upstream error (R10.7). A successful live fetch writes the new Fossil to D1 at most once per 10-minute cache lifetime (R10.6, OD-10). The exact Trimmed_Samples returned are the ones reused for the prompt (R10.8). Where the bot check is enabled it must pass first (R9.5).

The response is `RunResponse` in `packages/shared/src/types.ts`: the Run_Id and, for A then B, a `RunInput` holding the `record` (a `live` or `fossil` Input_Record, or a `failed` outcome with `attemptedAt` and the real error for a Dead_Card), the entry's `secondSample` (null for a Dead_Card, which has none) and its `creditLine` (R9.4). A sample served from the 10-minute cache is labelled `live` with its original fetch time (R4.3); the Fossil is the newer of the D1 `fossils` row and the repository baseline (`@its-alive/shared/catalog-samples`). When a Live_Card's host is inside its 1 s spacing or JokeAPI's minute is full, the Live_Card gets its Fossil with no error text (R4.4). A Dead_Card has no Fossil and must make a real request (R3.2), so it waits out the spacing (up to two 1 s waits) and reports the busy host as its error only if the host stays busy. The handler stores the Run row, both Input_Records and any new Fossils in one batch.

**Outbound restriction (R11).** The Fetcher builds its request URL only from catalog fields, never from client input (R11.1–11.3). A single `assertCatalogUrl(url, run)` guard is the only path to `fetch` for upstreams, and `assertMediaUrl(url, run)` the only path for media; both are pure predicates reused in property tests (R11.4–11.5). Both live in `packages/worker/src/outbound.ts` and count an entry only when it is the Catalog's own frozen record for its id. Neither the Fetcher nor the Media_Proxy follows redirects (`redirect: "manual"`): a redirect would be a request to a URL no guard checked, so a 3xx answer is a failure with its real status. `fetcher.ts` and `media.ts` are the only Worker modules that reach the global `fetch` (checked by `scripts/worker-global-fetch.test.ts` with the TypeScript checker); every other module takes an injected, budgeted fetch.

**Media_Proxy (R12).** Serves an image only when its exact URL appears in a Trimmed_Sample fetched for that Run and its host is allow-listed (R12/ R11.4); 4 s fetch, reject non-image or >1.5 MB (403/error, store nothing) (R12.2–12.3). Returned bytes are stored keyed by `(runId, url)` (R12.4); the Page scales to ≤512 px on a canvas and passes the frame a `data:` URL (R12.5). In detail: the samples are the Run's stored `input_records`, so a Second_Sample's URL does not qualify; an unknown or abandoned Run is 403 `media-forbidden`; 1.5 MB is 1,500,000 bytes, enforced from `Content-Length` and by counting streamed bytes; the upstream `Content-Type` must be `image/*` and the bytes must be a JPEG, PNG, GIF, WebP or AVIF by their signature (SVG is refused because it can carry script); refusals are 502 `media-unavailable` with a fixed reason word (`upstream-status`, `not-an-image`, `too-large`, `timeout`, `network`), never upstream text. A stored image is served on repeat with no upstream request, with the type its bytes show, `nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`.

**/api/publish (R25, R26, R30.1, R23.5; `packages/worker/src/publish.ts`, task 22.3).**

- *Request.* `PublishRequest` in `packages/shared/src/types.ts`. ALIVE is `{ runId, attempt, state: "alive", expectedResult }`. Buried is `{ runId, attempt, state: "buried", stage, check?, errorType }`. `errorType` is required and must be a failure of that Stage (`STAGE_ERROR_TYPES` in `creature-contract.ts`, plus the run-wide `ran-out-of-time` and `lost-connection`); otherwise the answer is 400 on field `errorType` with reason `is not a failure of stage "X"`. `check` (1-6) is required exactly when the error type names a check (`errorTypeNamesCheck`). Every other field is dropped, and an `expectedResult` sent with a burial is ignored (R25.4).
- *Order.* (1) Read the Run with its Input_Records and its latest Attempt number in 1 query. An unknown or abandoned Run, or one 300 s or more past its creation (`isExpired`, even before the sweep runs), is 404 `run-not-found`. A Run already ALIVE, Buried or published is 409 `already-published`. (2) Check the claim against the Server's records, answering 409 `claim-mismatch` with one of these reasons: `inputs-missing` (an input is missing but the claim is not a fetch burial), `inputs-present` (a fetch burial while both inputs are stored), `later-attempt` (the Server holds a later Attempt than the one claimed) or `attempt-not-made`. (3) Read the one stored copy the claim implies (1 query). For a burial that copy is `neededCopy`: fetch needs no copy and requires Attempt 0; generate needs none at Attempt 0 and copy n-1 at Attempt n; repair is impossible at Attempt 0 and needs copy n-1 at Attempt n; parse, run and check need copy n. A burial's copy only has to have been made: a copy still in progress is accepted, but a missing copy or a failed stream is `attempt-not-made`. (4) ALIVE: the copy is extracted with `sse-extract.ts`, split by the Stream_Splitter and parsed by the shared Parse_Check (`@its-alive/shared/parse-check`, the function the Page runs). If any step fails, the answer is 409 `no-generation-text` with reason `missing`, `in-progress`, `failed`, `format` or `parse` (R25.5). Then `checkExpectedResult` runs the Block_Checker on each list against the stored samples and requires the base view plus exactly one list per button; a rejection is 422 `invalid-result` `{ field, reason }` naming the path and the rule (R25.6). (5) Write the Bundle or Tombstone and mark the Run in one batch (2 queries). The row is inserted with `INSERT ... SELECT ... WHERE EXISTS (the Run is still open, unpublished and inside its limit)`, and the Run is updated with the same condition. If the UPDATE changes no row, one more read names the cause: 409 `already-published`, or 404 when the Run expired in the meantime. Of two concurrent publishes, exactly one lands (R25.8).
- *What is stored.* A Bundle's name and mood are the stored source's own `meta` literal. Its code, requirements and design text come from the same copy. Its inputs are the stored Input_Records, its Second_Samples and Credit_Lines come from the Catalog, and its `images` list the stored images that an image Block in `expectedResult` shows (`bytesKey` = the URL; the bytes stay in `images`, keyed by `(runId, url)`). A Tombstone stores the Stage, the check name (`ALIVE_CHECK_NAMES`), the error type, and `creature_name` from the implied copy when it parses. Stage fetch also stores `fetch_error_text`, one line `<Catalog name>: <the Fetcher's recorded error>` per failed side (R26.3, R26.4). No browser-sent text is stored (R25.3).
- *Response.* 200 `PublishResponse` `{ runId, state }`.
- *Budget.* At most 6 D1 queries: 1 Run read, 1 copy read, 1 image read (only when a Block shows an image), the batch plus its write counter (2), and 1 to name a lost race. There are no subrequests and exactly one extraction and Parse_Check. Measured: 4 queries for an ALIVE publish without images and 3 for a fetch burial. The shared Parse_Check brings acorn into the Worker; the dry-run bundle is 421.90 KiB (106.02 KiB gzip), well inside the free plan's 3 MiB.

**Abandoned Runs (R23.5, OD-4; `packages/worker/src/sweep.ts`).** The scheduled handler (cron every 5 minutes) runs one `UPDATE runs SET state = 'abandoned' WHERE created_at <= now - 300000 AND state = 'open' AND published = 0` and reports how many Runs it marked. An abandoned Run is unknown to `/api/generate`, `/api/media` and `/api/publish`. Publish applies the same limit through `isExpired` (`now - created_at >= 300000`) and in its write condition, so a Run past its limit never waits for the next sweep to be excluded.

#### Generator and the OpenRouter stream tee (R13, OD-2)

`/api/generate` makes exactly one streamed chat-completions call per Attempt with low reasoning effort and `max_tokens = 2000` (R13.2, R28.7), using the configured model id (R13.3). The Worker **passes the raw model stream to the Page without parsing it** (R13.4) while keeping its own copy (R25.2):

```mermaid
sequenceDiagram
  participant Page
  participant Worker
  participant OR as OpenRouter
  participant D1
  Page->>Worker: POST /api/generate {runId, attempt}
  Worker->>OR: POST chat/completions (stream)
  OR-->>Worker: SSE chunks
  Worker->>Worker: body.tee() -> clientSide, copySide
  Worker-->>Page: clientSide (unparsed SSE)
  Worker->>D1: ctx.waitUntil(drain copySide -> raw SSE text)
  Note over Worker,D1: on stream end, store raw Generation_Text<br/>keyed by (runId, attempt)
```

- The Worker calls `response.body.tee()` and returns one branch to the Page unchanged; the other branch is drained inside `ctx.waitUntil(...)` into an accumulated string and written to `generation_text` keyed by `(runId, attempt)` when the stream ends (R13.7, R25.2, OD-2).
- **CPU budget (the OD-2 risk).** Teeing and streaming bytes is I/O, not CPU; the only CPU cost is concatenating chunks and one D1 write. We store the **raw SSE text**, not extracted plain text, so the Worker does no per-token parsing on the hot path (OD-2's recommended fallback). Plain-text extraction (stripping SSE framing to get the Generation_Text the viewer reads) is deferred to read time: the Gallery viewer and the publish-time Block_Checker extract text from the stored raw stream. This keeps `/api/generate` well under the 10 ms CPU limit (R27.4).
- **Measurement plan.** A worker-local timing harness records `performance.now()` CPU deltas for the tee/accumulate path across the largest expected `max_tokens=2000` stream, asserted in CI against a 10 ms budget with margin. If extraction ever must happen in the Worker, the fallback is to store only the raw stream and extract entirely in the viewer's browser (OD-2), which this design already does.
- Timeouts: first generation fails at 45 s total or 10 s idle; repair at 30 s total or 10 s idle (R13.5–13.6). Client disconnect cancels the OpenRouter call via `request.signal` (R13.8). OpenRouter errors/credit limits end the Attempt with a category only, never leaking the key or raw provider headers (R13.9). The prompt instructs EARS-style creature requirements (R13.10).

**Contract and decisions (tasks 17–18).**

- *Request.* `{ runId, attempt: 0 }` for a first generation. A repair is `{ runId, attempt: 1 | 2, repair: { kind: "format" | "parse" | "check", check?: 1–6, errorText } }`: the failed check from fixed lists and the reported error text (accepted up to 8,000 characters, cut to 2,000 for the prompt, R22.2). The previous Attempt's code is never taken from the browser; the Server reads its own copy. The body cap is 64 KiB.
- *Order.* The handler reads `MODEL_ID` and the `OPENROUTER_API_KEY` secret (503 `model-not-configured`, reason `model-id` or `api-key`), computes the Visitor_Key, reads the Run with both Input_Records in one query (404 `run-not-found` for an unknown or abandoned Run, 409 `run-closed` once it is ALIVE, buried or published, 409 `inputs-missing` when A or B has no Input_Record, R22.6), and for a repair reads the previous Attempt's stored stream and extracts its Creature_Code with `sse-extract.ts` and the Stream_Splitter (409 `previous-attempt-unfinished`, reason `missing`, `in-progress` or `failed`: a generation failure buries the Run, R22.7). It then builds the prompt, claims the call with the Quota_Guard and calls OpenRouter. The claim is the last step before the call, so a refusal happens before any model call (R28.4) and a request that fails earlier is never counted.
- *Response.* 200 `text/event-stream; charset=utf-8` with OpenRouter's bytes unchanged and no upstream header copied. When the shared client ends a stream early (deadline, disconnect, broken stream) it appends one `event: its-alive-error` event with `{kind, message}`; a provider error mid-stream arrives as OpenRouter's own error chunk. The Page reads the body with the shared `decodeOpenRouterStream` and feeds text deltas to the Stream_Splitter; the terminal event carries the failure category. A failure before the stream starts is a JSON API error: 502 `generation-failed` with the failure kind as `reason`, or, for OpenRouter's credit or key-limit refusal, 429 `quota-exceeded` reason `credit-limit` (R28.8). The Attempt's copy then holds the guard event.
- *The copy.* The Quota_Guard's claim inserts the Attempt's `generation_text` row holding a per-request claim marker (an SSE comment, `: its-alive-claim <128 random bits>`), and the drain writes the whole raw stream over it with `UPDATE ... WHERE raw_sse = <marker>`. A row still holding a marker is an Attempt in progress; its text is not complete, so publish (R25.5) and repair refuse it. A copy that would pass the 2,000,000-byte row limit keeps its first 1,983,616 bytes and ends with a guard event (R27.2).
- *Outbound.* `packages/worker/src/openrouter-fetch.ts` is the OpenRouter client's only path to the global `fetch`: `assertOpenRouterUrl` passes only `https://openrouter.ai/api/v1/chat/completions` and the request is sent with `redirect: "manual"`, so a redirect cannot carry the Authorization header elsewhere. Tests pass a fake OpenRouter through `createRoutes({ openRouterFetch })`, and shorter deadlines through `generationDeadlines`; both are code parameters that the production route table never sets. No configuration value or binding changes the endpoint. The key is never sent anywhere but that header, so nothing that produces the stream can know it, and the pass-through stream needs no scrubbing; error bodies are cleaned by the shared client before they become a category.
- *CPU (measured, task 18.4).* The first measurement of the tee/accumulate path on a 2,000-token stream (2,004 chunks, 604,744 bytes) was 6.19 ms median in Node: the idle detector visited every byte in JavaScript (2.8 ms) and the row-size guard counted UTF-8 in a loop (1.2 ms). The detector now decides each chunk from its first and last lines, and long strings are measured with `TextEncoder`; the path is 2.0 ms median (4.7 ms cold). A repair also decodes the previous Attempt's stored stream (2,000 `JSON.parse` calls, 2.1 ms), 4.1 ms in total. `npm run test:cpu` fails at 5 ms for a first generation and 7.5 ms for a repair. workerd exposes no CPU clock, so the deployed number is read from Cloudflare's per-invocation CPU time after the first deploy.

#### Stream_Splitter and Marker_Formatter (R14)

In `packages/shared/markers.ts`:

- `Marker_Formatter(req, design, code) -> string` joins the three sections with each of `@@REQUIREMENTS@@`, `@@DESIGN@@`, `@@CODE@@`, `@@END@@` alone on its own line (R14.5).
- `Stream_Splitter` is a stateful incremental parser fed arbitrary chunks. It buffers across chunk boundaries so a marker split across chunks is still recognised, recognises a marker only when alone on its line, omits marker lines from panel text, and reports a `format` failure naming the first missing/out-of-order marker (R14.1–14.4, OD-12). It yields the same three sections regardless of how the text is chunked (R14.7), and round-trips with the Formatter for marker-free sections (R14.6).

#### Parse_Check and creature contract (R18.3–18.4, R19)

The Page parses Creature_Code with **acorn** before any Execution (OD-1). Acorn is chosen because it is a small, standards-tracking, dependency-free JavaScript parser that produces a standard ESTree AST with exact line/column error positions (feeding the repair prompt per R18.4), runs in the browser, and does not execute the code — unlike relying on the worker's `onerror`, which WebKit collapses to "Script error." (OD-1). The check accepts only the four top-level declarations `const meta`, `async function setup(alive)`, `function view(state)`, `function on(action, state)` and nothing else (R19.1–19.2), with `setup` the only top-level async function (R19.4), and `meta` an object literal with a string `name` and `mood ∈ {cute, ominous, absurd}` (R19.3). Rejections carry the broken rule or the parser's message, line and column (R19.5, R18.4).

#### Block_Checker (R20)

Pure `checkBlocks(value, run): { ok: true } | { ok: false; path: string }` in shared code, identical in Page and Server (R20.9). Validates: array of 3–8 blocks (R20.1); first block is the only title (R20.2); at least one button and one Result_Block (R20.3); per-kind fields (R20.4); optional `shake`/`glow` a number in `[0,1]` (R20.5); rejects `undefined`/`null`/`NaN`/`±Infinity`/object/array where a string or number is required (R20.6); image `src` must equal a URL string present in one of the Run's Trimmed_Samples (R20.7). It returns an acceptance or a first-invalid-path rejection and never throws for any JavaScript value (R20.8).

#### Verdict_Engine and the six ALIVE checks (R21, R24.4)

The Verdict_Engine decides every verdict in the Page from the Page's own Fetch_Log, Block_Checker results and fault reports, ignoring any creature-produced verdict (R21.1). A Run is ALIVE only when checks 1–6 all pass for the same Creature_Code (R21.2). Checks, in order, stopping at the first failure (R21.9):

1. **Both inputs read** — first Execution's Fetch_Log has exactly one request for A and one for B (R21.3).
2. **Shows something real** — every Block list in the Result passes the Block_Checker (R21.4).
3. **Both inputs matter** — an Execution with A's Second_Sample swapped in differs from the first Execution's Result, and likewise for B (R21.5). This is why the Harness freezes clock and randomness (R16.6): otherwise this diff would be noisy.
4. **Button does something** — triggering each button's action changes at least one other Block (R21.6, OD-11).
5. **No faults** — no Execution reports an error, rejection, policy violation or timeout, and each finishes within 10 s (R21.7).
6. **Replays** — building then replaying the Bundle with no network yields a Result equal to the live Result (R21.8).

Block comparison compares image Blocks by `src` URL, not by `data:` URL (R21.10). There is no extra "real combination" check; the prompt alone pushes for it (R24.4, OD-3).

**Verdict_Engine contract (tasks 21.3 and 21.4; `packages/page/src/verdict/engine.ts`).**

- *Parse first.* `checkCreature(code)` runs the shared Parse_Check and is the only source of a `CheckedCreature`. The engine records every value it made in a WeakSet, and `runExecutions` throws `EngineInputError` for anything else, so no Creature_Code reaches the frame unchecked (R18.3).
- *Executions.* `runExecutions(driver, creature, facts, { signal })` runs, one at a time through one `ExecutionDriver` (the frame host allows one Execution at a time): the first Execution (setup, then view), the A-swapped and B-swapped Executions with the Second_Samples, then one `on` Execution per button in Block order. It stops at the first Execution that fails check 5. It returns an `AttemptRun` (the creature, the samples, the first input, the setup state and the logged Executions), a `FrameUnavailable` (the frame, not the creature, could not run an Execution) or `Halted`.
- *Judgement.* `judgeAttempt(driver, run, facts, text, { signal })` runs the shared checks 1-5 on the logged Executions. Check 6 builds the live Bundle (`buildLiveBundle`, the shared bundle code), serialises it and loads it back with the shared loader, then replays it from the Bundle alone (`replayBundleExecutions` in `run/replay.ts`) and compares with the shared `compareReplay`, the same comparison the Gallery replay uses. A Bundle that cannot be built fails check 6 as a replay that could not run. The verdict comes from the shared `decideVerdict`, so checks run in order and the first failure is reported (R21.9).
- *Frame errors are never verdicts.* A `FrameUnavailable` or `Halted` from either step is returned beside the verdict types, never as a check failure, so a browser that cannot run the Locked_Frame never buries a creature (design departure 5).
- *One call for tools.* `evaluateAttempt(driver, code, facts, text)` composes the three steps and returns a `stage` union: `parse`, `check` (with the verdict, the expected Result and the Bundle), `frame-error` or `halted`. The e2e Property 10 spec uses it to make its Bundles in Node.

#### Run_Controller state machine (R22, R23)

```mermaid
stateDiagram-v2
  [*] --> fetch
  fetch --> generate: both inputs present
  fetch --> buried: missing A or B input (R22.6)
  generate --> parse: stream ok
  generate --> buried: gen timeout / OpenRouter error (R22.7, OD-12)
  parse --> run: parse+format ok
  parse --> repair: parse/format fail, attempt<2 (R22.1)
  parse --> buried: parse/format fail, attempt==2 (R22.5)
  run --> check
  check --> alive: checks 1-6 pass (R21.2)
  check --> repair: check fail, attempt<2 (R22.1)
  check --> buried: check fail, attempt==2 (R22.5)
  repair --> generate: quota ok
  repair --> buried: quota refused (R22.8) / gen error
  alive --> [*]
  buried --> [*]
```

Every Run ends in exactly one terminal state, ALIVE or Buried (R23.1). A global 300 s deadline buries the Run at its current Stage with "ran out of time" (R23.2); the Server marks a Run with no published final state after 300 s as abandoned and hides it (R23.5, OD-4). After a terminal state the Controller makes no further Executions, model calls or Server requests except publishing (R23.3). Repairs reuse the same Parse_Check and ALIVE checks (R22.4) and build the repair prompt from stored Trimmed_Samples, the Block list, the previous Attempt's Creature_Code from the Server's own copy, the failed check name and the error text truncated to 2,000 chars (R22.2). A fetch failure buries at `fetch` with no model call (R22.6); a quota-refused repair buries at `repair` with "out of quota" (R22.8, OD-8).

**Contract and decisions (task 21.1; `packages/page/src/run/controller.ts`).**

- *Shape.* The controller is a pure reducer, `reduce(state, event) -> { state, effects }` (and `reduceAll` for a list of events). It holds no clock, network or frame. The host carries out each effect and reports what it observed as an event.
- *Events.* `start`, `runCreated { runId, missing[] }`, `runRefused`, `generationStarted`, `generationRefused`, `generated`, `generationFailed`, `parsed`, `parseFailed`, `executed`, `checked { expectedResult }`, `checkFailed { check, errorType, errorText }`, `tick`, `connectionLost` and `publishSettled { outcome }`. Each event carries the host's clock as `at`.
- *Effects.* `createRun`, `armDeadline { at }`, `generate { request: GenerateRequestBody }`, `parse`, `execute`, `check`, `halt` and `publish { request: PublishRequest }`.
- *States.* `idle`, then active (with the Stage and Attempt), then `alive` or `buried`. A terminal state records its publish status: `none` when no Run_Id exists, otherwise `sending`, `published`, `refused` or `failed`.
- *Deadline.* The deadline is `start.at + 300000`. It is checked before every event, so any event at or past it buries the Run at its current Stage with `ran-out-of-time`, dated at the deadline. `armDeadline` asks the host for a `tick` at that time.
- *Repair.* The repair Stage is the wait for the Quota_Guard's answer. Entering it moves to the next Attempt and emits its `generate` request in the same step, with the failure's error text cut to 2,000 characters (the full text stays in state). `generationStarted` moves repair to generate; `generationRefused` buries at repair.
- *Terminal step.* The terminal transition emits `halt`, then one `publish` when a Run_Id exists. After that the state never changes again except to record `publishSettled`.
- *Robustness.* An event for another Attempt or Stage is stale and is ignored with no effects. A fitting event whose cause is outside its Stage's `STAGE_ERROR_TYPES` is a host bug and throws `ControllerInputError`.

**Run session and the minimal run screen (task 23.1; `packages/page/src/run/session.ts`, `api.ts`, `run-screen.tsx`).**

- *The host.* `createRunSession({ fetch, frame, media, clock })` holds the controller's state, carries out each effect and reports what it observed as an event with the clock's time. `generate` decodes the SSE body with the shared `decodeOpenRouterStream` and feeds its text to the shared `StreamSplitter`, whose events fill the three panels. `parse`, `execute` and `check` call the Verdict_Engine. `halt` aborts every request, stream and Execution. After ALIVE the creature is drawn with its Media_Proxy images and its buttons run `on` in new Executions (`run/player.ts`).
- *Server answers to error types (`api.ts`).* `/api/run`: `write-limit-reached` is `out-of-quota`, any other refusal `fetch-failed`. `/api/generate` before any stream: `quota-exceeded` is `out-of-quota`, or `provider-credit-limit` when its reason is `credit-limit`; `generation-failed` maps its reason through `errorTypeForFailure`; any other refusal is `provider-error`. No answer at all is `connectionLost` (R40.3). `/api/publish`: a 4xx is `refused` with the Server's words, a 5xx or no answer `failed`.
- *A frame error ends the session.* The screen says `CANNOT_WAKE_UP` outside the frame, the deadline is cleared and nothing is published. The Server's sweep marks the Run abandoned after 300 s (R23.5).
- *What the snapshot shows.* The controller state, the three panels (with the active panel and the repair label "Repair N: <check name | format | parse check>", R32.4), each input's source, time and Credit_Line, every repair asked for (Attempt, kind, failed check), the frame status, the player and the publish text.
- *The screen.* The Deck and its Start (task 25; the two Catalog selects of task 23.1 are gone), the Panels written with `textContent` only (R32.3) and the input sources (task 26.1), the status, repairs, the celebration and ALIVE badge or the burial scene with the Tombstone (Stage, failed check, full error text, R22.9; task 26.2) and the publish outcome, all outside the frame. The test ids are listed in tech.md; the gate script and `tests/e2e/run-screen.spec.ts` read them, and the gate driver picks cards through the Deck (Skip until the card is on top, then Pick).

### Locked_Frame, Harness and the Port protocol (R15–R18)

**Frame delivery (R15).** One static document served from the app origin, embedded with exactly `sandbox="allow-scripts"` and `referrerpolicy="no-referrer"` (R15.1–15.2), carrying the Frame_Policy header verbatim from R15.3 via `_headers` (R15.3). `scripts/check-csp-hashes.ts` computes the SHA-256 of the frame's inline script and inline stylesheet and fails the build if they differ from the hashes in `_headers` (R15.4–15.5) or if either the sandbox attribute or the policy contains any token beyond those listed (R15.7).

**Creature_Worker isolation (R16).** On each Execution the frame builds `new Worker(URL.createObjectURL(new Blob([harnessSource + creatureCode])))` (R16.1); creature code runs only there (R16.2). The Harness shadows `fetch`, `XMLHttpRequest`, `importScripts`, dynamic `import`, `WebSocket`, `EventSource`, nested `Worker`, `setTimeout`, `setInterval`, `eval`, `Function`, and any DOM global with stubs that report a fault instead of acting (R16.3–16.4). The CSP `connect-src 'none'` and `worker-src blob:` are the backstop; the stubs make the fault legible. A 10 s watchdog in the frame terminates the worker and reports a timeout fault (R16.5); the frame terminates the worker when an Execution finishes (R16.7).

**Frozen clock and seeded randomness (R16.6).** Before loading creature code the Harness overwrites `Math.random` with a seeded PRNG (a small xorshift seeded by a fixed constant) and `Date.now`/`new Date()` with a fixed instant, and freezes the overrides. Every Execution and every replay therefore sees identical time and randomness, which is what makes check 3 (both inputs matter) and check 6 (replays) deterministic (R21.5, R21.8, R30.4).

**Port protocol (R17).** On load the frame posts `ready` to its parent (R17.1). The Page accepts the `ready` only when its source is the frame's own window and its origin is `"null"`, then transfers one `MessagePort` with the window message `port` (R17.2); any other window message is ignored (R17.3). The frame accepts the first `port` message from its parent window, from the parent's origin, carrying exactly one port, and then stops listening to window messages; the Page stops listening after its transfer. All later traffic is Port-only (R17.4). The types, limits and validators are `packages/shared/src/frame-protocol.ts` (`@its-alive/shared/frame-protocol`); each side validates every message it receives (`parsePageMessage` in the frame, `parseFrameMessage` in the Page). Message types over the Port:

| Direction | type | payload |
| --- | --- | --- |
| Page→Frame | `init` | `{ creatureCode }`: the Creature_Code only; the frame prepends its own build-time Harness |
| Page→Frame | `exec` | `{ execId, mode: "setup" }`, `{ execId, mode: "on", action, state }` or `{ execId, mode: "view", state }` |
| Frame→Page | `fetch` | `{ execId, requestId, slot: "A"|"B" }` (creature called `alive.fetch`) |
| Page→Frame | `fetchResult` | `{ execId, requestId, slot, sample }`: the matching Trimmed_Sample, sent after the Fetch_Log entry |
| Frame→Page | `result` | `{ execId, mode, blocks, state }` |
| Frame→Page | `fault` | `{ execId \| null, kind, errorName, message≤2000, fn }`; `execId` null for a CSP violation outside an Execution |
| Frame→Page | `frameError` | `{ execId \| null, reason, message }`: the frame, not the creature, could not run the Execution (`worker-unavailable`, `harness-error`, `protocol`, `busy`, `no-creature`); never a pass |
| Page→Frame | `render` | `{ blocks, images, mood }`: Block_Checker-approved blocks, Block src → scaled image `data:` URL, and the creature's mood (one of `cute`, `ominous`, `absurd`) from the Page's Parse_Check of `meta` in a live Run or from the Bundle in a replay, so the Renderer can draw the mood (R33.7); a render with any other mood is refused as a protocol error |
| Frame→Page | `action` | `{ action }`: a rendered button was activated (R33.6) |

When a creature calls `alive.fetch("A"|"B")` the frame forwards a `fetch` request; the Page records it in the Fetch_Log before answering with the matching sample (R17.5). `init` carries no samples, so every sample the frame ever holds arrived in a `fetchResult` the Fetch_Log saw. The Page hands over every sample and image `data:` URL the creature needs so the frame needs no network (R17.6, R12.5): samples through `fetchResult`, images through `render`, after the Page fetched them from `/api/media` and scaled them on a canvas to at most 512 px on the longer side (`packages/page/src/run/frame-host-media.ts`). `execId` ties each message to one Execution, and both sides drop messages that name another. The Page's frame host (`createFrameHost` in `packages/page/src/run/frame-host.ts`) resolves each Execution as `ran` (an `ExecutionRecord` built from its own Fetch_Log, the reported fault and its own clock, plus the state) or `frame-error`; it adds a backstop of the watchdog plus 2 s for a frame that stops answering, which never replaces the frame's 10 s watchdog.

**Errors as data (R18).** The Harness catches thrown errors and unhandled rejections inside the worker and sends the Page the error type, message and running function name (R18.1); the frame reports CSP violations as faults with the violated directive and blocked resource type (R18.2); a violation inside a Creature_Worker fires on the worker's global, which the frame's document never sees, so the Harness listens there too (captured before creature code, which cannot reach, remove or pre-empt the listener) and reports a `policy-violation` fault with the same message (`POLICY_DIRECTIVE_RESOURCES` in `harness-protocol.ts` is the one directive table both use). A dynamic `import()` is syntax that no stub reaches, so a creature that catches the Frame_Policy's refusal still fails check 5 this way; the Phase 0 Node child, which has no such event, reports `import()` as `forbidden-api` itself; every reported message is capped at 2,000 chars (R18.5). Parse errors are caught in the Page by the Parse_Check before any Execution (R18.3).

### Part C — Lab UI

- **Deck (R31)** shows all fifteen cards with name, description and mood; Dead_Cards are marked dead on the face (R31.1–31.2, OD-14); swipe right/left maps to Pick/Skip with always-present buttons operable by mouse, touch and keyboard (R31.3–31.4, OD-15); after two different picks it shows the Pair_Score, reason and (for two live cards) the Worked_Example with a Start button (R31.5); re-picking keeps one selection and asks for a different second card (R31.6); Start posts the two ids to `/api/run` (R31.7). As built (task 25): one card is on top and the deck goes round in Catalog order; Pick, a swipe right or the Right arrow on the focused card picks it, Skip, a swipe left or the Left arrow skips it, and either way the next card comes up; a third pick replaces card B and "Put both back" clears both (`deck-state.ts`). A drag commits at 96 px sideways or 30% of the card's width when that is less, and only when it is more sideways than vertical (`swipe.ts`); while dragging, the card follows the pointer through CSS custom properties set with the CSSOM, because the app CSP (`style-src 'self'`) allows no style attribute.
- **Panels (R32)** render side-by-side ≥1,024 px and stacked below, mark the active panel, insert text with `textContent` only, relabel on repair with the attempt number and failed check, and show each input's `live`/`fossil` source as it arrives (R32.1–32.5). As built (task 26.1): one CSS grid, one column below 1,024 px and three from 1,024 px; the active panel carries `data-active`, a "receiving" badge and `aria-busy`; both input slots say "fetching" until `/api/run` answers with both Input_Records at once, which is when each source arrives.
- **Renderer (R33)** draws the eight block kinds each with a distinct form, text via `textContent` only, images only from the supplied `data:` URL with the block's alt text, `shake`/`glow` animated proportionally with 0 meaning none and shown as static styling under reduced-motion, button activation posts the action over the Port to start an `on` Execution, and the three moods get distinct colour/type/motion (R33.1–33.7). As built (task 27.1): the mood travels in the `render` message (Port table above) and the Renderer sets it on the root as `data-mood`; a shake or glow value in (0, 1] is drawn at level round(value × 10), at least 1, as `data-shake-level`/`data-glow-level`, and the frame's one hashed stylesheet maps level n to `--shake`/`--glow` = n/10, which scales the shake travel and the glow halo; the Renderer never writes a style attribute. Under `prefers-reduced-motion: reduce` every frame animation is off and shake and glow are a static tilt (−3° × value) and a static halo (24 px × value). Moods use system font stacks only, since the Frame_Policy loads no fonts.
- **ALIVE moment (R34)** plays a ≤3 s celebration outside the frame (no flashing under reduced motion), shows an ALIVE badge listing the six passed checks, and shows a burial scene with the Tombstone on failure (R34.1–34.4). As built (task 26.2): the celebration stays 2.4 s on the screen's clock, grows the words in and pulses their glow twice with no flashing; under reduced motion it draws the same words with a static glow and no animation, both from `useReducedMotion` (`data-motion`) and from the stylesheet's own media query. The burial scene's Tombstone keeps the test ids and texts the gate driver reads.
- **Gallery (R35)** lists ALIVE creatures newest first with name/mood/two API names/date, taking name and mood only from the Bundle_Store, shows requirements/design/code/credits/input sources beside the replay, lists and replays even when all upstreams and the model are down, and pages at ≤24 (R35.1–35.5).
- **Graveyard (R36)** lists Tombstones newest first with the two API names, creature name where parsed text exists, Stage, cause and date, pages at ≤24, and lists even when everything upstream is down (R36.1–36.3).
- **Seed_Creatures (R37)** ship six real pipeline outputs that passed all six checks, covering ≥8 live cards and all three moods, using no Dog CEO images, and stay listed regardless of reports (R37.1–37.5, OD-16).
- **Credit lines (R38)** show each used entry's Credit_Line outside the frame, the CC BY 4.0 credit for Open-Meteo, a visible sunrise-sunset.org link, and a fossil label with original fetch time for fossil inputs (R38.1–38.4).
- **Report button (R39)** appears outside the frame for every gallery creature and finished Run, collects a fixed reason, stores one report per visitor per creature, and auto-hides a non-seed creature after three reports from different visitors (R39.1–39.4, OD-17).
- **Messages (R40)** are in the lab's voice, state what failed and what to do, show the quota message on quota limits, bury the Run with "lost connection to the lab" on a dropped connection, and stay outside the frame (R40.1–40.4).

### Part D — Platform and delivery

- Static assets + one free-plan Worker + one free-plan D1, React + Vite static front end, publicly reachable from the deadline until 29 Jan 2027, free with no ads/payments (R41.1–41.4).
- Build-time prompt import: `prompt-import.ts` reads the creature-codegen steering file, strips front matter, embeds the body as `Creature_Codegen_Prompt`, and fails the build if the file is missing or its body empty (R42.1–42.2); the embedded text equals the file text after the closing front-matter delimiter (R42.3).
- MIT LICENSE file and a README stating the research/brief were prepared before the build outside Kiro and everything in the repo was written with Kiro (R43.1–43.2).

## Data Models

### Shared types (TypeScript)

```ts
type Mood = "cute" | "ominous" | "absurd";
type DataTypeTag = "number" | "text" | "time" | "place" | "image" | "list" | "plain-text";

interface CatalogEntry {
  id: string;                 // unique (R1.2)
  name: string;
  description: string;        // one line
  url: string;                // fixed URL/param set (R1.1)
  fields: string[];           // fields to keep (R1.1)
  secondUrl: string;          // second URL/param set (R1.1)
  allowedImageHosts: string[];// (R1.1, R11.4)
  creditLine: { text: string; link?: string }; // (R1.1, R38)
  dataTypeTags: DataTypeTag[];
  moodTags: Mood[];
  joinTags: ("place" | "time")[];
  alive: boolean;             // Live_Card vs Dead_Card
}

interface TrimmedSample { data: unknown; }        // ≤1536 UTF-8 bytes (R1.5, R10.3)
interface InputRecord {
  entryId: string;
  sample: TrimmedSample;
  source: "live" | "fossil" | "failed";           // (R10.3, R10.5, R10.7)
  fetchedAt: string;                              // ISO
  errorText?: string;                             // real upstream error (R10.5, R10.7)
}

type Block =
  | { kind: "title"; text: string; shake?: number; glow?: number }
  | { kind: "text"; text: string; shake?: number; glow?: number }
  | { kind: "stat"; label: string; value: string | number; unit?: string; shake?: number; glow?: number }
  | { kind: "meter"; label: string; value: number /*0..1*/; shake?: number; glow?: number }
  | { kind: "list"; items: string[] /*1..6*/; shake?: number; glow?: number }
  | { kind: "quote"; text: string; by?: string; shake?: number; glow?: number }
  | { kind: "image"; src: string; alt: string; shake?: number; glow?: number }
  | { kind: "button"; label: string; action: string; shake?: number; glow?: number };
```

### Bundle (R30) and versioning

```ts
interface Bundle {
  schema: 1;                        // bundle schema version
  runId: string;
  pair: [string, string];           // entry ids
  creature: { name: string; mood: Mood };
  creatureCode: string;
  requirementsText: string;
  designText: string;
  inputs: [InputRecord, InputRecord];      // with source + fetchedAt (R30.1)
  secondSamples: [TrimmedSample, TrimmedSample];
  images: { src: string; bytesKey: string }[]; // bytes stored separately
  creditLines: { text: string; link?: string }[];
  expectedResult: Block[][];        // used only to compare replays (R25.7)
}
```

`schema` is an explicit integer so future changes can be migrated; the loader rejects unknown schema versions. `bundle.ts` provides `serialiseBundle`/`parseBundle` with a round-trip guarantee (R30.6). Replay uses only the Bundle and its image bytes, makes no model or upstream call, and no Server call beyond loading the bundle (R30.2–30.3); a replay whose Result differs from `expectedResult` or that reports a fault renders as "failed to replay" with a gravestone badge outside the frame (R30.5).

**Validation and canonical form (task 22.1; `packages/shared/src/bundle.ts`).**

- *Canonical text.* `serialiseBundle` writes every schema record in one fixed key order. Blocks are written in the order kind, the `BLOCK_FIELDS` order for that kind, `shake`, `glow`. Sample data keeps its own key order, because a creature may iterate over it.
- *What `parseBundle` and `canonicalBundle` reject.* They throw `BundleFormatError { path }` for any shape error and `UnsupportedBundleSchema { version }` for an unknown schema.
  - Every record must have exactly its fields, with no `undefined` values.
  - The Run_Id must match `RUN_ID_PATTERN` and `RUN_ID_MAX_LENGTH` (both now shared). The two Catalog ids of the Pair must differ, and each side's `entryId` must match its side of the Pair.
  - `fetchedAt` must be a canonical ISO time, and `errorText` may appear only on a fossil record.
  - Samples must be plain JSON of at most 1,536 bytes, with no -0, NaN, holes, getters, cycles or null-prototype objects.
  - The name must not be blank, and the mood must be one of the three moods.
  - Each `images` entry must name an image Block that `expectedResult` shows, no URL may appear twice, and each entry needs a `bytesKey`. An image Block whose bytes were never stored has no entry.
  - Credit links must be http(s).
  - `expectedResult` must pass `checkExpectedResult`: the Block_Checker accepts each list against the Bundle's samples, and the lists are the base view plus exactly one per button. `/api/publish` runs the same function.

**Replay (task 22.5; `packages/page/src/run/replay.ts`).** The endpoints below are the contract task 28.1 implements on the Server.

- *Requests.* Exactly one `GET /api/bundle?runId=<id>` for the Bundle text, then one `GET /api/bundle/image?runId=<id>&key=<encodeURIComponent(bytesKey)>` per `images` entry, where `bytesKey` is the image's URL. Both are same-origin. Nothing else: no model, upstream or other Server request (R30.2, R30.3).
- *Loading.* `loadBundle` validates the text with the shared loader; HTTP, network, format and schema failures are returned as data. `loadBundleImages` scales each image as the live Run does (`loadImages` in `frame-host-media.ts`); an image that cannot load is left out with its reason.
- *Replaying.* `replayBundle` runs setup, then one `on` per button, from the Bundle's samples alone, in the Locked_Frame, and compares with the expected Result through the shared `compareReplay`. The outcome is `replayed { result, view, state }`, `failed-to-replay { failure }` (a difference, a fault or the 10 s limit), `frame-error` or `halted`. A `failed-to-replay` shows "failed to replay" with the gravestone badge outside the frame (`FailedToReplayBadge`, R30.5).
- *Pressing buttons.* `replayStoredCreature` composes the three and hands the drawn view to the creature player, which runs each accepted press as a new `on` Execution from the current state and acts only on buttons of the drawn view (R30.7).

### D1 schema

All BLOB/text rows are capped at 2 MB (R27.2, matching the D1 hard limit). Generation_Text and image bytes are kept in their own tables so Run/Bundle rows stay small and read plans stay within the 50-query budget.

```sql
CREATE TABLE runs (
  run_id TEXT PRIMARY KEY,           -- unguessable (R9.1)
  a_id TEXT NOT NULL, b_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,       -- epoch ms
  state TEXT NOT NULL,               -- 'open' | 'alive' | 'buried' | 'abandoned'
  visitor_key TEXT NOT NULL,         -- salted IP hash (R28.6, OD-9)
  published INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_runs_created ON runs(created_at);

CREATE TABLE input_records (          -- Server's own copy (R25.2)
  run_id TEXT NOT NULL, slot TEXT NOT NULL,  -- 'A' | 'B'
  entry_id TEXT NOT NULL, source TEXT NOT NULL,
  fetched_at INTEGER NOT NULL, error_text TEXT,
  sample_json TEXT NOT NULL,         -- ≤1536 bytes
  PRIMARY KEY (run_id, slot)
);

CREATE TABLE generation_text (        -- raw SSE copy (R13.7, R25.2, OD-2)
  run_id TEXT NOT NULL, attempt INTEGER NOT NULL,
  raw_sse TEXT NOT NULL,             -- ≤2 MB
  PRIMARY KEY (run_id, attempt)
);

CREATE TABLE images (                 -- proxied bytes (R12.4, R25.2)
  run_id TEXT NOT NULL, url TEXT NOT NULL,
  bytes BLOB NOT NULL,               -- ≤1.5 MB upstream cap, ≤2 MB row
  PRIMARY KEY (run_id, url)
);

CREATE TABLE bundles (                -- ALIVE publications (R26.1, R30.1)
  run_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  a_id TEXT NOT NULL, b_id TEXT NOT NULL,
  name TEXT NOT NULL, mood TEXT NOT NULL,
  bundle_json TEXT NOT NULL,         -- serialised Bundle (images by key)
  hidden INTEGER NOT NULL DEFAULT 0, -- report threshold (R39.4)
  is_seed INTEGER NOT NULL DEFAULT 0 -- never hidden (R37.5)
);
CREATE INDEX idx_bundles_created ON bundles(created_at);

CREATE TABLE tombstones (             -- Buried publications (R26.2)
  run_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  a_id TEXT NOT NULL, b_id TEXT NOT NULL,
  creature_name TEXT,                -- where parsed text exists (R36.1)
  stage TEXT NOT NULL, check_name TEXT, error_type TEXT,
  fetch_error_text TEXT              -- real text only for fetch stage (R26.3)
);
CREATE INDEX idx_tombstones_created ON tombstones(created_at);

CREATE TABLE fossils (                -- latest live Fossil per entry (R10.6, OD-10)
  entry_id TEXT PRIMARY KEY,
  sample_json TEXT NOT NULL, fetched_at INTEGER NOT NULL
);

CREATE TABLE quota_day (              -- model-call counters (R28)
  utc_day TEXT NOT NULL,             -- 'YYYY-MM-DD'
  scope TEXT NOT NULL,               -- 'global' | visitor_key
  count INTEGER NOT NULL,
  PRIMARY KEY (utc_day, scope)
);

CREATE TABLE writes_day (             -- daily row-write guard (R27.5)
  utc_day TEXT PRIMARY KEY, count INTEGER NOT NULL
);

CREATE TABLE reports (                -- one per visitor per creature (R39.3)
  creature_id TEXT NOT NULL, visitor_key TEXT NOT NULL,
  reason TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (creature_id, visitor_key)
);

CREATE TABLE host_last_request (      -- upstream politeness across isolates (R4.2, R4.5)
  host TEXT PRIMARY KEY,
  last_request_at INTEGER NOT NULL,  -- epoch ms of the last request sent to host
  minute_window_start INTEGER NOT NULL, -- start of the current one-minute window
  minute_count INTEGER NOT NULL      -- requests sent to host in that window
);
```

`host_last_request` keeps the politeness state in D1 because each Worker isolate has its own memory: a per-isolate timestamp could not stop two isolates from calling one host within the same second. Before an upstream request the Fetcher claims the host's row with one conditional upsert (`claimHostStatement` in `fetcher.ts`): it sets `last_request_at` and advances the one-minute counter only when the last request was at least 1 s ago and, for JokeAPI, the current window holds fewer than 120 requests, and sends the request only when D1 reports the row changed. A claim is atomic, so two isolates cannot both pass the check, and spacing (≥1 s, R4.2) and the JokeAPI cap (≤120 requests per minute, R4.5) hold across isolates. The migration is `migrations/0001_init.sql`.

Per-request query budgets are designed to stay well under 50: `/api/run` checks the write guard (1 query), reads both fossil rows (1), claims the hosts it will ask in one batched write (2, with the `writes_day` counter) and writes the run row, two input rows and any new Fossils in one batch (2), so 6 queries, plus 2 for each 1 s wait of a Dead_Card; `/api/media` reads the Run with its samples (1) and the stored image (1), and on a first fetch writes the image (2); `/api/generate` reads the Run with both input rows (1), for a repair the previous Attempt's copy (1), claims the call (2, one batch plus the write counter; 1 more to name a refusal) and writes the copy (2), so at most 6 queries and 1 subrequest; `/api/publish` reads the Run with its Input_Records and latest Attempt (1), the implied Attempt's copy (1) and, only when a Block shows an image, the stored image URLs (1), then writes the Bundle or Tombstone and the Run's state in one batch with the write counter (2), plus 1 to name a lost race: at most 6 queries and no subrequest. Caching for R4.3 reads/writes the `fossils` table (10-minute lifetime) and, on a custom domain, optionally mirrors to the Cache API as an accelerator.

### Quota, identity and politeness

- `Visitor_Key = hex(HMAC-SHA256(IP, IP_SALT))`; the raw IP is never stored (R28.6, OD-9).
- Quota counts every model call (first and repair) in `quota_day`; refuses with 429 before any model call when the global 150/day or per-visitor 10/day limit would be exceeded (R28.1–28.4); resets at 00:00 UTC (OD-8). The OpenRouter key is capped at USD 1/day in OpenRouter settings; a cap refusal shows the quota message (R28.8).
- The claim is atomic (`claimModelCall` in `quota.ts`): one D1 batch inserts the Attempt's `generation_text` row with the request's claim marker only while today's global count is below 150 and the Visitor_Key's below 10, then adds one to each counter only where that row holds the marker. A claim takes both slots and the Attempt, or nothing, so two requests cannot both take the last slot and an Attempt gets one call (R13.2). The 429 body carries `reason` (`daily-limit`, `visitor-limit` or `credit-limit`) and `resetsAt` (the next 00:00 UTC as an ISO instant), with `Retry-After`, so the Page's quota message can say when the quota resets (R28.5). A second request for a claimed Attempt is 409 `attempt-already-made`.
- `writes_day` guards R27.5: at 95,000 writes the Server stops creating new Runs and shows the quota message.
- Politeness: a per-host last-request timestamp in the `host_last_request` table enforces ≥1 s spacing (R4.2); when spacing would be violated the Fetcher returns the cached sample or the Fossil (R4.4); a 10-minute cache lifetime short-circuits upstream calls (R4.3); JokeAPI is capped at 120 req/min by the same table's one-minute counter (R4.5); every upstream request carries the polite User-Agent (R4.1).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

This feature suits property-based testing because the core of the product is a set of pure functions over large input spaces — the Pair_Scorer, the Block_Checker, the Marker_Formatter/Stream_Splitter, the Trimmed_Sample builder, the Bundle serialiser, the outbound-URL guards, the Run_Controller reducer and the front-matter stripper. The Locked_Frame isolation, the Renderer and the Deck/Gallery/Graveyard UI are not pure functions; those are verified by example and by cross-browser Playwright tests in the Testing Strategy, not as properties. Determinism (16.6) is folded into the replay property, and the per-rule Block_Checker behaviour is covered by the "valid accepted / invalid rejected" property rather than as separate per-rule properties, after reflection removed that redundancy.

### Property 1: Pair score is symmetric

*For all* pairs of Catalog_Entries A and B, `scorePair(A, B)` equals `scorePair(B, A)` in both score and reason.

**Validates: Requirements 5.2**

### Property 2: Pair score is a bounded integer and total

*For all* Catalog_Entries A and B (including arbitrary tag combinations), `scorePair(A, B).score` is an integer in `[0, 100]` and the call completes without throwing.

**Validates: Requirements 5.3**

### Property 3: Pair score responds monotonically to each scoring factor

*For all* pairs that differ only in whether the two entries share a join tag, the Pair that shares it scores strictly higher; *for all* pairs that differ only in whether moods contrast, the contrasting Pair scores strictly higher; *for all* pairs that differ only in whether both entries are plain text, the both-plain-text Pair scores strictly lower.

**Validates: Requirements 5.4, 5.5, 5.6**

### Property 4: Block_Checker is total

*For all* JavaScript values, `checkBlocks(value, run)` returns either an acceptance or a rejection carrying the path of the first invalid field, and never throws.

**Validates: Requirements 20.8**

### Property 5: Block_Checker accepts exactly the valid block lists

*For all* block lists generated to satisfy every rule (3–8 blocks, a single leading title, at least one button and one Result_Block, valid per-kind fields, `shake`/`glow` in `[0,1]`, image `src` present in the Run's samples) the checker accepts; *for all* such lists mutated to break exactly one rule, the checker rejects with a path pointing at the broken field.

**Validates: Requirements 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7**

### Property 6: Marker format/split round-trip

*For all* requirements, design and code sections that contain no Marker_Line, splitting `Marker_Formatter(req, design, code)` returns sections equal to the inputs.

**Validates: Requirements 14.6**

### Property 7: Stream splitting is invariant to chunk boundaries

*For all* Generation_Texts and *for all* ways of cutting that text into stream chunks, the Stream_Splitter produces the same three sections (and the same format-failure outcome) as when the text arrives in a single chunk.

**Validates: Requirements 14.7**

### Property 8: Trimmed_Sample stays within budget and only drops trailing items

*For all* upstream JSON responses, the Trimmed_Sample keeps only the named fields, serialises to at most 1,536 UTF-8 bytes, and any array it shortens retains a prefix of the original array's items.

**Validates: Requirements 10.3, 10.4, 1.5**

### Property 9: Bundle serialise/load round-trip

*For all* Bundles, `parseBundle(serialiseBundle(b))` returns a Bundle equal to `b`.

**Validates: Requirements 30.6**

### Property 10: Replay reproduces the expected Result

*For all* Bundles, replaying the Bundle in the Locked_Frame with no network access produces a Result equal to the Bundle's expected Result, and replaying the same Bundle twice produces equal Results (determinism from the frozen clock and seeded randomness).

**Validates: Requirements 30.4, 21.8, 16.6**

### Property 11: Outbound requests stay inside the catalog

*For all* request inputs a browser can send to `/api/run` (bodies, query strings, headers), the Fetcher only ever requests fixed or second URLs stored in the Catalog; and *for all* inputs to `/api/media`, the Media_Proxy only ever requests image URLs whose host is allow-listed and whose exact URL appears in a Trimmed_Sample the Server fetched for that Run.

**Validates: Requirements 11.3, 11.5, 11.1, 11.4**

### Property 12: Every Run reaches exactly one terminal state within its limit

*For all* sequences of stage outcomes (success, failure, timeout) the Run_Controller can receive, the Controller reaches exactly one terminal state (ALIVE or Buried) within 300 seconds and makes no transition after reaching it.

**Validates: Requirements 23.1, 23.4, 23.3**

### Property 13: Front-matter stripping yields the body

*For all* steering files that begin with a front-matter block, the embedded Creature_Codegen_Prompt equals the file's text after the closing front-matter delimiter.

**Validates: Requirements 42.3**

## Error Handling

Errors are modelled as data, mapped to a Stage and a fixed-list cause, and never surface secrets. The visitor always sees a message in the lab's voice stating what failed and what to do next (R40.1); the shared Graveyard shows only fixed-list values plus the Server's own real text for fetch failures (R26.3, OD-13).

| Stage | Failure | Handling | Terminal / next | Tombstone cause |
| --- | --- | --- | --- | --- |
| fetch | Live_Card upstream fails/times out/invalid/missing field | Fossil fallback, labelled, with real error (R10.5) | continue | n/a (not fatal alone) |
| fetch | Dead_Card upstream fails | failure Input_Record with real error (R10.7) | if A or B has no input → bury (R22.6) | `fetch` + real error text (R26.3, R26.4) |
| generate | gen timeout (45s/10s idle, repair 30s/10s) or OpenRouter error/credit cap | end Attempt, category only, key never leaked (R13.9) | bury at `generate`, no repair (R22.7, OD-12) | `generate` + error type |
| generate | client disconnect | cancel OpenRouter via `request.signal` (R13.8) | Run abandoned if unpublished at 300s (R23.5) | — |
| parse | syntax error or contract violation | acorn message/line/column or broken-rule name (R18.4, R19.5) | repair if attempt<2 else bury (R22.1, R22.5) | `parse` + check name |
| run | fault: forbidden API, DOM, timer, timeout, CSP violation | Harness/frame report as fault ≤2000 chars (R16.3–16.5, R18.1–18.2, R18.5) | counts as check-5 failure | `run`/`check` + check name |
| check | any ALIVE check 1–6 fails | stop at first failure, report number+name+text (R21.9) | repair if attempt<2 else bury (R22.1, R22.5) | `check` + check name |
| repair | quota refused | bury at `repair` (R22.8, OD-8) | terminal | `repair` + "out of quota" |
| any | 300s global deadline | bury at current Stage (R23.2) | terminal | current stage + "ran out of time" |
| any | Page loses Server connection | bury at current Stage (R40.3) | terminal | current stage + "lost connection to the lab" |
| publish | no complete Generation_Text for claimed ALIVE | reject (R25.5) | 409 `no-generation-text` (reason `missing`, `in-progress`, `failed`, `format`, `parse`) | — |
| publish | expectedResult rejected by Block_Checker | reject (R25.6) | 422 `invalid-result` `{ field, reason }` | — |
| publish | second publish for a Run | reject (R25.8) | 409 `already-published` | — |
| publish | claim the Server's records rule out | reject (R25.1, R25.3) | 409 `claim-mismatch` (reason `inputs-missing`, `inputs-present`, `attempt-not-made`, `later-attempt`) | — |
| publish | unknown, abandoned or 300 s old Run | reject (R23.5) | 404 `run-not-found` | — |
| quota | would exceed 150/day global or 10/day per visitor | refuse before any model call (R28.4) | 429 + quota message (R28.5) | — |
| platform | daily writes reach 95,000 | stop creating Runs, show quota message (R27.5) | — | — |

The Server treats every browser value as untrusted (R25.1) and builds Bundles and Tombstones only from its own copies and the Catalog (R25.3), accepting from the browser only the Run_Id, Attempt, claimed state, failed Stage/check from fixed lists, error type from a fixed list, and the expected Result (R25.4). OpenRouter keys stay out of logs, responses, errors, the bundle and the repo (R29.2).

## Testing Strategy

A dual approach: property tests for the pure logic above, example/unit tests for specific behaviours and edge cases, browser tests for isolation and rendering, and deployed-build checks for the platform gates.

### Property tests (fast-check)

- Library: **fast-check** for TypeScript/JS, run under Vitest. Chosen because it is the mature property-testing library for the ecosystem, integrates with Vitest, and shrinks failing cases to a minimal counterexample. Property-based testing is not implemented from scratch.
- Each property test runs **at least 100 iterations** (`fc.assert(..., { numRuns: 100 })` or higher for cheap pure functions).
- Each test is tagged with a comment referencing its design property in the form **Feature: its-alive, Property {number}: {property text}**.
- Each of Properties 1–13 is implemented by a single property-based test. Properties 10 (replay) runs its generated/seed bundles through the real Locked_Frame under Playwright so the determinism and no-network guarantees are exercised in a real browser; the other properties run as pure Node/Vitest tests.

### Unit and example tests

- Pair_Scorer reason text; Block_Checker per-rule edge cases (empty list, 9 blocks, two titles, missing button, `value: NaN`, image src absent); Stream_Splitter marker-split-across-chunks and out-of-order markers; Trimmed_Sample on already-small and oversized inputs.
- `/api/run` unknown id → 400 naming id, duplicate id → 400, URL in body ignored (R9.2, R9.3, R11.2).
- Verdict_Engine checks 1–6 with crafted Fetch_Logs/Results/faults, including first-failure reporting (R21.9) and image comparison by src (R21.10).
- Resurrect_Script with mocked upstream: file-untouched-on-failure (R7.3), report fields (R7.6), unknown-id non-zero exit (R7.5), alive-flag left unchanged without the flag (R7.4). MCP tools: tool list (R8.1), unknown-id error (R8.6), `score_pair` parity with the Deck (R8.5).
- Quota_Guard: 429 before any model call at both limits (R28.4); Visitor_Key never stores raw IP (R28.6).
- Component tests (`*.test.tsx`, Vitest project `page-dom`, happy-dom with React Testing Library and user-event): the Deck by keyboard, pointer swipe and buttons, dead marking, a duplicate pick and the pair summary equal to `scorePair` (R31); the Panels' `textContent`-only insertion, active panel, repair relabel and the 1,024 px layout through happy-dom's style engine with the real stylesheet (R32); the celebration's ≤3 s on a hand-moved clock and its reduced-motion rendering with the real stylesheet loaded (R34). The frame's stylesheet is checked the same way in `packages/frame/src/node-tests/renderer-styles.test.ts` (R33.1, R33.4, R33.5, R33.7).

### Browser tests (Playwright on Chromium, WebKit and Firefox)

Frame isolation and rendering are verified in all three engines, because the Frame_Policy and Blob-worker behaviour differ across engines (notably WebKit's handling of `worker-src` and `blob:` scripts):

- Creature attempts to `fetch`, open a `WebSocket`, call `eval`/`setTimeout`, or touch the DOM each produce a fault and never reach the network (R16.3–16.4), confirmed with a network-interception spy.
- The 10 s watchdog terminates a hanging creature (R16.5); the Port handshake rejects foreign-origin/foreign-source messages (R17.2–17.3).
- Renderer (`renderer.spec.ts`) draws all eight block kinds with distinct computed forms in each of the three moods and the moods with distinct colour, type and motion, uses `textContent` only, draws images only from the supplied `data:` URL, animates `shake`/`glow` at their levels and shows them as static styling of the same proportion under emulated `prefers-reduced-motion` (R33).
- Gallery and Graveyard list and replay with the network blocked (R35.4, R36.3).
- Property 10 (`replay.prop.spec.ts`): Bundles made in Node by the real Verdict_Engine replay twice to their expected Result in each engine's Locked_Frame with no request (R30.4, R21.8, R16.6).
- The run screen (`run-screen.spec.ts`): the shipped Page against the local Worker, with `/api/generate` played from the Phase 0 fixtures, reaches ALIVE and a Tombstone after two repairs, through the same driver the gate script uses (which picks the cards through the Deck), and the Panels sit side by side at 1,024 px and stack at 1,023 px (R32.1).

The suites live in `tests/e2e` with `playwright.config.ts` at the root (`npm run test:e2e`). Its webServer builds the app, adds a test-only frame host page under `/e2e/` to a copy of the shipped assets (`scripts/build-e2e-assets.ts`; the shipped Page never contains it) and serves the copy with `wrangler dev --local --assets`, so the real local assets service applies the real `_headers`. The host page uses the real `LockedFrame` and `createFrameHost`; creature code reaches the frame only through `init` over the Port. The spy records every request, response and WebSocket of the browser context and aborts any request to another origin.

### Deployed-build and platform checks

- CI fails the build on: catalog invariant violation (R1.6), missing worked example (R6.3), CSP hash drift or extra sandbox/policy token (R15.5, R15.7), missing/empty steering prompt (R42.2).
- A CPU-budget harness asserts the generation tee/accumulate path stays under 10 ms for a full `max_tokens=2000` stream (R27.4, OD-2 measurement plan).
- A smoke test against the deployed custom-domain URL confirms the Frame_Policy response header is served verbatim (R15.3) and that `/api/*` endpoints respond, run before submission and periodically until 29 Jan 2027 (R41.2).
- The Phase 2 gate script (`npm run gate -- <base URL>`, task 23.2) runs the 10 recorded Phase 0 Pairs through the deployed run screen, the visitor's pipeline, and reports the ALIVE count, failed checks and repairs. It plans within the Quota_Guard's limits: a per-UTC-day ledger counts every `/api/generate` request its Runs send, a Run starts only when `MAX_MODEL_CALLS_PER_RUN` (3) calls still fit in 10 a day, and a Run the Server buries as `out-of-quota` or `provider-credit-limit` (the key's USD 1/day cap) stops the gate without a result. Results go to `docs/phase2/gate-results.json` after every Run, so a stopped gate resumes at the first pending Pair. From one machine, so one Visitor_Key, at most 8 Runs start in one UTC day (8 calls used leaves fewer than 3), and fewer when Runs need repairs, so the 10 Pairs take at least two UTC days, and up to four when every Run needs both repairs (3 Runs a day). The user plans the start accordingly (00:00 UTC is 05:30 IST) or decides to accept fewer Pairs by the 7 PM IST deadline. The user decides whether the gate passes.

## Departures from the requirements and brief

Everything below is either an addition the requirements implied but did not state, or a point where the platform forces a choice. Nothing in the approved requirements or Open decisions is changed.

1. **Custom domain required (addition).** R41.1 says "one Cloudflare Worker on the free plan". The Workers Cache API only functions on a custom domain or route, not on a bare `*.workers.dev` subdomain. Because R4.3 caching and correct static-asset delivery matter, the design requires the Worker to run behind a custom domain. This stays on the free plan and does not change any requirement; it adds a deployment step. D1 is the source of truth for the 10-minute fossil cache, so if the Cache API is unavailable the politeness guarantees still hold.

2. **Caching backed by D1, Cache API optional (tightening of R4.3/OD-10).** To avoid depending on edge cache semantics, the 10-minute live-sample lifetime is enforced via the `fossils` table timestamp; the Cache API is only an optional accelerator in front of it. Behaviour matches R4.3–4.4 regardless.

3. **Generation copy stored as raw SSE, extraction deferred (OD-2 choice made explicit).** The Worker stores the raw OpenRouter SSE text and extracts plain requirements/design/code text at read time in the viewer's browser, rather than parsing per token in the Worker. This is OD-2's own fallback and keeps `/api/generate` under the 10 ms CPU limit; it is called out here because it decides where extraction runs.

4. **`compatibility_date` 2026-11-17+ (addition).** Required so `request.signal` client-disconnect is on by default for R13.8, instead of relying on the older `enable_request_signal` flag.

5. **Cross-browser frame caveat (risk, not a change).** Safari/WebKit has historically ignored `worker-src` and some mobile WebKit builds block `blob:` scripts inside a sandboxed iframe. The Frame_Policy is kept exactly as R15.3 specifies (it remains valid and strict; the backstop is `connect-src 'none'` plus the Harness stubs). The design adds a Playwright/WebKit gate and documents that if a specific engine cannot start the Blob worker, the Page shows an in-character "this creature can't wake up in this browser" message outside the frame rather than weakening the sandbox. No requirement is relaxed.

6. **`joinTags` field (clarification).** R1.1's field list does not name join tags explicitly, but R5.4 needs a place/time join signal. The design derives join tags from the data-type tags where possible and stores an explicit `joinTags` array for clarity; this is an internal representation detail, not a new catalog requirement.

Please review the design. When you approve it, the workflow moves on to creating tasks.
