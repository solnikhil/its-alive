# IT'S ALIVE!

A Kiroween 2026 entry in the Frankenstein category.

A visitor picks two cards from a deck of free public APIs. A language model writes a tiny program, a "creature", that combines live data from both. Its REQUIREMENTS, DESIGN and CODE stream onto the screen as they are written. The creature then runs inside a locked, sandboxed frame, and the app checks it: a creature that passes is declared ALIVE, and one that fails is buried with a tombstone that shows its cause of death.

The Page is an arcade cabinet minigame that plays inside a monitor: a dark bezel with an IT'S ALIVE! badge and a power LED around a 16:9 screen with static scanlines, which fits the browser window with no page scroll (a portrait cabinet that scrolls on phones). The screen powers on from a bright line, switches channel between scenes, flashes for a verdict and loses its signal for GAME OVER. One scene at a time:

- **HUD:** SCORE and HI, the scene markers TITLE · 1 · 2 · 3 · RESULT (locked while a Run is under way), TRY n/3 · CONTINUES n, and the SFX, MUSIC and CREDITS buttons. CREDITS opens every API's credit line and link, this browser's ALIVE and BURIED counts and the current Run's credits.
- **Attract screen:** a stitched slab between two Tesla coils, the logo, one line of pitch and PRESS START.
- **Level 1, card select:** one card at a time on a specimen reel; swipe, press Skip and Pick, or use the arrow keys. Two sockets, A and B, fill as you pick; MATCH shows the pair's rank and score, PAIR NOTES the reason and a worked example. Dead APIs are CURSED cards. START EXPERIMENT and CLEAR sit under the sockets.
- **Level 2, stitching:** one CRT with REQUIREMENTS, DESIGN and CODE tabs that follows the model's text as it streams (FOLLOW LIVE resumes it), beside a stitch meter with both inputs (LIVE, FOSSIL or FAILED) and the steps FETCH · WRITE · PARSE · JOLT · CHECK. A failed attempt uses a continue: REVIVE, up to two repairs. RUN LOG holds where each input came from, its credit, the revives and the filing outcome.
- **Level 3, the jolt:** the creature wakes in a specimen tank, a second small monitor, while six check tiles light up one per passed check.
- **Result:** STAGE CLEAR with a 6/6 seal, the pair, a CERTIFICATE of the six checks and the score tally beside the playable creature, or GAME OVER with one tombstone for the pair, the tally and CAUSE OF DEATH with the full error. The score is 100 per passed check, plus 400 for a clear, 300 for a first try and 10 x the pair's match score; the best Run is this browser's HI. PLAY AGAIN returns to Level 1, and the markers take you back to a finished Run's lab notes.

Sound is synthesized in your browser with the Web Audio API (a chiptune loop and effects, no audio files). It starts off; SFX turns on the effects, MUSIC the loop, and both choices are remembered in this browser. Under `prefers-reduced-motion` nothing blinks or moves: no power-on, no channel switch, and every scene shows its finished state at once.

**Try it:** [https://its-alive.nikhilsolanki1403.workers.dev](https://its-alive.nikhilsolanki1403.workers.dev)

### Not built yet

The shared Gallery and Graveyard were cut for the deadline and are future work. Every finished Run is still saved by the Server (ALIVE creatures as replayable Bundles, buried ones as Tombstones), but there is no page to browse them yet: `/api/gallery` and `/api/graveyard` answer `501 not-implemented`. The FILED mark on the result screen means the Run was saved, not that it can be viewed. Reporting a creature (`/api/report`) is not built either.

## How this was built

The research and the brief were prepared outside Kiro, before the build started. Everything in this repository was written with Kiro.

- The spec (requirements, design and task plan) is in [`.kiro/specs/its-alive/`](.kiro/specs/its-alive/).
- The evidence log of hook catches, property-test counterexamples, spec changes and corrected mistakes is [`docs/kiro-log.md`](docs/kiro-log.md).

## How Kiro was used

### Spec

The whole app is one umbrella spec in [`.kiro/specs/its-alive/`](.kiro/specs/its-alive/):

- [`requirements.md`](.kiro/specs/its-alive/requirements.md): 43 requirements in EARS form (`WHEN ... THE SYSTEM SHALL ...`), from the catalog and the Deck to the sandbox, quotas and credits.
- [`design.md`](.kiro/specs/its-alive/design.md): architecture, HTTP interface, D1 schema, the Frame_Policy, the Verdict_Engine contract and the numbered correctness properties that the fast-check tests implement.
- [`tasks.md`](.kiro/specs/its-alive/tasks.md): the build plan as spec tasks, with checkpoints where the user had to approve spend, the GitHub repository and the deploy.

Most of the code was written by running these tasks one at a time. When a task exposed a gap or a mistake in the design, the spec was changed first and the change was logged in [`docs/kiro-log.md`](docs/kiro-log.md) (search it for "spec change").

### Steering

[`.kiro/steering/`](.kiro/steering/) holds five files:

- [`product.md`](.kiro/steering/product.md) (always included): what the product is, its voice, the creature loop and what ALIVE means.
- [`tech.md`](.kiro/steering/tech.md) (always included): stack, pinned toolchain, module layout, npm scripts, testing conventions, secrets and platform limits.
- [`sandbox-rules.md`](.kiro/steering/sandbox-rules.md): the isolation rules for model-written code. It loads when frame, worker or sandbox files are touched, and nothing in it may be loosened without the user's approval in the conversation.
- [`creature-codegen.md`](.kiro/steering/creature-codegen.md) (loads with the prompt, contract, checker, verdict and Phase 0 files): the creature contract. It is also the model's system prompt: `npm run prompt:generate` imports it into the Worker at build time, so the agent and the model follow the same text.
- [`build-plan.md`](.kiro/steering/build-plan.md) (manual inclusion): phases, deadlines, cost caps, the cut order and the list of things to stop and ask about.

### Hooks

Five hooks in [`.kiro/hooks/`](.kiro/hooks/). Each command starts with `npm run --silent check:node`, so a hook started on the wrong Node fails with one message instead of running.

| Hook | Trigger | What it does |
| --- | --- | --- |
| [`guard-frame-policy.json`](.kiro/hooks/guard-frame-policy.json) | PreToolUse, file writes | Computes what a write would leave in `public/_headers`, the frame package, the frame host, the Harness protocol or the sandbox runner, and blocks it (exit 2) if it would add a sandbox token, relax a Frame_Policy directive, remove a Harness stub or lengthen the 10 s watchdog. Hash-only updates pass. Logic: [`scripts/lib/frame-policy-guard.ts`](scripts/lib/frame-policy-guard.ts). |
| [`lint-on-stop.json`](.kiro/hooks/lint-on-stop.json) | Stop | ESLint on the files changed against HEAD, so lint errors go back to the agent before it hands over. |
| [`property-tests-after-task.json`](.kiro/hooks/property-tests-after-task.json) | PostTaskExec | Runs every fast-check property test after each spec task. |
| [`resurrect-on-catalog-save.json`](.kiro/hooks/resurrect-on-catalog-save.json) | PostFileSave, catalog files | Re-tests the saved API live and refreshes its Fossil (`npm run resurrect`). |
| [`seed-pairs-on-prompt-save.json`](.kiro/hooks/seed-pairs-on-prompt-save.json) | PostFileSave, `creature-codegen.md` | Regenerates the Worker's prompt module and, once a model is chosen, reruns the seed Pairs against it (capped at $0.25 a run). |

### Custom MCP server

`api-morgue` ([`tools/mcp/`](tools/mcp/), registered in [`.kiro/settings/mcp.json`](.kiro/settings/mcp.json)) gives Kiro, and any other MCP client, the same re-tested catalog the app uses. It has four tools: `list_apis`, `inspect_api`, `resurrect` and `score_pair`. It is built on the official MCP TypeScript SDK, runs from source with `npm run --silent mcp:morgue`, and needs no secrets.

### Vibe sessions

Some work outside the task list was done in vibe sessions, such as the switch to OpenRouter `:free` model ids for the Phase 0 gate, Windows support for the Phase 0 sandbox runner, the credit links and this README. Those sessions are logged in [`docs/kiro-log.md`](docs/kiro-log.md) too.

## Running locally

Use Node 26.13.1, the version in `.nvmrc` (`nvm use` or `fnm use`). Older Nodes are refused, because their `--permission` does not block the network and the Phase 0 sandbox depends on it.

```sh
npm install
npm run build             # catalog check, prompt import, frame and Page builds, CSP hash check
npm run typecheck
npm test                  # every Vitest project (worker-runtime needs workerd to listen on 127.0.0.1)
npm run test:props        # only the property-based tests
npm run lint
```

To run the app with the Worker and a local D1 database:

```sh
npm run db:migrate:local  # apply migrations/ to the local D1 in .wrangler/state
npm run worker:dev        # builds, then serves the app and /api/* at http://localhost:8787
```

`wrangler dev` reads local secrets through Wrangler's own local secret loading (a `.dev.vars` file you create yourself with `OPENROUTER_API_KEY` and `IP_SALT`; it is ignored by git). `MODEL_ID` in `wrangler.toml` names the model. Without `OPENROUTER_API_KEY`, `/api/generate` answers `model-not-configured`, but the Deck, the fetches and the rest of the API still work.

The browser suites need the Playwright browsers once: `npx playwright install chromium webkit firefox`, then `npm run test:e2e`.

Node tools that need the OpenRouter key read it from a local `.env` file (`OPENROUTER_API_KEY`) through `node --env-file=.env`, which the npm scripts already pass. The key is never committed, and `.env` is ignored by git.

## Deploying

The app runs on the Cloudflare free plan: one Worker, one D1 database and static assets. A custom domain is needed, because the Cache API does nothing on `*.workers.dev`.

```sh
npx wrangler login
npx wrangler d1 create its-alive          # put the printed database_id into wrangler.toml
npx wrangler d1 migrations apply its-alive --remote
npx wrangler secret put OPENROUTER_API_KEY
openssl rand -hex 32 | npx wrangler secret put IP_SALT
npm run build
npm run check:secrets
npx wrangler deploy
npm run smoke -- https://<your domain>
```

Before deploying, uncomment the `routes` entry in [`wrangler.toml`](wrangler.toml) with your domain. `MODEL_ID` there must match [`config/model.json`](config/model.json); a test keeps the two equal. `IP_SALT` only has to be random and kept: changing it changes every visitor's key. [`docs/handoff.md`](docs/handoff.md) has the full checklist.

## Daily limits

To stay inside free tiers and a fixed budget, the Server counts model calls in D1:

- 150 model calls a day across all visitors, and 10 a day per visitor (a salted hash of the IP, never the IP itself). Counters reset at 00:00 UTC.
- One Run makes at most 3 model calls: the first generation and up to two repairs.
- Each call is capped at 2,000 output tokens, and the OpenRouter key itself has a USD 1 daily limit.
- At 95,000 D1 rows written in a UTC day, the Server stops creating Runs.

When a call limit is reached, the Server answers HTTP 429 with the reset time (`resetsAt` and `Retry-After`).

## Phase 0 model gate

The model gate picks the generation model by running 10 recorded Pairs through checks 1 to 5 with up to two repairs each, in the Node sandbox. It passes when a model brings at least 7 of 10 to ALIVE. The whole run is capped at $1 (`--cap`), and `:free` OpenRouter models cost $0.

```sh
npm run phase0 -- <model-id>...                   # 10 recorded Pairs per model
npm run phase0 -- --seed-pairs --model <model-id> # print only the Pairs that come out ALIVE
```

The Pairs are in `docs/phase0/pairs.json` (drawn on first use), and each model's report goes to `docs/phase0/`. See `tools/phase0/cli.ts` for every flag.

**Results (3 Dec 2026):** the gate passed on `openai/gpt-oss-120b`, now the app's model.

- 10 of 10 Pairs ALIVE, 6 of them on the first attempt.
- 15 model calls, 5 of them repairs.
- Median generation time 4.1 s.
- Total cost $0.0082.

Summary: [`docs/phase0/report.md`](docs/phase0/report.md). Full report: [`docs/phase0/report-openai__gpt-oss-120b.md`](docs/phase0/report-openai__gpt-oss-120b.md).

## Credits

Data comes from these free public APIs. Each Run shows the credit line of both APIs it used, outside the creature's frame, as a link.

- Earthquake data: [U.S. Geological Survey](https://earthquake.usgs.gov/) (public domain).
- Space weather data: [NOAA Space Weather Prediction Center](https://www.swpc.noaa.gov/) (public domain).
- Water levels: [NOAA CO-OPS Tides and Currents](https://tidesandcurrents.noaa.gov/) (public domain).
- Weather data by [Open-Meteo.com](https://open-meteo.com/), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Open-Meteo's free tier is non-commercial, so this app has no ads, payments or subscriptions.
- Sunrise and sunset times by [sunrise-sunset.org](https://sunrise-sunset.org/).
- Exchange rates: [Frankfurter](https://frankfurter.dev/), from European Central Bank reference rates.
- Cat facts: [catfact.ninja](https://catfact.ninja/).
- Poems: [PoetryDB](https://poetrydb.org/) (public-domain texts).
- Jokes: [JokeAPI](https://jokeapi.dev/) by Sv443.
- Artwork: [The Cleveland Museum of Art Open Access](https://www.clevelandart.org/open-access) (CC0).
- Artwork: [The Metropolitan Museum of Art Open Access](https://www.metmuseum.org/about-the-met/policies-and-documents/open-access) (public domain).
- Dog photos: [Dog CEO](https://dog.ceo/dog-api/), from the Stanford Dogs Dataset.

The three dead cards in the deck are [Quotable](https://github.com/lukePeavey/quotable), the [r/SpaceX API](https://github.com/r-spacex/SpaceX-API) and [Numbers API](http://numbersapi.com/). Their real upstream errors are shown when they are picked.

Creatures are generated through [OpenRouter](https://openrouter.ai/).

Lettering: [Creepster](https://fonts.google.com/specimen/Creepster) by Sideshow (SIL Open Font License 1.1), [Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) by CodeMan38 (SIL Open Font License 1.1) and [Special Elite](https://fonts.google.com/specimen/Special+Elite) by Astigmatic (Apache License 2.0), self-hosted in `packages/page/src/fonts/` with their licence files.

## Licence

MIT. See [`LICENSE`](LICENSE).
