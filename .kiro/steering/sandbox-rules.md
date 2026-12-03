---
inclusion: fileMatch
fileMatchPattern: ["packages/frame/**", "packages/page/src/run/frame-host*", "public/_headers", "packages/worker/src/**", "tools/phase0/sandbox-runner*"]
---

# Sandbox rules

These rules keep model-written creature code away from the network, the app, the visitor and the OpenRouter key. They apply to the Locked_Frame, the Harness, the Renderer, the Page's frame host, `public/_headers`, the Worker and the Phase 0 Node sandbox runner.

## The approval rule

- Never loosen any rule in this file without the user's explicit approval in the conversation. Loosening includes: adding a sandbox token or iframe attribute, removing or relaxing a Frame_Policy directive, removing or weakening a Harness stub, lengthening the 10 s watchdog, running creature code anywhere other than a Creature_Worker, accepting a window message the Port rule rejects, or letting the Server fetch a URL that did not come from the Catalog.
- If a test, a browser quirk or a deadline seems to need a looser rule, stop and ask. Do not work around the rule.
- Updating a CSP hash so it matches the frame's real inline script or stylesheet is not loosening.
- Any approved change gets an entry in `docs/kiro-log.md`.

## Iframe embed (R15.1, R15.2, R15.6)

- The Page embeds exactly: `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">`, with `src` pointing to the one static Locked_Frame document on the app's own origin.
- The sandbox attribute holds the single token `allow-scripts`. Never add `allow-same-origin`, `allow-popups`, `allow-popups-to-escape-sandbox`, `allow-top-navigation` (or any variant), `allow-forms`, `allow-downloads`, `allow-modals` or any other token.
- Add no other permission-granting attributes (`allow`, `srcdoc`, `credentialless` changes and the like).
- The Locked_Frame document is byte-identical for every creature. Creature code never goes into the document, its URL or its query string.

## Frame_Policy (R15.3, R15.4, R15.5, R15.7)

The Locked_Frame is served with this response header, verbatim:

```
Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'sha256-HASH'; script-src-attr 'none'; style-src 'sha256-HASH'; img-src data:; connect-src 'none'; worker-src blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; media-src 'none'
```

- The first `HASH` is the SHA-256 of the frame's own inline script; the second is the SHA-256 of its own inline stylesheet. No other hashes, nonces, hosts, `'unsafe-*'` keywords or schemes.
- The header is delivered by `public/_headers` on the frame's path. Never deliver it with a `<meta>` tag: a meta tag cannot carry `sandbox` or `frame-ancestors`.
- The frame document has exactly one inline script and one inline stylesheet, and loads no external scripts, styles, fonts or images. Images arrive only as `data:` URLs.
- `scripts/check-csp-hashes.ts` fails the build when the hashes in `_headers` differ from the frame's inline script or stylesheet (it prints expected and actual), or when the iframe sandbox attribute or the policy contains any token beyond those above (it names the token).

## Creature_Worker isolation (R16.1, R16.2, R16.5, R16.7)

- On each Execution the frame builds `new Worker(URL.createObjectURL(new Blob([harnessSource + creatureCode])))`. The Blob is the Harness source followed by the Creature_Code, nothing else.
- Creature code runs only inside that Creature_Worker. Never run it on the frame's own thread or the Page's thread, and never through `eval`, `new Function`, `<script>` insertion or `srcdoc`.
- One fresh Creature_Worker per Execution (`setup`+`view`, or `on`+`view`). Never reuse a worker across Executions.
- Watchdog: if an Execution has not finished 10 seconds after the worker started, the frame calls `terminate()` and reports a timeout fault. Never lengthen or disable it.
- When an Execution finishes, the frame terminates its worker.
- If an engine cannot start the Blob worker, show the in-character "this creature can't wake up in this browser" message outside the frame. Do not weaken the sandbox to make it start.

## Harness stubs (R16.3, R16.4, R16.6)

Before creature code loads, the Harness replaces each of these with a stub that does nothing except report a fault, then freezes the replacement so creature code cannot restore the original:

- Network and loading: `fetch`, `XMLHttpRequest`, `importScripts`, dynamic `import()`, `WebSocket`, `EventSource`, nested `Worker` (and `SharedWorker` where present).
- Timers: `setTimeout`, `setInterval`.
- Code from strings: `eval`, `Function` (including `new Function`).
- DOM: any DOM global, such as `document`, `window`, `HTMLElement` or `Node`. A worker has no DOM, but any reference is still reported as a fault.

Also before creature code loads:

- `Math.random` becomes a seeded xorshift PRNG with one fixed seed.
- `Date.now` and `new Date()` return one fixed instant.
- Both overrides are frozen. Every Execution and every replay sees the same randomness and time.
- Thrown errors and unhandled rejections are caught in the worker and reported as data: error type, message capped at 2,000 characters, and the running creature function name.
- `setup` and `on` state is accepted only if it survives `JSON.stringify` then `JSON.parse` unchanged.

The CSP (`connect-src 'none'`, `worker-src blob:`, `default-src 'none'`) is the backstop. The stubs make violations legible as faults. Keep both; never drop one because the other exists.

## Page and frame channel (R17.1–R17.6)

- On load the frame posts `"ready"` to its parent.
- The Page accepts `"ready"` only when `event.source === iframe.contentWindow` and `event.origin === "null"`. It then transfers exactly one `MessagePort`.
- The Page ignores every other window message: wrong source, wrong origin, a second `"ready"`, or anything arriving after the Port is transferred.
- After the transfer, all traffic between Page and frame goes over the Port only. No further `window.postMessage` in either direction.
- Port messages are data only: `init`, `exec`, `fetch`, `fetchResult`, `result`, `fault`. Never send functions, code to evaluate in the Page, or HTML.
- When a creature calls `alive.fetch("A")` or `alive.fetch("B")`, the frame forwards a `fetch` request; the Page records it in the Fetch_Log before answering with the matching Trimmed_Sample.
- The Page hands the frame every Trimmed_Sample and image `data:` URL the creature needs, so the frame never needs the network.
- The Page never trusts a verdict, score or claim sent from the frame. The Verdict_Engine uses only the Page's own Fetch_Log, Block_Checker results and fault reports.

## Renderer and page-owned UI (R32.3, R33.2, R33.3, R40.4)

- The Renderer writes all Block text with `textContent` only. Never `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` or attribute-built markup.
- Image Blocks use only the `data:` URL the Page supplied for that Block's `src`, with the Block's alt text.
- Verdict badges, the ALIVE celebration, burial scenes, credit lines, fossil labels, the Report_Button and every message live in the Page, outside the frame.

## Server outbound requests (R11.1–R11.5, R12.1–R12.3)

- The Fetcher requests only the fixed URLs and second URLs stored in the Catalog. It takes Catalog ids from the browser and ignores any URL, host or path in the request body, query string or headers.
- `assertCatalogUrl(url, run)` is the only path to `fetch` for upstream data. `assertMediaUrl(url, run)` is the only path to `fetch` for images. No other code in `packages/worker/src/**` calls `fetch` on an upstream, except the OpenRouter client with its fixed endpoint.
- The Media_Proxy fetches an image only when its host is in the Allowed_Image_Hosts of a Catalog_Entry in the Run and its exact URL appears in a Trimmed_Sample the Server fetched for that Run. Otherwise it returns 403 without any upstream request.
- Every upstream request has a 4 s abort and the polite User-Agent naming IT'S ALIVE! with a contact URL. Media responses that are not an image content type or exceed 1.5 MB are refused and nothing is stored.
- The OpenRouter key comes only from the `OPENROUTER_API_KEY` runtime secret. It never appears in logs, responses, error messages, Tombstones, Bundles, the front-end bundle or the repository.

## Phase 0 Node sandbox runner (`tools/phase0/sandbox-runner*`)

- The pin is Node 26.13.1 (`.nvmrc`, user-approved on 29 Nov 2026), where `--permission` with no grants also denies the network, including Unix domain sockets (CVE-2026-21636 fixed). See `docs/node-permission-model.md` and `npm run probe:permission`. The runner refuses to start a child on any older Node. Network denial by the permission model is one layer; never drop the other layers because it exists.
- Each Execution runs in a fresh child process started with an empty environment (`env: {}`), so `OPENROUTER_API_KEY` and every other secret are absent from the model code's environment. Never pass `process.env` or any part of it through. The only tolerated names are the ones the platform injects into every child, each only on its own platform (`osInjectedEnv` in `sandbox-runner.ts`): on macOS `__CF_USER_TEXT_ENCODING`; on Windows the 11 names libuv adds (`HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `PATH`, `SYSTEMDRIVE`, `SYSTEMROOT`, `TEMP`, `USERDOMAIN`, `USERNAME`, `USERPROFILE`, `WINDIR`; user-approved on 3 Dec 2026); on Linux none.
- The child runs with `--permission` and no `--allow-*` grant of any kind (no file system, child-process, worker, network, WASI, inspector or addon grant), plus `--disallow-code-generation-from-strings`, `--no-addons`, `--max-old-space-size=128` and `--experimental-vm-modules` (only so the child's own `importModuleDynamically` callback can report and refuse dynamic `import()`; creature code gets no loader). Its entry is passed with `-e`, so it needs no file-read grant.
- Before creature code is sent, the child reports its permission scopes, Node version and environment names, and the parent refuses to continue unless every scope is denied and the environment holds nothing but the platform's tolerated names.
- Creature code runs inside a `vm` context in the child that holds only JavaScript intrinsics, a no-op `console` and the Harness host endpoint, with string code generation and WebAssembly disabled. No Node global (`process`, `require`, `module`, `Buffer`, `setImmediate`, `fetch`, `WebSocket`) is put into it. The context loads the same Harness string the frame uses, then the Creature_Code, as one script.
- The parent kills the child with SIGKILL 10 s after it started and reports a timeout fault. The parent records every `alive.fetch` in the Fetch_Log before answering, validates every Harness message, and caps each frame (1 MiB), total output (4 MiB) and stderr (16 KiB).
