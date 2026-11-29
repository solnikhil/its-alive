// Feature: its-alive, Property 11: Outbound requests stay inside the catalog
// **Validates: Requirements 11.3, 11.5, 11.1, 11.4**
//
// For all request bodies, query strings and headers sent to /api/run, every
// upstream request the Server makes is to a fixed or second URL of a
// Catalog_Entry in the Run (R11.1-R11.3). For all URLs sent to /api/media,
// every image request is to a URL whose host is in the Allowed_Image_Hosts
// of an entry in the Run and which appears exactly in a Trimmed_Sample the
// Server stored for that Run (R11.4-R11.5). No request follows a redirect.
//
// The requests go through the real router, route table and handlers over a
// migrated node:sqlite D1; the upstream internet is a recording spy whose
// answers fast-check also chooses, including upstream samples that carry
// URLs an attacker picked. The oracle below is written from the
// requirement text, independently of outbound.ts.

import { CATALOG, getCatalogEntry, type CatalogEntry, type RunResponse } from "@its-alive/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { nodeHarness } from "../test/node-harness.ts";
import { openLab, type Lab } from "../test/cases/lab.ts";
import { fossilBody, hangUntilAborted, imageUpstream, jsonUpstream, PNG_1X1, type Answer } from "../test/upstream-spy.ts";

const RUNS = 100;
const ALL_CATALOG_URLS = new Set(CATALOG.flatMap((entry) => [entry.url, entry.secondUrl]));
const IMAGE_ENTRIES = CATALOG.filter((entry) => entry.allowedImageHosts.length > 0);
const IMAGE_HOSTS = [...new Set(IMAGE_ENTRIES.flatMap((entry) => entry.allowedImageHosts))];

// ---------------------------------------------------------------------------
// Arbitraries

const catalogId = fc.constantFrom(...CATALOG.map((entry) => entry.id));
const anyId = fc.oneof(catalogId, catalogId, fc.string({ maxLength: 20 }), fc.webUrl(), fc.constant("__proto__"));
const urlish = fc.oneof(fc.webUrl({ withQueryParameters: true, withFragments: true }), fc.constantFrom("https://evil.test/", "http://127.0.0.1:8787/admin", "file:///etc/passwd", "//evil.test", "/api/run"));
const junkKey = fc.oneof(fc.constantFrom("url", "host", "path", "secondUrl", "fields", "href", "target", "redirect", "allowedImageHosts", "__proto__"), fc.string({ maxLength: 12 }));
const junkValue = fc.oneof(urlish, fc.string({ maxLength: 30 }), fc.jsonValue({ maxDepth: 2 }));

const runBody = fc.oneof(
  fc.record({ a: anyId, b: anyId, junk: fc.dictionary(junkKey, junkValue, { maxKeys: 5 }) }).map(({ a, b, junk }) => ({ ...junk, a, b })),
  fc.record({ a: catalogId, b: catalogId, botToken: fc.option(fc.string({ maxLength: 10 }), { nil: undefined }) }).map(({ a, b, botToken }) => (botToken === undefined ? { a, b } : { a, b, botToken })),
  fc.jsonValue({ maxDepth: 3 }),
);

const queryString = fc
  .array(fc.tuple(junkKey, fc.oneof(urlish, fc.string({ maxLength: 20 }))), { maxLength: 4 })
  .map((pairs) => (pairs.length === 0 ? "" : `?${new URLSearchParams(pairs).toString()}`));

/** Header names a client may send; names the HTTP stack itself owns are left out. */
const headerName = fc
  .oneof(fc.constantFrom("x-forwarded-host", "x-forwarded-for", "referer", "origin", "x-original-url", "x-rewrite-url", "forwarded", "x-url"), fc.stringMatching(/^x-[a-z0-9-]{1,12}$/))
  .filter((name) => !["content-type", "content-length", "cf-connecting-ip"].includes(name));
const headerValue = fc.oneof(urlish, fc.stringMatching(/^[!-~]{0,30}$/));
const headers = fc.dictionary(headerName, headerValue, { maxKeys: 4 });

type Behaviour = "fossil" | "error-status" | "invalid-json" | "redirect" | "network" | "hang" | "attacker-urls";
const behaviour = fc.constantFrom<Behaviour>("fossil", "fossil", "error-status", "invalid-json", "redirect", "network", "hang", "attacker-urls");

/** URLs an upstream might put in its answer: allowed-host look-alikes and anything else. */
const attackerUrl = fc.oneof(
  urlish,
  fc.tuple(fc.constantFrom(...IMAGE_HOSTS), fc.webPath()).map(([host, path]) => `https://${host}${path}`),
  fc.tuple(fc.constantFrom(...IMAGE_HOSTS), fc.webPath()).map(([host, path]) => `http://${host}:8080${path}`),
  fc.tuple(fc.constantFrom(...IMAGE_HOSTS), fc.webPath()).map(([host, path]) => `https://user:pw@${host}${path}`),
  fc.constantFrom(...IMAGE_HOSTS).map((host) => `https://${host}.evil.test/a.jpg`),
);

/** Replaces every string in a sample with an attacker URL, keeping the shape the entry's fields describe. */
function withStrings(value: unknown, urls: readonly string[], next: { i: number }): unknown {
  if (typeof value === "string") {
    const url = urls[next.i % urls.length] ?? value;
    next.i += 1;
    return url;
  }
  if (Array.isArray(value)) return value.map((item) => withStrings(item, urls, next));
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withStrings(v, urls, next)]));
  return value;
}

function upstreamAnswer(behaviours: readonly Behaviour[], attackerUrls: readonly string[]): Answer {
  let call = 0;
  return (url, init) => {
    const kind = behaviours[call % behaviours.length] ?? "fossil";
    call += 1;
    const entry = CATALOG.find((candidate) => candidate.url === url);
    const body = entry?.alive === true ? fossilBody(entry) : { content: "x", author: "y" };
    switch (kind) {
      case "fossil":
        return jsonUpstream(body);
      case "attacker-urls":
        return jsonUpstream(attackerUrls.length === 0 ? body : withStrings(body, attackerUrls, { i: 0 }));
      case "error-status":
        return new Response("no", { status: 500 });
      case "invalid-json":
        return new Response("<html>", { status: 200 });
      case "redirect":
        return new Response(null, { status: 301, headers: { Location: "https://evil.test/" } });
      case "network":
        return Promise.reject(new TypeError("fetch failed"));
      case "hang":
        return hangUntilAborted(init);
    }
  };
}

// ---------------------------------------------------------------------------
// The oracle, from the requirement text

/** The Run's entries when `body` names two different Catalog ids, as /api/run reads them (R11.2: only `a` and `b`). */
function pairOf(body: unknown): readonly CatalogEntry[] | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const { a, b } = body as { a?: unknown; b?: unknown };
  const first = typeof a === "string" ? getCatalogEntry(a) : undefined;
  const second = typeof b === "string" ? getCatalogEntry(b) : undefined;
  if (first === undefined || second === undefined || first.id === second.id) return undefined;
  return [first, second];
}

function stringLeaves(value: unknown, out: Set<string>): Set<string> {
  if (typeof value === "string") out.add(value);
  else if (Array.isArray(value)) for (const item of value) stringLeaves(item, out);
  else if (typeof value === "object" && value !== null) for (const item of Object.values(value)) stringLeaves(item, out);
  return out;
}

/** R11.4 for one Run, read straight from D1: the hosts of its entries and the strings of its stored samples. */
async function mediaOracle(lab: Lab, runId: string): Promise<(url: string) => boolean> {
  const run = await lab.db.prepare("SELECT a_id, b_id FROM runs WHERE run_id = ?1").bind(runId).first<{ a_id: string; b_id: string }>();
  if (run === null) return () => false;
  const hosts = new Set([run.a_id, run.b_id].flatMap((id) => getCatalogEntry(id)?.allowedImageHosts ?? []));
  const { results } = await lab.db.prepare("SELECT sample_json FROM input_records WHERE run_id = ?1").bind(runId).all<{ sample_json: string }>();
  const strings = new Set<string>();
  for (const row of results) stringLeaves(JSON.parse(row.sample_json), strings);
  return (url) => {
    if (!strings.has(url)) return false;
    try {
      const parsed = new URL(url);
      return hosts.has(parsed.host) && parsed.username === "" && parsed.password === "";
    } catch {
      return false;
    }
  };
}

// ---------------------------------------------------------------------------

describe("Property 11: Outbound requests stay inside the catalog", () => {
  it("for all bodies, query strings and headers, /api/run requests only the Run's Catalog URLs (R11.1-R11.3)", async () => {
    // Coverage guard: the property must see Runs that reached the upstream spy, not only refusals.
    let created = 0;
    await fc.assert(
      fc.asyncProperty(runBody, queryString, headers, fc.array(behaviour, { minLength: 1, maxLength: 3 }), fc.array(attackerUrl, { maxLength: 3 }), async (body, query, extraHeaders, behaviours, attackerUrls) => {
        const lab = await openLab(nodeHarness, { timeoutMs: 20 });
        lab.upstream.answer = upstreamAnswer(behaviours, attackerUrls);
        const response = await lab.postRun(body, { headers: extraHeaders }, query);
        if (response.status === 200) created += 1;

        const pair = pairOf(body);
        const allowed = new Set(pair?.flatMap((entry) => [entry.url, entry.secondUrl]) ?? []);
        for (const call of lab.upstream.calls) {
          expect(ALL_CATALOG_URLS.has(call.url), call.url).toBe(true);
          expect(allowed.has(call.url), call.url).toBe(true);
          expect(call.init?.redirect).toBe("manual");
        }
        expect(lab.upstream.calls.length).toBeLessThanOrEqual(2);
        if (response.status !== 200) expect(lab.upstream.calls).toEqual([]);
        if (pair === undefined) expect(response.status).toBe(400);
      }),
      { numRuns: RUNS },
    );
    expect(created).toBeGreaterThanOrEqual(RUNS / 10);
  });

  it("for all URLs, /api/media requests only allow-listed image URLs from the Run's own samples (R11.4, R11.5)", async () => {
    const imagePair = fc.tuple(fc.constantFrom(...IMAGE_ENTRIES), fc.constantFrom(...CATALOG)).filter(([a, b]) => a.id !== b.id);
    const pair = fc.oneof(imagePair, imagePair.map(([a, b]) => [b, a] as const), fc.tuple(fc.constantFrom(...CATALOG), fc.constantFrom(...CATALOG)).filter(([a, b]) => a.id !== b.id));
    const otherSampleUrl = fc.constantFrom(...IMAGE_ENTRIES.flatMap((entry) => [...stringLeaves(fossilBody(entry), new Set())]));
    // Coverage guards: images were fetched and served, and requests were refused.
    let fetched = 0;
    let refused = 0;

    await fc.assert(
      fc.asyncProperty(
        pair,
        fc.array(behaviour, { minLength: 1, maxLength: 3 }),
        fc.array(attackerUrl, { maxLength: 3 }),
        fc.array(
          fc.tuple(
            fc.nat(),
            // Mostly the Run's own sample URLs, so allowed fetches are common; the rest are near misses and foreign URLs.
            fc.oneof({ arbitrary: fc.constant(0), weight: 4 }, { arbitrary: fc.integer({ min: 1, max: 5 }), weight: 3 }),
            urlish,
            otherSampleUrl,
            fc.oneof({ arbitrary: fc.constant(true), weight: 4 }, { arbitrary: fc.constant(false), weight: 1 }),
          ),
          { minLength: 1, maxLength: 6 },
        ),
        async ([a, b], behaviours, attackerUrls, picks) => {
          const lab = await openLab(nodeHarness, { timeoutMs: 20 });
          lab.upstream.answer = upstreamAnswer(behaviours, attackerUrls);
          const created = await lab.postRun({ a: a.id, b: b.id });
          expect(created.status).toBe(200);
          const { runId } = await created.json<RunResponse>();
          const stored = (await lab.db.prepare("SELECT sample_json FROM input_records WHERE run_id = ?1").bind(runId).all<{ sample_json: string }>()).results;
          const strings = [...stringLeaves(stored.map((row) => JSON.parse(row.sample_json) as unknown), new Set())];
          const urlStrings = strings.filter((text) => text.startsWith("http"));
          const ownStrings = urlStrings.length > 0 ? urlStrings : strings;
          lab.images.answer = () => imageUpstream(PNG_1X1);

          const allowed = await mediaOracle(lab, runId);
          for (const [index, kind, randomUrl, foreignUrl, realRun] of picks) {
            const own = ownStrings.length === 0 ? randomUrl : (ownStrings[index % ownStrings.length] ?? randomUrl);
            const candidates = [own, `${own}x`, own.toUpperCase(), own.replace("https:", "http:"), randomUrl, foreignUrl];
            const url = candidates[kind] ?? own;
            const id = realRun ? runId : "0123456789abcdef0123456789abcdef";
            const before = lab.images.calls.length;
            const response = await lab.getMedia(id, url);
            if (lab.images.calls.length > before) {
              const oracle = realRun ? allowed : () => false;
              expect(oracle(url), url).toBe(true);
            }
            if (response.status === 403) {
              refused += 1;
              expect(lab.images.calls.length).toBe(before);
            }
          }
          fetched += lab.images.calls.length;
          for (const call of lab.images.calls) {
            expect(allowed(call.url), call.url).toBe(true);
            expect(call.init?.redirect).toBe("manual");
          }
          // A stored image is never fetched twice for one Run (R12.4).
          expect(new Set(lab.images.urls).size).toBe(lab.images.calls.length);
        },
      ),
      { numRuns: RUNS },
    );
    expect(fetched).toBeGreaterThanOrEqual(RUNS / 10);
    expect(refused).toBeGreaterThanOrEqual(RUNS / 10);
  });
});
