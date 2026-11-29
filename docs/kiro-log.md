# Kiro evidence log

This log records how IT'S ALIVE! was built with Kiro, including what went wrong. The hackathon write-up is built from it, so entries stay short, factual and honest.

Add an entry whenever:

- a hook blocks or catches something;
- a property test finds a counterexample (paste the shrunk counterexample);
- a spec change alters the design;
- a mistake is corrected.

All times are India time (IST). Newest entries go at the bottom.

## Entry template

```markdown
### YYYY-MM-DD HH:MM IST — <short title>

- **Trigger:** hook block | hook catch | property counterexample | spec change | corrected mistake
- **Kiro feature:** spec | steering | hook | MCP | property test | agent
- **What happened:** <one or two sentences>
- **What changed:** <one or two sentences>
- **Links:** commit `<sha>`; files `<path>`, `<path>`
```

## Entries

Entries dated 28 Nov 2026 were written after the fact on the same day. Their exact times were not recorded.

### 2026-11-28 — Spec scope changed from three specs to one umbrella spec

- **Trigger:** spec change
- **Kiro feature:** spec
- **What happened:** The brief planned Phase 0 as a vibe-coded session followed by three specs (`morgue-catalog`, `creature-pipeline`, `lab-ui`). The user chose one umbrella spec, `its-alive` (requirements → design → tasks), covering everything, with Phase 0 also implemented from that spec.
- **What changed:** The planned vibe-coding vs. spec comparison for the write-up no longer exists in its original form.
- **Links:** files `.kiro/specs/its-alive/requirements.md`, `.kiro/specs/its-alive/design.md`, `.kiro/specs/its-alive/tasks.md`

### 2026-11-28 — Spec settled the brief's open questions

- **Trigger:** spec change
- **Kiro feature:** spec
- **What happened:** The requirements and design phases resolved the brief's open decisions:
  - OD-1: syntax errors reach repairs through an acorn parse check in the page before the creature runs.
  - OD-2 (trust): the Worker tees the OpenRouter stream and stores the raw SSE keyed by run; text is extracted at read time.
  - OD-3: real combinations of the two APIs are pushed by the prompt only and are not enforced by a check.
- **What changed:** These decisions are now part of the design and tasks.
- **Links:** files `.kiro/specs/its-alive/design.md`, `.kiro/specs/its-alive/tasks.md`

### 2026-11-28 — Permission rule blocked MCP config write

- **Trigger:** corrected mistake (friction)
- **Kiro feature:** MCP (permissions)
- **What happened:** A permission rule blocked Kiro from writing `~/.kiro/settings/mcp.json` to add Notion's MCP server.
- **What changed:** Kiro did not work around the rule. It wrote a setup script for the user to run instead.
- **Links:** none

### 2026-11-28 — Tasks phase deviated from the design

- **Trigger:** spec change
- **Kiro feature:** spec
- **What happened:** Writing the task list produced two deviations from the design:
  - The Worker secret binding is named `OPENROUTER_API_KEY` to match `.env`; the design called it `OPENROUTER_KEY`. Task 10.2 records the rename.
  - A `host_last_request` D1 table is planned (task 10.2) so per-host request spacing holds across Worker isolates.
- **What changed:** `tasks.md` carries both changes; the design update is due in task 10.2.
- **Links:** files `.kiro/specs/its-alive/tasks.md`

### 2026-11-28 — Repository created

- **Trigger:** none (milestone)
- **Kiro feature:** spec (task 1.1)
- **What happened:** Ran `git init` in `/Users/nikhil/its-alive` and wrote `.gitignore` before any commit. `.env*` and `.dev.vars*` are ignored; `.kiro/` is explicitly kept.
- **What changed:** The repository exists with no commits yet.
- **Links:** files `.gitignore`

### 2026-11-28 — Deprecated Workers test package replaced; TypeScript pinned

- **Trigger:** corrected mistake
- **Kiro feature:** spec (tasks)
- **What happened:** `tasks.md` named `@cloudflare/vitest-pool-workers`, which is deprecated. Its pinned old `wrangler`/`miniflare` brought 6 high-severity `npm audit` findings. Separately, `typescript-eslint` supports only TypeScript below 6.1.
- **What changed:** Task 1.4 installed the successor `@cloudflare/vitest-plugin` instead (`npm audit`: 0 findings) and pinned TypeScript to `~6.0.3`. `tasks.md` (tasks 1.4 and 10.5) and the comment in `vitest.config.ts` now name the new package.
- **Links:** commit for task 1.7; files `package.json`, `package-lock.json`, `vitest.config.ts`, `.kiro/specs/its-alive/tasks.md`

### 2026-11-28 — Node `--permission` does not block the network on Node 24

- **Trigger:** spec change (finding, decision pending)
- **Kiro feature:** spec (Phase 0 sandbox isolation)
- **What happened:** On the pinned Node 24.12.0, `--permission` blocked file reads, child processes and worker threads, but `fetch('https://example.com')` returned HTTP 200, and `--allow-net` is not a recognised flag.
- **What changed:** Task 6.2 cannot rely on `--permission` alone to keep model-written code off the network. The isolation approach is pending a decision with the user.
- **Links:** commit for task 1.7; files `docs/node-permission-model.md`, `.nvmrc`

### 2026-11-28 — Hook commands adjusted for Kiro's hook I/O contract

- **Trigger:** spec change
- **Kiro feature:** hook
- **What happened:** On Stop hooks, Kiro reads stdout as a JSON stop decision and uses stderr as the reason on exit 1, so plain `npm run lint:changed` output on stdout would be misread. The default 60 s hook timeout is too short for the property test suite.
- **What changed:** The Agent Stop hook runs `npm run --silent lint:changed 1>&2` instead of `npm run lint:changed`. The Post Task Execution hook has `timeout: 300`.
- **Links:** commit for task 1.7; files `.kiro/hooks/lint-on-stop.json`, `.kiro/hooks/property-tests-after-task.json`
