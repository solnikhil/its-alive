# Node permission model on the pinned runtime

Recorded during task 1.4 (29 Nov 2026, IST). Task 6.2 depends on this.

## Pinned version

`.nvmrc` pins **Node 24.12.0**, the version installed on the build machine (Homebrew). It supports:

- `--env-file=.env` (and `--env-file-if-exists`), used by npm scripts to load `OPENROUTER_API_KEY` without any tool opening `.env`.
- `--permission`, with the grant flags `--allow-fs-read`, `--allow-fs-write`, `--allow-child-process`, `--allow-worker`, `--allow-addons`, `--allow-wasi`, `--allow-inspector`.
- Native TypeScript type stripping, so `node script.ts` runs erasable-syntax TypeScript with no build step.

## What `--permission` blocks on 24.12.0

Probed with `node --permission -e ...` on 24.12.0:

| Capability | Result under `--permission` |
| --- | --- |
| `fs.readFileSync('/etc/hosts')` | blocked, `ERR_ACCESS_DENIED` |
| `child_process.execSync` | blocked, `ERR_ACCESS_DENIED` |
| `new worker_threads.Worker(...)` | blocked, `ERR_ACCESS_DENIED` |
| `fetch('https://example.com')` | **allowed** (HTTP 200) |
| `--allow-net` flag | **not recognised** (`node: bad option: --allow-net`) |

The network is **not** restricted on Node 24. `--allow-net`, and network denial by default under `--permission`, arrived in Node 25.0.0 ([Node 25.0.0 release notes](https://nodejs.org/en/blog/release/v25.0.0)). Even there, `--allow-net` is all-or-nothing, and CVE-2026-21636 showed Unix domain socket connections bypassing the network restriction in affected versions ([advisory](https://github.com/advisories/ghsa-7xhv-hcmf-4rfv)).

## Consequence for task 6.2

On the pinned runtime, `--permission` alone cannot keep model-written code off the network. Task 6.2 must not rely on it for network isolation. The options are:

1. Move the pin to a Node line with `--allow-net` (25 or later, patched for CVE-2026-21636) and rely on `--permission` without `--allow-net`. This changes `.nvmrc` and needs the user's approval, because it loosens or changes a sandbox rule's basis.
2. Keep Node 24 and isolate network access by other means: shadow `fetch`, `http`, `https`, `net`, `tls`, `dgram` and `WebSocket` inside the sandbox runner before model code loads, as the Harness does in the browser, and use `--permission` only for the file-system, child-process and worker restrictions it does enforce.

Option 2 matches the Locked_Frame design (stubs that report a fault, with a platform backstop). Option 1 adds a real runtime backstop. Combining both is the strongest choice.
