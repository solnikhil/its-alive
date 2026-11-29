// POST /api/run through the real router (task 11.3), shared by
// src/run.test.ts (Node, node:sqlite D1) and src/run.runtime.test.ts
// (workerd, local D1). Upstreams are the recording spy; nothing reaches the
// network.

import { getCatalogEntry, UPSTREAM_USER_AGENT, type CatalogEntry, type InputOutcome, type RunResponse } from "@its-alive/shared";
import { baselineSamples } from "@its-alive/shared/catalog-samples";
import { beforeEach, describe, expect, it } from "vitest";
import { utcDay, WRITES_DAY_STOP } from "../../src/db.ts";
import { DEAD_CARD_SPACING_RETRIES, JOKEAPI_REQUESTS_PER_MINUTE, SAMPLE_CACHE_LIFETIME_MS, upstreamHost } from "../../src/fetcher.ts";
import { visitorKey } from "../../src/visitor-key.ts";
import { columnsContaining, setWritesToday, writesOn } from "../d1.ts";
import { catalogAnswer, fossilBody, hangForever, hangUntilAborted, jsonUpstream, trimmedFossilBody } from "../upstream-spy.ts";
import { CLIENT_IP, expectApiError, openLab, type Lab, type WorkerHarness } from "./lab.ts";

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`no Catalog entry ${id}`);
  return found;
}

const DOG = entry("dog-ceo");
const MET = entry("met-museum");
const POETRY = entry("poetrydb");
const JOKES = entry("jokeapi");
const QUOTABLE = entry("quotable");
const NUMBERS = entry("numbers-api");

function baseline(e: CatalogEntry): NonNullable<ReturnType<typeof baselineSamples>> {
  const found = baselineSamples(e.id);
  if (found === undefined) throw new Error(`${e.id} has no baseline`);
  return found;
}

async function runOk(lab: Lab, a: CatalogEntry, b: CatalogEntry): Promise<RunResponse> {
  const response = await lab.postRun({ a: a.id, b: b.id });
  expect(response.status).toBe(200);
  return response.json();
}

function records(body: RunResponse): [InputOutcome, InputOutcome] {
  return [body.inputs[0].record, body.inputs[1].record];
}

interface StoredInput {
  slot: string;
  entry_id: string;
  source: string;
  fetched_at: number;
  error_text: string | null;
  sample_json: string;
}

async function storedInputs(lab: Lab, runId: string): Promise<StoredInput[]> {
  const { results } = await lab.db.prepare("SELECT slot, entry_id, source, fetched_at, error_text, sample_json FROM input_records WHERE run_id = ?1 ORDER BY slot").bind(runId).all<StoredInput>();
  return results;
}

async function storedFossil(lab: Lab, id: string): Promise<{ sample_json: string; fetched_at: number } | null> {
  return lab.db.prepare("SELECT sample_json, fetched_at FROM fossils WHERE entry_id = ?1").bind(id).first();
}

async function seedHost(lab: Lab, host: string, row: { last: number; windowStart?: number; count?: number }): Promise<void> {
  await lab.db
    .prepare("INSERT INTO host_last_request (host, last_request_at, minute_window_start, minute_count) VALUES (?1, ?2, ?3, ?4)")
    .bind(host, row.last, row.windowStart ?? row.last, row.count ?? 1)
    .run();
}

async function hostRow(lab: Lab, host: string): Promise<{ last_request_at: number; minute_window_start: number; minute_count: number } | null> {
  return lab.db.prepare("SELECT last_request_at, minute_window_start, minute_count FROM host_last_request WHERE host = ?1").bind(host).first();
}

async function seedFossil(lab: Lab, id: string, sample: unknown, fetchedAt: number): Promise<void> {
  await lab.db.prepare("INSERT INTO fossils (entry_id, sample_json, fetched_at) VALUES (?1, ?2, ?3)").bind(id, JSON.stringify(sample), fetchedAt).run();
}

export function defineRunCases(harness: WorkerHarness): void {
  let lab: Lab;

  beforeEach(async () => {
    lab = await openLab(harness);
    lab.upstream.answer = catalogAnswer([DOG, MET, POETRY, JOKES]);
  });

  describe("a new Run (R9.1, R9.4, R10.1, R10.3, R25.2)", () => {
    it("returns the Run_Id with both live Input_Records, Second_Samples and Credit_Lines", async () => {
      const body = await runOk(lab, DOG, MET);
      expect(body.runId).toMatch(/^[0-9a-f]{32}$/);
      expect(body.inputs).toEqual([
        { record: { entryId: DOG.id, source: "live", sample: trimmedFossilBody(DOG), fetchedAt: lab.clock.iso() }, secondSample: baseline(DOG).second, creditLine: DOG.creditLine },
        { record: { entryId: MET.id, source: "live", sample: trimmedFossilBody(MET), fetchedAt: lab.clock.iso() }, secondSample: baseline(MET).second, creditLine: MET.creditLine },
      ]);
    });

    it("requests both fixed URLs, in parallel, with the polite User-Agent, no redirects and an abort signal (R4.1, R10.1, R10.2)", async () => {
      lab = await openLab(harness, { timeoutMs: 2000 });
      // Neither answer is released until both requests are in flight; a
      // sequential Fetcher would time the first one out.
      let release: () => void = () => undefined;
      const bothAsked = new Promise<void>((resolve) => {
        release = resolve;
      });
      lab.upstream.answer = async (url) => {
        if (lab.upstream.calls.length === 2) release();
        await bothAsked;
        return catalogAnswer([DOG, MET])(url, undefined);
      };
      const body = await runOk(lab, DOG, MET);
      expect(records(body).map((record) => record.source)).toEqual(["live", "live"]);
      expect(lab.upstream.urls.sort()).toEqual([DOG.url, MET.url].sort());
      for (const call of lab.upstream.calls) {
        expect(call.headers.get("User-Agent")).toBe(UPSTREAM_USER_AGENT);
        expect(call.init?.redirect).toBe("manual");
        expect(call.init?.signal).toBeInstanceOf(AbortSignal);
      }
    });

    it("stores the Run and the exact returned Input_Records, keyed by the Visitor_Key and never the IP (R10.8, R25.2, R28.6)", async () => {
      const body = await runOk(lab, DOG, MET);
      const run = await lab.db.prepare("SELECT * FROM runs WHERE run_id = ?1").bind(body.runId).first();
      expect(run).toEqual({
        run_id: body.runId,
        a_id: DOG.id,
        b_id: MET.id,
        created_at: lab.clock.now(),
        state: "open",
        visitor_key: await visitorKey(CLIENT_IP, lab.env.IP_SALT ?? ""),
        published: 0,
      });
      const stored = await storedInputs(lab, body.runId);
      expect(stored.map((row) => [row.slot, row.entry_id, row.source, row.fetched_at, row.error_text])).toEqual([
        ["A", DOG.id, "live", lab.clock.now(), null],
        ["B", MET.id, "live", lab.clock.now(), null],
      ]);
      expect(stored.map((row) => JSON.parse(row.sample_json) as unknown)).toEqual(records(body).map((record) => (record.source === "failed" ? null : record.sample)));
      expect(await columnsContaining(lab.db, CLIENT_IP)).toEqual([]);
    });

    it("issues a different Run_Id for every Run", async () => {
      const ids = new Set<string>();
      for (let i = 0; i < 3; i += 1) {
        ids.add((await runOk(lab, DOG, MET)).runId);
        lab.clock.advance(1000);
      }
      expect(ids.size).toBe(3);
    });
  });

  describe("refused before any upstream request (R9.2, R9.3, R11.2, R27.5)", () => {
    it("names an unknown id with 400 and no upstream request or stored row", async () => {
      const error = await expectApiError(await lab.postRun({ a: DOG.id, b: "pokeapi" }), "unknown-id");
      expect(error).toMatchObject({ field: "b", id: "pokeapi" });
      expect(lab.upstream.calls).toEqual([]);
      expect(await lab.count("runs")).toBe(0);
      expect(await writesOn(lab.db, utcDay(lab.clock.now()))).toBeNull();
    });

    it("refuses the same id twice with 400 same-id", async () => {
      const error = await expectApiError(await lab.postRun({ a: MET.id, b: MET.id }), "same-id");
      expect(error.message).toMatch(/two different cards/);
      expect(lab.upstream.calls).toEqual([]);
    });

    it("refuses at the daily write guard with no upstream request", async () => {
      await setWritesToday(lab.db, WRITES_DAY_STOP, lab.clock.now());
      await expectApiError(await lab.postRun({ a: DOG.id, b: MET.id }), "write-limit-reached");
      expect(lab.upstream.calls).toEqual([]);
    });

    it("refuses a request without the client IP header before any upstream request", async () => {
      const response = await lab.send("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "" },
        body: JSON.stringify({ a: DOG.id, b: MET.id }),
      });
      await expectApiError(response, "invalid-request");
      expect(lab.upstream.calls).toEqual([]);
    });

    it("ignores every URL, host and path in the body, query string and headers (R11.2)", async () => {
      const evil = "https://evil.test/steal?x=1";
      const response = await lab.postRun(
        { a: DOG.id, b: MET.id, url: evil, urls: [evil], host: "evil.test", path: "/etc/passwd", secondUrl: evil, a_url: evil, fields: ["x"] },
        { headers: { Host: "evil.test", "X-Forwarded-Host": "evil.test", Referer: evil, Origin: "https://evil.test", "X-Url": evil } },
        `?url=${encodeURIComponent(evil)}&host=evil.test&path=%2Fetc`,
      );
      expect(response.status).toBe(200);
      expect(lab.upstream.urls.sort()).toEqual([DOG.url, MET.url].sort());
    });
  });

  describe("bot check slot (R9.5)", () => {
    it("is disabled by default and, when configured, gates the Run before any upstream request", async () => {
      const seen: (string | undefined)[] = [];
      lab = await openLab(harness, {
        botCheck: (token) => {
          seen.push(token);
          return Promise.resolve(token === "passed");
        },
      });
      lab.upstream.answer = catalogAnswer([DOG, MET]);
      await expectApiError(await lab.postRun({ a: DOG.id, b: MET.id, botToken: "nope" }), "bot-check-failed");
      await expectApiError(await lab.postRun({ a: DOG.id, b: MET.id }), "bot-check-failed");
      expect(lab.upstream.calls).toEqual([]);
      expect(await lab.count("runs")).toBe(0);
      expect((await lab.postRun({ a: DOG.id, b: MET.id, botToken: "passed" })).status).toBe(200);
      expect(seen).toEqual(["nope", undefined, "passed"]);
    });
  });

  describe("Live_Card fossil fallback (R10.5)", () => {
    const fallbackCases: [string, (lab: Lab) => void, RegExp | string][] = [
      [
        "a request that ignores its abort signal (the deadline still ends it)",
        (l) => {
          l.upstream.answer = (url, init) => (url === DOG.url ? hangForever() : catalogAnswer([MET])(url, init));
        },
        "timed out after 0.1 s",
      ],
      [
        "a request aborted by its signal",
        (l) => {
          l.upstream.answer = (url, init) => (url === DOG.url ? hangUntilAborted(init) : catalogAnswer([MET])(url, init));
        },
        "timed out after 0.1 s",
      ],
      [
        "an error status",
        (l) => {
          l.upstream.answer = (url, init) => (url === DOG.url ? new Response("down", { status: 503, statusText: "Service Unavailable" }) : catalogAnswer([MET])(url, init));
        },
        "HTTP 503 Service Unavailable",
      ],
      [
        "invalid JSON",
        (l) => {
          l.upstream.answer = (url, init) => (url === DOG.url ? new Response("<!doctype html><p>maintenance</p>", { status: 200 }) : catalogAnswer([MET])(url, init));
        },
        /^invalid JSON: /,
      ],
      [
        "a missing field to keep",
        (l) => {
          l.upstream.answer = (url, init) => (url === DOG.url ? jsonUpstream({ status: "success" }) : catalogAnswer([MET])(url, init));
        },
        'missing field "message"',
      ],
      [
        "a redirect, which is not followed",
        (l) => {
          l.upstream.answer = (url, init) => (url === DOG.url ? new Response(null, { status: 302, statusText: "Found", headers: { Location: "https://evil.test/" } }) : catalogAnswer([MET])(url, init));
        },
        "HTTP 302 Found: redirect not followed (only Catalog URLs are requested)",
      ],
      [
        "a network error",
        (l) => {
          l.upstream.answer = (url, init) => (url === DOG.url ? Promise.reject(new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND dog.ceo") })) : catalogAnswer([MET])(url, init));
        },
        "fetch failed: getaddrinfo ENOTFOUND dog.ceo",
      ],
    ];

    for (const [name, arrange, expected] of fallbackCases) {
      it(`returns the repository Fossil with its original fetch time and the real error on ${name}`, async () => {
        arrange(lab);
        const [a, b] = records(await runOk(lab, DOG, MET));
        expect(a).toMatchObject({ entryId: DOG.id, source: "fossil", sample: baseline(DOG).fossil, fetchedAt: baseline(DOG).fossilFetchedAt });
        expect(a.source === "fossil" ? a.errorText : undefined).toMatch(expected);
        expect(b.source).toBe("live");
        expect(lab.upstream.urls.filter((url) => url === DOG.url)).toHaveLength(1);
        expect(await storedFossil(lab, DOG.id)).toBeNull();
      });
    }

    it("prefers a newer Fossil stored in D1 over the repository baseline", async () => {
      const stale = lab.clock.now() - SAMPLE_CACHE_LIFETIME_MS - 1;
      const sample = { message: "https://images.dog.ceo/breeds/beagle/stored.jpg" };
      await seedFossil(lab, DOG.id, sample, stale);
      lab.upstream.answer = (url, init) => (url === DOG.url ? new Response("x", { status: 500, statusText: "Internal Server Error" }) : catalogAnswer([MET])(url, init));
      const [a] = records(await runOk(lab, DOG, MET));
      expect(a).toEqual({ entryId: DOG.id, source: "fossil", sample, fetchedAt: new Date(stale).toISOString(), errorText: "HTTP 500 Internal Server Error" });
    });
  });

  describe("Dead_Card failures carry the real error (R3.2, R10.7)", () => {
    it("returns a failure with the certificate error and no Second_Sample", async () => {
      lab.upstream.answer = (url, init) =>
        url === QUOTABLE.url
          ? Promise.reject(new TypeError("fetch failed", { cause: Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }) }))
          : catalogAnswer([DOG])(url, init);
      const body = await runOk(lab, QUOTABLE, DOG);
      expect(body.inputs[0]).toEqual({
        record: { entryId: QUOTABLE.id, source: "failed", attemptedAt: lab.clock.iso(), errorText: "fetch failed: certificate has expired (CERT_HAS_EXPIRED)" },
        secondSample: null,
        creditLine: QUOTABLE.creditLine,
      });
      const [stored] = await storedInputs(lab, body.runId);
      expect(stored).toMatchObject({ slot: "A", source: "failed", error_text: "fetch failed: certificate has expired (CERT_HAS_EXPIRED)", sample_json: "null" });
    });

    it("reports HTTP 404 and timeouts as they happened", async () => {
      lab.upstream.answer = (url, init) => {
        if (url === NUMBERS.url) return new Response("gone", { status: 404, statusText: "Not Found" });
        if (url === QUOTABLE.url) return hangUntilAborted(init);
        return catalogAnswer([DOG])(url, init);
      };
      const [numbers, quotable] = records(await runOk(lab, NUMBERS, QUOTABLE));
      expect(numbers).toMatchObject({ source: "failed", errorText: "HTTP 404 Not Found" });
      expect(quotable).toMatchObject({ source: "failed", errorText: "timed out after 0.1 s" });
      expect(lab.upstream.urls.sort()).toEqual([NUMBERS.url, QUOTABLE.url].sort());
    });

    it("labels a Dead_Card that answers as live and stores no Fossil for it (R3.3)", async () => {
      lab.upstream.answer = (url, init) => (url === QUOTABLE.url ? jsonUpstream({ content: "Back from the dead", author: "Nobody" }) : catalogAnswer([DOG])(url, init));
      const [a] = records(await runOk(lab, QUOTABLE, DOG));
      expect(a.source).toBe("live");
      expect(await storedFossil(lab, QUOTABLE.id)).toBeNull();
      expect(await storedFossil(lab, DOG.id)).not.toBeNull();
    });
  });

  describe("cache lifetime and stored Fossils (R4.3, R10.6, OD-10)", () => {
    it("serves a live sample younger than 10 minutes from D1 without asking the host, then asks again after", async () => {
      const first = await runOk(lab, DOG, MET);
      const firstFetch = lab.clock.now();
      expect(lab.upstream.calls).toHaveLength(2);
      expect(await storedFossil(lab, DOG.id)).toEqual({ sample_json: JSON.stringify(trimmedFossilBody(DOG)), fetched_at: firstFetch });

      lab.clock.advance(SAMPLE_CACHE_LIFETIME_MS - 1);
      const second = await runOk(lab, DOG, MET);
      expect(lab.upstream.calls).toHaveLength(2);
      expect(records(second)).toEqual(records(first));
      expect(records(second)[0]).toMatchObject({ source: "live", fetchedAt: new Date(firstFetch).toISOString() });

      lab.clock.advance(1);
      const third = await runOk(lab, DOG, MET);
      expect(lab.upstream.calls).toHaveLength(4);
      expect(records(third)[0]).toMatchObject({ source: "live", fetchedAt: lab.clock.iso() });
      expect((await storedFossil(lab, DOG.id))?.fetched_at).toBe(lab.clock.now());
    });

    it("writes an entry's Fossil at most once per cache lifetime", async () => {
      // A stored Fossil younger than the lifetime is a cache hit, so no new
      // sample can replace it; an older one is replaced once.
      const old = lab.clock.now() - SAMPLE_CACHE_LIFETIME_MS;
      await seedFossil(lab, DOG.id, { message: "https://images.dog.ceo/old.jpg" }, old);
      await runOk(lab, DOG, MET);
      expect((await storedFossil(lab, DOG.id))?.fetched_at).toBe(lab.clock.now());
      lab.clock.advance(1000);
      await runOk(lab, DOG, MET);
      expect((await storedFossil(lab, DOG.id))?.fetched_at).toBe(lab.clock.now() - 1000);
      expect(lab.upstream.urls.filter((url) => url === DOG.url)).toHaveLength(1);
    });
  });

  describe("per-host spacing and the JokeAPI cap (R4.2, R4.4, R4.5)", () => {
    it("returns the Fossil, unlabelled with any error, when the host was asked under 1 s ago", async () => {
      await seedHost(lab, upstreamHost(DOG.url), { last: lab.clock.now() - 999 });
      const [a, b] = records(await runOk(lab, DOG, MET));
      expect(a).toEqual({ entryId: DOG.id, source: "fossil", sample: baseline(DOG).fossil, fetchedAt: baseline(DOG).fossilFetchedAt });
      expect(b.source).toBe("live");
      expect(lab.upstream.urls).toEqual([MET.url]);
      expect((await hostRow(lab, upstreamHost(DOG.url)))?.last_request_at).toBe(lab.clock.now() - 999);
    });

    it("asks the host again once 1 s has passed, and records the request time", async () => {
      await seedHost(lab, upstreamHost(DOG.url), { last: lab.clock.now() - 1000 });
      const [a] = records(await runOk(lab, DOG, MET));
      expect(a.source).toBe("live");
      expect((await hostRow(lab, upstreamHost(DOG.url)))?.last_request_at).toBe(lab.clock.now());
    });

    it("keeps two back-to-back Runs on one host at least 1 s apart", async () => {
      await runOk(lab, DOG, POETRY);
      // The cache would answer the second Run; expire it but stay inside 1 s of the host's last request.
      await lab.db.prepare("UPDATE fossils SET fetched_at = fetched_at - ?1").bind(SAMPLE_CACHE_LIFETIME_MS).run();
      lab.clock.advance(500);
      const [a] = records(await runOk(lab, DOG, MET));
      expect(a.source).toBe("fossil");
      expect(lab.upstream.urls.filter((url) => url === DOG.url)).toHaveLength(1);
    });

    it("holds JokeAPI to 120 requests in a minute", async () => {
      const host = upstreamHost(JOKES.url);
      const now = lab.clock.now();
      await seedHost(lab, host, { last: now - 5000, windowStart: now - 30_000, count: JOKEAPI_REQUESTS_PER_MINUTE });
      const [refused] = records(await runOk(lab, JOKES, DOG));
      expect(refused).toMatchObject({ source: "fossil", sample: baseline(JOKES).fossil });
      expect(lab.upstream.urls).toEqual([DOG.url]);
      expect(await hostRow(lab, host)).toEqual({ last_request_at: now - 5000, minute_window_start: now - 30_000, minute_count: 120 });
    });

    it("allows the 120th JokeAPI request of a minute and counts it", async () => {
      const host = upstreamHost(JOKES.url);
      const now = lab.clock.now();
      await seedHost(lab, host, { last: now - 5000, windowStart: now - 30_000, count: JOKEAPI_REQUESTS_PER_MINUTE - 1 });
      const [allowed] = records(await runOk(lab, JOKES, DOG));
      expect(allowed.source).toBe("live");
      expect(await hostRow(lab, host)).toEqual({ last_request_at: now, minute_window_start: now - 30_000, minute_count: 120 });
    });

    it("starts a new JokeAPI minute once the window has passed", async () => {
      const host = upstreamHost(JOKES.url);
      const now = lab.clock.now();
      await seedHost(lab, host, { last: now - 5000, windowStart: now - 60_000, count: 500 });
      const [allowed] = records(await runOk(lab, JOKES, DOG));
      expect(allowed.source).toBe("live");
      expect(await hostRow(lab, host)).toEqual({ last_request_at: now, minute_window_start: now, minute_count: 1 });
    });

    it("makes a Dead_Card wait out the spacing so it still makes a real request (R3.2)", async () => {
      await seedHost(lab, upstreamHost(QUOTABLE.url), { last: lab.clock.now() - 200 });
      lab.upstream.answer = (url, init) => (url === QUOTABLE.url ? new Response("", { status: 521, statusText: "Web Server Is Down" }) : catalogAnswer([DOG])(url, init));
      const start = lab.clock.now();
      const [a] = records(await runOk(lab, QUOTABLE, DOG));
      expect(a).toEqual({ entryId: QUOTABLE.id, source: "failed", attemptedAt: new Date(start + 1000).toISOString(), errorText: "HTTP 521 Web Server Is Down" });
      expect(lab.clock.sleeps).toEqual([1000]);
      expect(lab.upstream.urls.filter((url) => url === QUOTABLE.url)).toHaveLength(1);
    });

    it("reports a Dead_Card host that stays busy instead of breaking the spacing", async () => {
      await seedHost(lab, upstreamHost(QUOTABLE.url), { last: lab.clock.now() + 60_000 });
      const [a] = records(await runOk(lab, QUOTABLE, DOG));
      expect(a).toMatchObject({ source: "failed", errorText: `not requested: ${upstreamHost(QUOTABLE.url)} stayed busy (requests to one host are kept at least 1 s apart); try again` });
      expect(lab.clock.sleeps).toHaveLength(DEAD_CARD_SPACING_RETRIES);
      expect(lab.upstream.urls).toEqual([DOG.url]);
    });
  });

  describe("trimming (R10.3, R10.4)", () => {
    it("keeps only the named fields and caps PoetryDB at 12 lines", async () => {
      const poem = fossilBody(POETRY) as { title: string; author: string; lines: string[]; linecount: string }[];
      const long = [{ ...poem[0], lines: Array.from({ length: 30 }, (_, i) => `line ${i}`), linecount: "30", extra: "dropped" }];
      lab.upstream.answer = (url, init) => (url === POETRY.url ? jsonUpstream(long) : catalogAnswer([DOG])(url, init));
      const [a] = records(await runOk(lab, POETRY, DOG));
      expect(a.source).toBe("live");
      const sample = (a.source === "live" ? a.sample : null) as { lines: string[] }[] | null;
      expect(sample?.[0]?.lines).toHaveLength(12);
      expect(JSON.stringify(sample)).not.toContain("dropped");
      expect(new TextEncoder().encode(JSON.stringify(sample)).length).toBeLessThanOrEqual(1536);
    });
  });
}
