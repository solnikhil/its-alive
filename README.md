# IT'S ALIVE!

A Kiroween 2026 entry in the Frankenstein category.

A visitor picks two cards from a deck of free public APIs. A language model writes a tiny program, a "creature", that combines live data from both. Its REQUIREMENTS, DESIGN and CODE stream onto the screen as they are written. The creature then runs inside a locked, sandboxed frame, and the app checks it: a creature that passes is declared ALIVE, and one that fails is buried in the graveyard.

## How this was built

The research and the brief were prepared outside Kiro, before the build started. Everything in this repository was written with Kiro.

- The spec (requirements, design and task plan) is in [`.kiro/specs/its-alive/`](.kiro/specs/its-alive/).
- The evidence log of hook catches, property-test counterexamples, spec changes and corrected mistakes is [`docs/kiro-log.md`](docs/kiro-log.md).

## Running locally

Use Node 26.13.1, the version in `.nvmrc` (`nvm use`). Older Nodes are refused, because their `--permission` does not block the network and the Phase 0 sandbox depends on it.

```sh
npm install
npm run build       # build all packages
npm run typecheck   # type-check all packages
npm test            # run the test suite
npm run test:props  # run only the property-based tests
npm run lint        # lint the code
```

Node tools that need the OpenRouter key read it from a local `.env` file (`OPENROUTER_API_KEY`) through `node --env-file=.env`, which the npm scripts already pass. The key is never committed, and `.env` is ignored by git.

## Phase 0 build status

The Phase 0 model gate is built but has not been run yet. It runs at checkpoint 7, after the user approves the spend.

```sh
npm run phase0 -- <model-id>...                  # 10 recorded Pairs per model, checks 1-5, up to two repairs
npm run phase0 -- --seed-pairs --model <model-id> # print only the Pairs that come out ALIVE
```

It makes paid OpenRouter calls with the key from `.env`. The whole run is capped at $1 (`--cap`). The Pairs are in `docs/phase0/pairs.json`, and each model's report goes to `docs/phase0/`. See `tools/phase0/cli.ts` for every flag.

## Licence

MIT. See [`LICENSE`](LICENSE).
