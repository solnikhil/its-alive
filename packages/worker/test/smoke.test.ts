// The smoke script (tools/lib/smoke.ts, task 14.1) run through the real
// Worker fetch handler (src/index.ts) in Node: /api/* goes to the real router
// over the node:sqlite D1, every other path to an ASSETS binding over the
// real built packages/page/dist with its real _headers applied
// (test/node-assets.ts). So this proves the built _headers delivers the
// Frame_Policy verbatim on the frame path, for the frame document the build
// produced. It needs `npm run build` first; the real assets service is
// checked with `npm run worker:dev` + `npm run smoke` (docs/handoff.md).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FRAME_POLICY_TEMPLATE } from "@its-alive/frame/policy";
import { UNKNOWN_ENTRY_ID, runSmoke, type SmokeFetch } from "../../../tools/lib/smoke.ts";
import { parseHeadersFile } from "../../../scripts/lib/headers-file.ts";
import worker from "../src/index.ts";
import { nodeAssets, type NodeAssets } from "./node-assets.ts";
import { migratedNodeD1 } from "./node-d1.ts";
import { nodeExecutionContext, nodeTestEnv } from "./node-env.ts";

const root = join(import.meta.dirname, "../../..");
const dist = join(root, "packages/page/dist");
const BASE = "https://its-alive.test";

let assets: NodeAssets;
let send: SmokeFetch;

beforeAll(async () => {
  for (const file of ["index.html", "frame.html", "_headers"]) {
    if (!existsSync(join(dist, file))) throw new Error(`packages/page/dist/${file} is missing; run \`npm run build\` before this test`);
  }
  assets = nodeAssets(dist);
  const env = nodeTestEnv({ DB: await migratedNodeD1(), ASSETS: assets });
  send = async (input, init) => worker.fetch(new Request(input, init) as Parameters<typeof worker.fetch>[0], env, nodeExecutionContext());
});

describe("the smoke script against the Worker and the built assets", () => {
  it("passes every check", async () => {
    const checks = await runSmoke(BASE, send);
    expect(checks.map((check) => [check.name, check.ok, check.ok ? "" : check.detail])).toEqual([
      ["frame-policy", true, ""],
      ["page-headers", true, ""],
      ["run-unknown-id", true, ""],
      ["gallery", true, ""],
      ["graveyard", true, ""],
      ["bundle-secrets", true, ""],
    ]);
    expect(checks.find((check) => check.name === "run-unknown-id")?.detail).toContain(UNKNOWN_ENTRY_ID);
  });

  it("serves the Frame_Policy line of the built _headers verbatim, and only that CSP, on /frame", async () => {
    const built = readFileSync(join(dist, "_headers"), "utf8");
    expect(built).toBe(readFileSync(join(root, "public/_headers"), "utf8"));
    const frameRule = parseHeadersFile(built).rules.find((rule) => rule.pattern === "/frame");
    const line = frameRule?.entries.find((entry) => entry.kind === "set" && entry.name === "Content-Security-Policy");
    expect(line?.kind).toBe("set");
    const policy = line?.kind === "set" ? line.value : "";

    const response = await send(`${BASE}/frame`, { redirect: "manual" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBe(policy);
    expect(policy.replace(/'sha256-[A-Za-z0-9+/]{43}='/g, "'sha256-HASH'")).toBe(FRAME_POLICY_TEMPLATE);
    expect(await response.text()).toBe(readFileSync(join(dist, "frame.html"), "utf8"));
    expect(response.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    expect(assets.requests).toContain("GET /frame");
  });

  it("redirects /frame.html to /frame, where the policy is served", async () => {
    const response = await send(`${BASE}/frame.html`, { redirect: "manual" });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/frame");
    // The redirect gets the /* headers only; the Frame_Policy rule matches /frame exactly.
    expect(response.headers.get("content-security-policy")).toMatch(/^default-src 'none';/);
  });

  it("serves the Page with the app CSP, not the Frame_Policy, on / and on single-page-app paths", async () => {
    for (const path of ["/", "/gallery"]) {
      const response = await send(`${BASE}${path}`);
      expect(response.status).toBe(200);
      const csp = response.headers.get("content-security-policy") ?? "";
      expect(csp).toMatch(/^default-src 'none';/);
      expect(csp).toContain("frame-ancestors 'none'");
      expect(await response.text()).toBe(readFileSync(join(dist, "index.html"), "utf8"));
    }
  });

  it("never serves _headers itself", async () => {
    const response = await send(`${BASE}/_headers`);
    expect(await response.text()).toBe(readFileSync(join(dist, "index.html"), "utf8"));
  });
});
