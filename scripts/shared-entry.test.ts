import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The Worker imports the root entry of @its-alive/shared. Parse_Check needs
// acorn and is published only on the `./parse-check` subpath, so nothing
// reachable from the root entry may import parse-check.ts or acorn.
const sharedIndex = resolve(dirname(fileURLToPath(import.meta.url)), "../packages/shared/src/index.ts");

const specifierPattern = /(?:import|export)\s[^;]*?\sfrom\s*["']([^"']+)["']|import\s*\(?\s*["']([^"']+)["']/g;

/** Files reachable from `entry` through relative imports, plus every bare specifier they use. */
function moduleGraph(entry: string): { files: string[]; bareImports: string[] } {
  const files = new Set<string>();
  const bareImports = new Set<string>();
  const pending = [entry];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    for (const match of readFileSync(file, "utf8").matchAll(specifierPattern)) {
      const spec = match[1] ?? match[2];
      if (spec === undefined) continue;
      if (spec.startsWith(".")) pending.push(resolve(dirname(file), spec));
      else bareImports.add(spec);
    }
  }
  return { files: [...files], bareImports: [...bareImports] };
}

describe("@its-alive/shared root entry module graph", () => {
  const graph = moduleGraph(sharedIndex);

  it("reaches the shared modules it re-exports", () => {
    expect(graph.files.some((f) => f.endsWith("block-checker.ts"))).toBe(true);
  });

  it("does not reach parse-check.ts", () => {
    expect(graph.files.filter((f) => f.endsWith("parse-check.ts"))).toEqual([]);
  });

  it("does not import acorn", () => {
    expect(graph.bareImports.filter((s) => s === "acorn" || s.startsWith("acorn/"))).toEqual([]);
  });

  it("reaches verdict.ts and imports no bare module at all (no platform API or package)", () => {
    expect(graph.files.some((f) => f.endsWith("verdict.ts"))).toBe(true);
    expect(graph.bareImports).toEqual([]);
  });
});
