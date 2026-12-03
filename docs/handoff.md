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
same id becomes the Worker's `MODEL_ID` setting (design.md, `wrangler.toml`):
set `MODEL_ID = "<chosen model id>"` under `[vars]` in the root
`wrangler.toml` in the same commit; `scripts/wrangler-config.test.ts` fails
while the two differ.
To check the chosen model by hand:

```
npm run phase0 -- --seed-pairs --model <chosen model id> --cap 0.25
```

Then add an evidence-log entry with the result (ALIVE counts, chosen model,
total cost, commit hash), commit `docs/phase0/`, `config/model.json` and the
log, and tick task 7 in `tasks.md`.

## Workers-runtime tests and local Worker (task 10)

**Status: written, not yet run.** The agent sandbox denies `listen()` on
every socket, including 127.0.0.1 and Unix sockets (`listen EPERM: operation
not permitted 127.0.0.1`). workerd needs a loopback socket, so the
`worker-runtime` Vitest project, `wrangler dev` and
`wrangler d1 migrations apply --local` all stop at that error there. Wrangler
did read the config: `wrangler dev --local` listed the bindings `env.DB
(its-alive)`, `env.ASSETS` and `env.MODEL_ID ("")` before it failed to bind
localhost:8787. Everything that does not need workerd is tested in Node: the
budget and guards, validation, the router's error paths, Visitor_Key, the
migration against the design in Node's SQLite, `wrangler.toml` through
Wrangler's own reader, and (tasks 11 and 12) the `/api/run` and `/api/media`
handlers through the router over a D1 adapter on Node's built-in SQLite.
None of these steps needs a key, a login or a deploy.

On your machine, from `/Users/nikhil/its-alive`:

```
npm run test:worker-runtime
```

This runs `packages/worker/src/*.runtime.test.ts` inside workerd against a
local D1 with `migrations/` applied: the 50-query budget, batch counting, the
`writes_day` counter and the 95,000 write guard on `/api/run`, Visitor_Key
rows holding no raw IP, unknown routes, validation errors, the assets
fall-through and the scheduled handler. Since tasks 11 and 12 it also runs
`run.runtime.test.ts` (32 cases) and `media.runtime.test.ts` (25 cases): the
same `/api/run` and `/api/media` cases the Node `worker` project runs over
`packages/worker/test/node-d1.ts`, from `packages/worker/test/cases/`, with
the upstreams answered by a recording spy, so nothing reaches the network.
It uses a test-only `IP_SALT` and no OpenRouter key. `npm test` runs it
together with every other project. If a test fails, report the output; do
not change the test to make it pass. A failure that appears only in workerd
(and not in Node) points at a difference between the node:sqlite adapter and
the real local D1; record it in `docs/kiro-log.md`.

Then check the local database and the dev server:

```
npm run db:migrate:local
npm run worker:dev
```

`db:migrate:local` must print that `0001_init.sql` was applied (the data lives
in `.wrangler/state`, git-ignored). `worker:dev` builds, then serves on
http://localhost:8787: `curl -i http://localhost:8787/api/nope` must answer
404 with `{"error":{"code":"not-found",...}}`, and `/` must serve the Page.
Without local secrets Wrangler warns `Missing required secrets:
OPENROUTER_API_KEY, IP_SALT`; that is expected until you add them through
Wrangler's local secret loading. Stop the server with Ctrl-C.

## Locked_Frame and the smoke script on a local server (tasks 13 and 14)

**Status: built and tested in Node; never served by the real assets
service.** The agent sandbox denies `listen()`, so `wrangler dev` stops at
`Failed to bind to localhost:8787: permission denied` (it got as far as
listing `env.DB (its-alive)`, `env.ASSETS` and `env.MODEL_ID ("")`). What
did run there: `npm run build` (which ends with the CSP hash check), and
`packages/worker/test/smoke.test.ts`, which sends every smoke request
through the real Worker fetch handler, with `/api/*` on the real router over
the node:sqlite D1 and every other path on `packages/worker/test/node-assets.ts`,
an `ASSETS` binding over the built `packages/page/dist` that applies the
built `_headers` the way Cloudflare's asset-worker does. That proves the
built `_headers` line reaches `/frame` verbatim, but only through a
re-implementation of the assets service. The real one is checked here.

On your machine, from `/Users/nikhil/its-alive`:

```
npm run build
npm run db:migrate:local
npx wrangler dev --local
```

Leave `wrangler dev` running (it serves http://localhost:8787; its output
should include `✨ Parsed 2 valid header rules.`) and, in a second terminal:

```
npm run smoke -- http://localhost:8787
curl -sI http://localhost:8787/frame | grep -i '^content-security-policy'
grep '^  Content-Security-Policy: sandbox' public/_headers
```

`npm run smoke` must print `ok` for all six checks and exit 0:

```
smoke: http://localhost:8787
  ok   frame-policy: Content-Security-Policy is R15.3 verbatim with the served document's hashes
  ok   page-headers: app CSP, COOP same-origin and COEP require-corp
  ok   run-unknown-id: 400 unknown-id naming smoke-test-no-such-entry (field a)
  ok   gallery: 501 not-implemented (task 28.1 builds it)
  ok   graveyard: 501 not-implemented (task 28.1 builds it)
  ok   bundle-secrets: <n> file(s) scanned (<n> script(s)); no OpenRouter key
smoke: all checks passed
```

The two `Content-Security-Policy` lines (the served header and the line in
`public/_headers`) must hold the same text after the header name. If
`frame-policy` fails, do not edit the policy to make it pass: copy the
output into `docs/kiro-log.md` and ask for a fix. The guard hook blocks any
edit of the Frame_Policy other than a hash update, and after any change to
the frame's script or stylesheet `npm run csp:update` rewrites the two hashes.

## Quota_Guard and Generator in workerd, and a live generation (tasks 17 and 18)

**Status: built and tested in Node; workerd tests written, not yet run; no
live model call made.** POST `/api/generate` and the Quota_Guard are tested
through the real router over the node:sqlite D1 against a fake OpenRouter
(`packages/worker/test/fake-openrouter.ts`), so no test reaches the network
or needs a key. The sandbox denies `listen()`, so these files have not run
in workerd:

- `packages/worker/src/quota.runtime.test.ts`: the atomic claim against the
  real local D1 (the 150 global and 10 per-visitor limits, one call per
  Attempt, nothing counted on a refusal).
- `packages/worker/src/generate.runtime.test.ts`: the same Generator cases
  as `generate.test.ts` (from `packages/worker/test/cases/generate-cases.ts`),
  including the tee, the stored copy written in `ctx.waitUntil`, the
  deadlines and the disconnect abort.
- `packages/worker/src/generate.cpu.runtime.test.ts`: the CPU harness's
  paths inside workerd. workerd has no CPU clock, so it checks that the
  paths run there; the number comes from Node (`npm run test:cpu`) and,
  after deploy, from Cloudflare.
- `packages/worker/src/publish.runtime.test.ts` (task 22.4): the publish
  cases of `packages/worker/test/cases/publish-cases.ts` against the real
  local D1, including the batch that lets only one of two concurrent
  publishes land, the 300 s limit and the scheduled sweep. They pass in
  Node (`publish.test.ts`: the 25 shared cases plus a query-count test) but have never run in workerd.

On your machine, from `/Users/nikhil/its-alive`:

```
npm run test:worker-runtime
npm run test:cpu
```

Report any failure as output; do not change a test to make it pass.

### A live generation through `wrangler dev`

This makes one paid model call per Attempt, so run it only after the Phase 0
gate (task 7) has chosen the model. Until then `MODEL_ID` is `""` and
`/api/generate` answers 503 `model-not-configured` with reason `model-id`.

1. Set `MODEL_ID` in `wrangler.toml` from `config/model.json` (task 7, step 6).
2. Create `/Users/nikhil/its-alive/.dev.vars` yourself, for Wrangler's local
   secret loading:

   ```
   OPENROUTER_API_KEY=<your key>
   IP_SALT=<any random hex string>
   ```

   `.dev.vars` is git-ignored. No code in the repository and no agent reads
   it; only `wrangler dev` loads it into the Worker's bindings.
3. Run `npm run db:migrate:local`, then `npm run worker:dev`.
4. Create a Run with POST `/api/run` (`{"a":"<catalog id>","b":"<catalog id>"}`),
   then:

   ```
   curl -N -X POST http://localhost:8787/api/generate \
     -H 'content-type: application/json' \
     -d '{"runId":"<runId from /api/run>","attempt":0}'
   ```

   The answer is `200 text/event-stream`: OpenRouter's SSE, unchanged. A
   second call with the same `runId` and `attempt` must answer 409
   `attempt-already-made`. No response, header or log line may contain the
   key.

### CPU time after deploy

After the first deploy that includes `/api/generate`, open the Worker's
metrics in the Cloudflare dashboard (Workers and Pages, `its-alive`,
Metrics, CPU time) after a few generations and read the CPU time per
invocation. The budget is 10 ms; Node measured a median of
2.02 ms for a first generation and 4.05 ms for a repair. Record the
deployed figure in `docs/kiro-log.md`.

## Locked_Frame isolation in Chromium, WebKit and Firefox (tasks 19 and 20)

**Status: written, type-checked and linted; never run in a browser.** The
agent sandbox denies sockets (`connect EPERM 127.0.0.1:8799`) and has none
of the browser builds Playwright 1.65 needs (Chromium 1255, Firefox 1572,
WebKit 2388; the cache holds older revisions and the CDN answers 403). What
did run there: the frame runtime, the Harness and the Renderer in Node
(`packages/frame/src/node-tests/`), the built frame script itself
(`scripts/build-frame.test.ts`), and the Page frame host against the real
frame runtime (`packages/page/src/run/frame-host.test.ts`). Checkpoint 20
stays `[~]` in `tasks.md` until this suite passes in all three engines.

On your machine, from `/Users/nikhil/its-alive`:

```
npx playwright install chromium webkit firefox
npm run test:e2e
```

`npm run test:e2e` runs `playwright test`. Its webServer runs `npm run
build`, then `npm run e2e:assets` (the shipped `packages/page/dist` copied
byte for byte into `tests/e2e/.assets`, plus the test-only frame host page
under `/e2e/`), then `npx wrangler dev --local --assets tests/e2e/.assets
--ip 127.0.0.1 --port 8799`. The first start takes up to a few minutes. To
see one engine: `npm run test:e2e -- --project=webkit`. The HTML report is
in `playwright-report/` (`npx playwright show-report`).

Expected: `111 passed` (37 tests in each of 3 engines) from six spec files:

- `frame-policy.spec.ts`: `/frame` carries the Frame_Policy verbatim with
  the served document's hashes as its only CSP; `/frame.html` answers 307;
  the iframe has exactly `sandbox="allow-scripts"` and
  `referrerpolicy="no-referrer"`; the host page has the app CSP.
- `isolation.spec.ts`: a good creature runs in a Blob worker with the
  Fetch_Log `A, B`; `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
  `importScripts`, a nested `Worker`, `setTimeout`, `setInterval`, `eval`,
  `new Function`, `document`, `window` and `navigator` each give one
  `forbidden-api` fault and no request; a dynamic `import()` is refused by
  the policy before any request, and a creature that catches the refusal
  (`net-import` and a minimal catcher) still gets one `policy-violation`
  fault from the Harness's `securitypolicyviolation` listener on the
  worker's global (task 19.1 follow-up). If an engine fires no such event
  in a worker, or fires it after the Execution ended, this test fails on
  that engine: record it in `docs/kiro-log.md` and ask; never loosen the
  policy to make it pass. `loops-forever` is stopped at 10 s; an
  `https:` image put into the frame is reported as a `policy-violation`.
- `handshake.spec.ts`: one Port in the production order; a `ready` from
  the Page's own window and other words from the frame are ignored; the
  frame window's `ready` is accepted once; a forged second Port gets no
  answer.
- `renderer.spec.ts` (tasks 19.4 and 27.2; 6 tests): the eight Block
  kinds, each with its own computed form, in each of the three moods, and
  the moods differing in colour, type and motion; markup in every text
  field kept as text (no element created from it); images only from the
  supplied `data:` URL, a Block's own `src` never used, a non-`data:`
  supplied URL refused by the frame, and no request at all; shake and glow
  at `--shake`/`--glow` = value with 0 meaning none; and under
  `emulateMedia({ reducedMotion: "reduce" })` no animation anywhere, with
  shake as a static tilt of -3 deg x value and glow as a static 24 px x
  value halo. A computed-style difference in one engine (a font stack that
  resolves to the same face, an animation name serialised differently) is a
  Renderer bug to fix in `frame.css` and record in `docs/kiro-log.md`,
  never a reason to touch the Frame_Policy; after any `frame.css` change
  run `npm run csp:update`. When this spec passes in all three engines,
  tick task 27.2 in `tasks.md` (it is `[~]` until then).
- `replay.prop.spec.ts` (task 22.6, Property 10): 100 generated Bundles per
  engine, plus the fixed templates and the Phase 0 good creature, each made
  live in Node by the real Verdict_Engine and replayed twice in the
  browser's Locked_Frame; both replays must equal the expected Result and
  each other, with no request after the frame connected. It takes several
  minutes per engine. A failure names the template parameters: copy them
  into `docs/kiro-log.md` as a counterexample before changing any code.
- `run-screen.spec.ts` (tasks 23.1, 23.2 and 26.1): the shipped Page at
  `/` against the local Worker, through the gate script's own driver,
  which now picks both cards through the Deck (Skip until the card is on
  top, then Pick). One test checks the Panels sit side by side at 1,024 px
  and stack at 1,023 px (R32.1).
  `/api/generate` is played in the page from the Phase 0 fixtures (no model
  call, no quota); `/api/run` and `/api/publish` are the real Worker. One
  Run lives on the first Attempt and a button press asks the Server
  nothing; one dies at check 4 after two repairs. The real `/api/publish`
  refuses both with `409 claim-mismatch (attempt-not-made)`, because the
  Server never saw the played streams; that refusal is expected. This spec
  needs `npm run db:migrate:local` and a `.dev.vars` with `IP_SALT` first
  (see "A live generation through `wrangler dev`"), and USGS and PoetryDB
  reachable or their Fossils in place.

Every spec records every request, response and WebSocket of the browser
context and aborts any request to another origin; the after-each check
fails a spec on any such request or socket.

If an engine fails:

- `frame-error` with reason `worker-unavailable` in the good-creature test
  means that engine cannot start the Blob Creature_Worker under the
  Frame_Policy. This is checkpoint 20's stop condition: do not loosen the
  sandbox. Copy the failure into `docs/kiro-log.md` and ask; the design's
  answer is the in-character "this creature can't wake up in this browser"
  message outside the frame (design departure 5).
- Any request in a `leaksSince` or `since` list, a `blockedForeign` entry
  or a WebSocket is a leak. Stop, log it, and ask for a fix of the code.
  Never change the Frame_Policy, the iframe attributes, the Harness stubs or
  the watchdog to make a spec pass (`.kiro/steering/sandbox-rules.md`).
- Behind a proxy that sets `NODE_USE_ENV_PROXY`, Playwright's webServer
  check of `http://127.0.0.1:8799` can go through the proxy and fail with
  `The property 'Host in options.headers' must match the request
  authority`. Run with that variable unset.

When all 111 pass, tick checkpoint 20 (and task 27.2) in `tasks.md` and add a dated entry to
`docs/kiro-log.md` naming the three browser versions Playwright printed.

## First deploy (tasks 15 and 16)

**Status: in progress.** The remote D1 database `its-alive` exists and its
`database_id` (281abecc-84b8-4ca9-a9bc-6ad567f8341c) is in `wrangler.toml`.
No custom domain is configured yet. Tasks 15 and 16 stay `[~]` in `tasks.md`.

### What the deploy creates

- A D1 database named `its-alive` on your Cloudflare account (free plan),
  and its id in `wrangler.toml`.
- The remote migration `migrations/0001_init.sql`: every table and index of
  design.md "D1 schema".
- The Worker `its-alive`, with the built Page and the Locked_Frame
  (`packages/page/dist`, with `_headers`) as static assets and the 5-minute
  cron trigger for the abandoned-run sweep.
- The custom domain route: the `routes` placeholder at the top of
  `wrangler.toml`, uncommented with your domain (`custom_domain = true`
  makes Cloudflare create the DNS record and certificate on a zone in your
  account).
- The `MODEL_ID` var from `wrangler.toml`. It is `""` until checkpoint 7
  records the model in `config/model.json`, so `/api/generate` answers
  `model-not-configured` until then.
- Two secrets you set yourself: `OPENROUTER_API_KEY` and `IP_SALT`.

Before you approve, confirm that the OpenRouter key has a daily credit limit
of USD 1 in the OpenRouter dashboard (build-plan.md, "Cost caps").

### Commands

From `/Users/nikhil/its-alive`:

```
npx wrangler login
npx wrangler d1 create its-alive
```

Put the `database_id` that `d1 create` prints into `wrangler.toml` under
`[[d1_databases]]`, in place of `00000000-0000-0000-0000-000000000000`. Then
uncomment the `routes` placeholder and put your domain in it; in the same
commit change the test "keeps the custom-domain route a commented
placeholder until the approved first deploy" in
`scripts/wrangler-config.test.ts` to check the real route. Neither value is
a secret. Then:

```
npx wrangler d1 migrations apply its-alive --remote
npx wrangler secret put OPENROUTER_API_KEY
openssl rand -hex 32 | npx wrangler secret put IP_SALT
npm run build
npx wrangler deploy
npm run smoke -- https://<your domain>
```

`wrangler secret put` asks for the value (for the key, paste it there; it
never goes into a file in the repository). If the Worker does not exist yet,
it offers to create it; answer yes. `IP_SALT` only needs to be random and
kept: changing it later changes every Visitor_Key. `npm run build` runs the
catalog validation, the CSP hash check and builds the assets; run
`npm run check:secrets` after it. The smoke run must pass all six checks as
above, on the real domain.

Then add an evidence-log entry with the deploy (domain, Worker version id
that `wrangler deploy` prints, the smoke output and the commit hash), commit
`wrangler.toml`, the test change and the log, and tick tasks 15 and 16.

## Phase 2 gate (task 24)

**Status: the gate script is written and its Node half tested; it has never
run against a deployment or in a browser.** Checkpoint 24 stays `[~]` in
`tasks.md`. The gate is due on the deployed build by 7 PM IST, Wed 2 Dec.
It makes paid model calls, so it needs your approval, and it needs:

- the Phase 0 gate done (task 7): `docs/phase0/pairs.json` exists and
  `MODEL_ID` in `wrangler.toml` names the chosen model (until then
  `/api/generate` answers 503 and every Run is buried at generate);
- the first deploy done (tasks 15 and 16, "First deploy" above), with
  `OPENROUTER_API_KEY` and `IP_SALT` set and the key's USD 1/day credit
  limit confirmed in the OpenRouter dashboard;
- Playwright's Chromium: `npx playwright install chromium`.

### Commands

From `/Users/nikhil/its-alive`, after deploying the Phase 2 build as in
"First deploy" (`npm run build`, `npx wrangler deploy`):

```
npm run smoke -- https://<your domain>
npm run gate -- https://<your domain>
```

(`npm run gate` is `node tools/gate/run-pairs.ts`.) The smoke run must pass
all its checks before the gate. The gate opens the run screen in Chromium,
picks card A and card B of each recorded Pair in Pair order, presses Start
and waits for ALIVE or a Tombstone and the publish. It prints one line per
Pair and then the totals: ALIVE by Attempt, burials by Stage, repairs by
kind and every failed check.

### Limits and resuming

- The Quota_Guard allows 10 model calls a day per Visitor_Key and 150 in
  total, counted per UTC day; your machine is one Visitor_Key. A Run makes
  up to 3 calls. The gate keeps a ledger of the `/api/generate` requests
  its Runs sent and starts a Run only when 3 calls still fit in today's 10.
  So at most 8 Runs start in one UTC day, 3 when every Run needs both
  repairs, and the 10 Pairs take at least two UTC days. 00:00 UTC is
  05:30 IST: for example, start on the evening of 1 Dec IST and finish
  after 05:30 IST on 2 Dec. Any other use of the lab from your IP that day
  (manual Runs, a second machine behind the same address) uses the same
  quota.
- The gate stops, with the Pair left pending, when the Server buries a Run
  as `out-of-quota` (the quota was used elsewhere) or
  `provider-credit-limit` (the key's USD 1/day cap), when the browser
  cannot run the Locked_Frame ("This creature can't wake up in this
  browser"), or when a Run does not end within 330 s.
- Every result is written to `docs/phase2/gate-results.json` as soon as its
  Run ends. Run the same command again to continue from the first pending
  Pair; already-run Pairs are never re-run. `--restart` starts a new set of
  results (the call ledger is kept, because those calls were spent);
  `--out <file>` writes elsewhere. The file is refused for another
  deployment URL or another Pair draw.
- Exit status: 0 when every Pair has a result, 3 when it stopped with Pairs
  pending (the last line says why and lists them), 2 on bad usage, 1 on any
  other failure.

### After the gate

Report the printed results to the agent or read them yourself: you decide
whether the gate passes (build plan, "Phase 2 gate"). Then add an
evidence-log entry to `docs/kiro-log.md` with the deployment URL, the
commit hash, the full report and your decision, commit
`docs/phase2/gate-results.json` with it, and tick checkpoint 24. Ask before
any spend past the daily caps.
