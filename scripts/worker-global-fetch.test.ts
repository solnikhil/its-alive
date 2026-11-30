// Static check for sandbox-rules.md "Server outbound requests": no module in
// packages/worker/src calls the platform's global `fetch` except the
// Fetcher (fetcher.ts) and the Media_Proxy (media.ts), each of which
// reaches it only behind its outbound guard, and the OpenRouter client's
// path (openrouter-fetch.ts, task 18.1), which reaches only the fixed
// endpoint. Everything else that needs the network takes an injected,
// budgeted fetch.

import { readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findGlobalFetchUses, programFor } from "./lib/global-fetch.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workerSrc = join(root, "packages/worker/src");
const tsconfig = join(root, "packages/worker/tsconfig.json");

/** The only Worker modules that may reach the global fetch, with the guard each sits behind. */
const ALLOWED = new Map([
  ["packages/worker/src/fetcher.ts", "assertCatalogUrl"],
  ["packages/worker/src/media.ts", "assertMediaUrl"],
  ["packages/worker/src/openrouter-fetch.ts", "assertOpenRouterUrl"],
]);

function workerSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = join(dir, item.name);
    if (item.isDirectory()) return workerSourceFiles(path);
    return item.name.endsWith(".ts") && !item.name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("global fetch in packages/worker/src", () => {
  it("is referenced only by fetcher.ts, media.ts and openrouter-fetch.ts, once each", { timeout: 60_000 }, () => {
    const files = workerSourceFiles(workerSrc);
    expect(files.length).toBeGreaterThan(10);
    const uses = findGlobalFetchUses(programFor(tsconfig), files).map((use) => `${relative(root, use.file)}:${use.line}: ${use.text}`);
    expect(uses.map((use) => use.split(":")[0])).toEqual([...ALLOWED.keys()]);
  });

  it("finds every way of reaching the global, and nothing else named fetch", { timeout: 60_000 }, () => {
    const probe = join(workerSrc, "__global_fetch_probe__.ts");
    const source = [
      'const direct = fetch("https://a.test/");', // 1
      "const viaGlobalThis = globalThis.fetch;", // 2
      "const viaSelf = self.fetch;", // 3
      "const alias = fetch;", // 4
      "const shorthand = { fetch };", // 5
      'const indexed = globalThis["fetch"];', // 6
      "declare const env: { ASSETS: Fetcher };",
      'const method = env.ASSETS.fetch("https://a.test/");',
      "function local(fetch: (u: string) => void): void { fetch('x'); }",
      "const named = { fetch: (u: string) => u };",
      'named.fetch("x");',
      "function shadow(self: { fetch(): void }): void { self.fetch(); }",
      "export { direct, viaGlobalThis, viaSelf, alias, shorthand, indexed, method, local, shadow };",
    ].join("\n");
    const program = programFor(tsconfig, new Map([[probe, source]]));
    expect(findGlobalFetchUses(program, [probe]).map((use) => use.line)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("names the guard each allowed module sits behind", async () => {
    const { readFile } = await import("node:fs/promises");
    for (const [file, guard] of ALLOWED) expect(await readFile(join(root, file), "utf8"), file).toContain(`${guard}(`);
  });
});
