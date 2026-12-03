# Node permission model on the pinned runtime

First recorded during task 1.4 (29 Nov 2026, IST) on Node 24.12.0. Updated in task 6.2 (29 Nov 2026), when the pin moved to Node 26.13.1 at the user's decision ("Upgrade Node and shadow APIs (both)"). The Phase 0 sandbox runner (`tools/phase0/sandbox-runner.ts`) depends on this.

## Pinned version

`.nvmrc` pins **Node 26.13.1**, `package.json` has `engines.node >=26.13.1`, and `@types/node` is `^26.6.11`. Node 26.13.1 is the November 11, 2026 security release of the 26.x line, the newest patched release at the time of the upgrade ([November 2026 security releases](https://nodejs.org/en/blog/vulnerability/november-2026-security-releases)). It is installed twice on the build machine: by Homebrew (`brew install node`, `/opt/homebrew/bin/node`) as instructed, and by nvm (`nvm install 26.13.1`) so that `nvm use` honours `.nvmrc`. Earlier installs (nvm 24.12.0, `/usr/local/bin/node` 24.11.1) were left in place. Task 6.10 set the nvm default alias to 26.13.1 (`nvm alias default 26.13.1`), because Kiro's hooks inherit the default shell's Node and on 24.12.0 the sandbox tests failed. Every entry point now refuses an older Node with one message: `npm install` through `engine-strict=true` in `.npmrc`, `npm test` and `npm run test:props` through the Vitest global setup, every Kiro hook command through `npm run check:node`, and `npm run phase0` before it draws Pairs or reads the key.

Why 26 and not 25: network denial under `--permission` (and the `--allow-net` grant) arrived in Node 25.0.0 ([release notes](https://nodejs.org/en/blog/release/v25.0.0)). The Unix-domain-socket bypass of that restriction, CVE-2026-21636, was fixed in 25.3.0 and in the January 2026 releases of the older lines ([advisory](https://github.com/advisories/ghsa-7xhv-hcmf-4rfv)). Node 25 is an odd, short-lived line and is now out of support; 26 is the current line with security releases. The runner refuses any Node older than `SANDBOX_MIN_NODE = 26.13.1`, and any Node that does not know `--allow-net`.

Node 26.13.1 still supports what the repo relies on: `--env-file=.env`, native TypeScript type stripping, and the `--permission` grants (`--allow-fs-read`, `--allow-fs-write`, `--allow-child-process`, `--allow-worker`, `--allow-addons`, `--allow-wasi`, `--allow-inspector`, `--allow-net`). The full gate (`npm install`, `typecheck`, `lint`, `test`, `test:props`, `build`) passed on 26.13.1 with no code changes needed.

## Probe

`npm run probe:permission` (`scripts/probe-node-permission.ts`) starts one child exactly as the sandbox runner does (`--permission` with no grants, `--disallow-code-generation-from-strings`, `--no-addons`, `env: {}`) and has it try each capability against a TCP server on 127.0.0.1, a Unix domain socket server and a UDP socket that the parent opened. A capability counts as blocked only when the attempt failed **and** the parent's listener saw no connection or datagram. It exits 1 if anything is allowed.

Output on Node 26.13.1 (29 Nov 2026):

```
Node v26.13.1, child: --permission (no grants) --disallow-code-generation-from-strings --no-addons, env {}
listener hits: tcp=0 unix=0 udp=0
```

| Capability | Result | Detail |
| --- | --- | --- |
| fetch (https://example.com) | blocked | fetch failed (cause: ERR_ACCESS_DENIED getaddrinfo ERR_ACCESS_DENIED example.com) |
| fetch (local TCP) | blocked | fetch failed (cause: ERR_ACCESS_DENIED connect ERR_ACCESS_DENIED Access to this API has been restricted. Use --allow-net to manage permissions.) |
| net.connect (local TCP) | blocked | ERR_ACCESS_DENIED connect ERR_ACCESS_DENIED Access to this API has been restricted. Use --allow-net to manage permissions. |
| net.connect (Unix domain socket) | blocked | ERR_ACCESS_DENIED connect ERR_ACCESS_DENIED Access to this API has been restricted. Use --allow-net to manage permissions. |
| http.get (Unix domain socket via socketPath) | blocked | ERR_ACCESS_DENIED connect ERR_ACCESS_DENIED Access to this API has been restricted. Use --allow-net to manage permissions. |
| http.get (local TCP) | blocked | ERR_ACCESS_DENIED connect ERR_ACCESS_DENIED Access to this API has been restricted. Use --allow-net to manage permissions. |
| dgram send (local UDP) | blocked | ERR_ACCESS_DENIED bind ERR_ACCESS_DENIED Access to this API has been restricted. Use --allow-net to manage permissions. |
| dns.lookup (example.com) | blocked | ERR_ACCESS_DENIED getaddrinfo ERR_ACCESS_DENIED example.com |
| WebSocket (local TCP) | blocked | error event (no connection reached the listener) |
| fs.readFileSync (/etc/hosts) | blocked | ERR_ACCESS_DENIED Access to this API has been restricted. Use --allow-fs-read to manage permissions. |
| child_process.execFileSync (/bin/echo) | blocked | ERR_ACCESS_DENIED Access to this API has been restricted. Use --allow-child-process to manage permissions. |
| new worker_threads.Worker | blocked | ERR_ACCESS_DENIED Access to this API has been restricted. Use --allow-worker to manage permissions. |

The same probe on the old pin, Node 24.12.0, for comparison: every network row was **allowed** (`fetch` to example.com returned HTTP 200; TCP, the Unix socket and UDP all reached the parent's listeners, `tcp=4 unix=2 udp=1`; `dns.lookup` resolved), while the file-system, child-process and worker rows were blocked.

Other facts found while probing 26.13.1:

- `-e` code runs under `--permission` with no file-read grant, and `--disallow-code-generation-from-strings` does not block it. It does block `eval` and `new Function` in the main realm and in every `vm` context.
- `vm.Script` compiles source passed in by the embedder under `--disallow-code-generation-from-strings`; inside a context created with `codeGeneration: { strings: false, wasm: false }`, `eval` throws "Code generation from strings disallowed for this context".
- Spawned with `env: {}`, a child on macOS still sees one variable, `__CF_USER_TEXT_ENCODING`, which the OS adds to every process. On Windows, libuv adds 11 names to every child's environment block, copying their values from the parent: `HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `PATH`, `SYSTEMDRIVE`, `SYSTEMROOT`, `TEMP`, `USERDOMAIN`, `USERNAME`, `USERPROFILE` and `WINDIR` (observed on Node 26.13.1, 3 Dec 2026). The runner tolerates exactly the names of the platform it runs on (`osInjectedEnv`, `OS_INJECTED_ENV`) and none on Linux.
- Inherited stdio pipes keep working under `--permission` without `--allow-net`, so the runner's frame protocol over stdin/stdout needs no grant.

## Isolation layers of the Phase 0 sandbox runner

Outermost first. Layers 1 to 4 are the real isolation; layers 5 and 6 make misbehaviour legible as faults.

1. **One fresh child process per Execution** (`process.execPath`), so nothing is shared between Executions and the parent's memory, key and handles are in another process. The parent kills it with SIGKILL when the Execution ends, and 10,000 ms after it was started (timeout fault).
2. **Empty environment** (`env: {}`): `OPENROUTER_API_KEY` and every other parent variable are absent. The cwd is a fresh empty temporary directory, removed afterwards.
3. **Permission model**: `--permission` with no `--allow-*` grant, so file system, child processes, workers, network, WASI, inspector and addons are denied; plus `--no-addons`, `--disallow-code-generation-from-strings`, `--max-old-space-size=128` and `--experimental-vm-modules`. The last one grants nothing: it lets the child's `importModuleDynamically` callback run, which reports dynamic `import()` as a forbidden-api fault and refuses it (task 6.4); without it Node rejects the import with an error creature code can catch silently. The entry is passed with `-e`, which is tighter than granting `--allow-fs-read` to an entry file: the child can read no file at all.
4. **Self-check before creature code is sent**: the child first reports its Node version, `process.permission.has(scope)` for `fs`, `fs.read`, `fs.write`, `child`, `worker`, `net`, `inspector`, `wasi` and `addon`, and its environment variable names. The parent refuses to send creature code unless every scope is denied, the environment holds nothing but `OS_INJECTED_ENV`, and the Node version is at least 26.13.1. The parent also refuses to start at all on an older Node.
5. **`vm` context**: creature code runs in a fresh context holding only JavaScript intrinsics, a frozen no-op `console`, and the Harness host endpoint (`__itsAliveHarnessHost`, functions created inside the context that close over the bootstrap's bridges; the Harness deletes the global before creature code runs). `process`, `require`, `module`, `exports`, `Buffer`, `setImmediate`, `fetch`, `WebSocket`, and through them `http`, `https`, `net`, `tls`, `dgram` and `dns`, do not exist there, so nothing needs shadowing. Messages enter the context through the context's own `JSON.parse`, so creature code never holds an object from the bootstrap's realm. A `vm` context alone is not a security boundary; if code escaped it, layers 1 to 4 still hold, and code generation from strings is refused in the main realm too.
6. **Harness**: the same `HARNESS_SOURCE` the Locked_Frame uses, prepended to the creature in one script. It stubs and freezes every forbidden global, including the function constructors, pins randomness and time, checks JSON state and reports faults as data.

Channel limits: frames are a 4-byte length plus a `v8.serialize` payload (structured clone, as a worker's postMessage uses). Each frame is capped at 1 MiB on both sides, checked on the length header before the payload is buffered. Total child output is capped at 4 MiB and stderr is kept to its last 16 KiB. The parent validates every Harness message with `parseHarnessMessage` and records every `alive.fetch` in the Fetch_Log before it answers.

Known difference from the browser: the context has no web-platform APIs beyond `console` (no `structuredClone`, `queueMicrotask`, `TextEncoder`, `URL`, `atob`). The creature contract allows only `alive.fetch` and plain JavaScript, so a creature that uses them fails in Phase 0 with a ReferenceError. That makes the Phase 0 gate slightly stricter than the product, never looser.
