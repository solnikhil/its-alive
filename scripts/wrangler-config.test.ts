// The root wrangler.toml (task 10.1), read by Wrangler's own config reader
// so the checks see exactly what `wrangler dev` and `wrangler deploy` see
// (R13.8, R29.1, R29.3, R41.1).

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";
import { describe, expect, it } from "vitest";
import { readModelConfig } from "./lib/model-config.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = resolve(root, "wrangler.toml");
const config = unstable_readConfig({ config: configPath });
const text = readFileSync(configPath, "utf8");
const SECRETS = ["OPENROUTER_API_KEY", "IP_SALT"];

describe("wrangler.toml", () => {
  it("names the Worker and points main at the Worker entry", () => {
    expect(config.name).toBe("its-alive");
    expect(config.main).toBe(resolve(root, "packages/worker/src/index.ts"));
  });

  it("uses compatibility_date 2026-11-17 or later, so request.signal fires on disconnect (R13.8)", () => {
    expect(config.compatibility_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((config.compatibility_date ?? "") >= "2026-11-17").toBe(true);
  });

  it("serves the Vite build of the Page as static assets, with only /api/* reaching the Worker first (R41.1)", () => {
    expect(config.assets).toMatchObject({ directory: "packages/page/dist", binding: "ASSETS", run_worker_first: ["/api/*"] });
    const vite = readFileSync(resolve(root, "packages/page/vite.config.ts"), "utf8");
    expect(vite).toMatch(/outDir:\s*"dist"/);
  });

  it("serves frame.html on /frame and unknown paths with the Page (task 13.1)", () => {
    expect(config.assets).toMatchObject({ html_handling: "auto-trailing-slash", not_found_handling: "single-page-application" });
  });

  it("binds the one D1 database as DB with migrations/ (R27.1)", () => {
    expect(config.d1_databases).toHaveLength(1);
    expect(config.d1_databases[0]).toMatchObject({ binding: "DB", database_name: "its-alive", migrations_dir: "migrations" });
  });

  it("sets MODEL_ID from config/model.json and has no other var (R29.3)", () => {
    const { modelId } = readModelConfig(resolve(root, "config/model.json"));
    expect(config.vars).toEqual({ MODEL_ID: modelId ?? "" });
  });

  it("declares OPENROUTER_API_KEY and IP_SALT as required secrets only, never with a value (R29.1, R29.2)", () => {
    expect(config.secrets?.required).toEqual(SECRETS);
    for (const name of SECRETS) {
      expect(Object.keys(config.vars)).not.toContain(name);
      // No assignment of the name anywhere in the file, commented or not.
      expect(text).not.toMatch(new RegExp(`${name}\\s*=`));
    }
    expect(text).not.toMatch(/sk-or-/);
  });

  it("schedules the abandoned-run sweep (R23.5)", () => {
    expect(config.triggers.crons).toEqual(["*/5 * * * *"]);
  });

  it("keeps the custom-domain route a commented placeholder until the approved first deploy", () => {
    expect(config.routes).toBeUndefined();
    expect(config.route).toBeUndefined();
    expect(text).toMatch(/^# routes = \[/m);
  });

  it("matches the bindings the Worker's WorkerEnv declares", () => {
    const env = readFileSync(resolve(root, "packages/worker/src/env.ts"), "utf8");
    const declared = [...env.matchAll(/^\s+readonly ([A-Z_]+)\??:/gm)].map((match) => match[1]).sort();
    const configured = [
      config.assets?.binding,
      ...config.d1_databases.map((database) => database.binding),
      ...Object.keys(config.vars),
      ...(config.secrets?.required ?? []),
    ].sort();
    expect(declared).toEqual(configured);
  });
});
