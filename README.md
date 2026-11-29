# IT'S ALIVE!

A Kiroween 2026 entry in the Frankenstein category.

A visitor picks two cards from a deck of free public APIs. A language model writes a tiny program, a "creature", that combines live data from both. Its REQUIREMENTS, DESIGN and CODE stream onto the screen as they are written. The creature then runs inside a locked, sandboxed frame, and the app checks it: a creature that passes is declared ALIVE, and one that fails is buried in the graveyard.

## How this was built

The research and the brief were prepared outside Kiro, before the build started. Everything in this repository was written with Kiro.

- The spec (requirements, design and task plan) is in [`.kiro/specs/its-alive/`](.kiro/specs/its-alive/).
- The evidence log of hook catches, property-test counterexamples, spec changes and corrected mistakes is [`docs/kiro-log.md`](docs/kiro-log.md).

## Running locally

Use the Node version pinned in `.nvmrc`.

```sh
npm install
npm run build       # build all packages
npm run typecheck   # type-check all packages
npm test            # run the test suite
npm run test:props  # run only the property-based tests
npm run lint        # lint the code
```

Node tools that need the OpenRouter key read it from a local `.env` file (`OPENROUTER_API_KEY`) through `node --env-file=.env`, which the npm scripts already pass. The key is never committed, and `.env` is ignored by git.

## Licence

MIT. See [`LICENSE`](LICENSE).
