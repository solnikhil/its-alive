// The Fetcher's D1 statements and constants (task 11.1; R4.2, R4.5, R10.6),
// against the node:sqlite D1. The end-to-end behaviour through /api/run is
// in run.test.ts.

import { CATALOG, getCatalogEntry, trimSample } from "@its-alive/shared";
import { baselineSamples } from "@its-alive/shared/catalog-samples";
import { describe, expect, it } from "vitest";
import { migratedNodeD1 } from "../test/node-d1.ts";
import { Budget, Db } from "./db.ts";
import { claimHostStatement, fossilWriteStatement, HOST_MINUTE_CAPS, HOST_WINDOW_MS, JOKEAPI_REQUESTS_PER_MINUTE, SAMPLE_CACHE_LIFETIME_MS, upstreamHost } from "./fetcher.ts";

async function db(): Promise<{ d1: D1Database; db: Db }> {
  const d1 = await migratedNodeD1();
  return { d1, db: new Db(d1, new Budget(), () => Date.parse("2026-12-01T00:00:00Z")) };
}

async function claim(target: Db, host: string, now: number): Promise<boolean> {
  const [result] = await target.write(claimHostStatement(host, now));
  return (result?.meta.changes ?? 0) > 0;
}

describe("constants", () => {
  it("caps only JokeAPI's host, at 120 a minute", () => {
    const jokes = getCatalogEntry("jokeapi");
    expect([...HOST_MINUTE_CAPS]).toEqual([[upstreamHost(jokes?.url ?? ""), JOKEAPI_REQUESTS_PER_MINUTE]]);
    expect(JOKEAPI_REQUESTS_PER_MINUTE).toBe(120);
    expect(HOST_WINDOW_MS).toBe(60_000);
    expect(SAMPLE_CACHE_LIFETIME_MS).toBe(600_000);
  });

  it("keys hosts with their port, so http and https share a host only when the authority matches", () => {
    expect(upstreamHost("https://v2.jokeapi.dev/joke/Any")).toBe("v2.jokeapi.dev");
    expect(upstreamHost("http://numbersapi.com/42?json")).toBe("numbersapi.com");
    expect(upstreamHost("https://example.test:8443/x")).toBe("example.test:8443");
  });

  it("finds every Live_Card's Fossil trimmable by its own fields, so the fossil answers in tests are real shapes", () => {
    for (const entry of CATALOG.filter((e) => e.alive)) {
      const trimmed = trimSample(entry, baselineSamples(entry.id)?.fossil);
      expect(trimmed.ok, entry.id).toBe(true);
    }
  });
});

describe("claimHostStatement (R4.2, R4.5)", () => {
  it("claims a new host, then refuses it for 1 s, then claims it again", async () => {
    const { db: target } = await db();
    expect(await claim(target, "a.test", 10_000)).toBe(true);
    expect(await claim(target, "a.test", 10_999)).toBe(false);
    expect(await claim(target, "b.test", 10_999)).toBe(true);
    expect(await claim(target, "a.test", 11_000)).toBe(true);
  });

  it("refuses a second claim on one host in the same batch", async () => {
    const { db: target } = await db();
    const results = await target.write(claimHostStatement("a.test", 5000), claimHostStatement("a.test", 5000));
    expect(results.map((result) => result.meta.changes)).toEqual([1, 0]);
  });

  it("counts JokeAPI requests per one-minute window and refuses the 121st", async () => {
    const { d1, db: target } = await db();
    const host = upstreamHost(getCatalogEntry("jokeapi")?.url ?? "");
    const start = 1_000_000;
    expect(await claim(target, host, start - 5000)).toBe(true);
    // Fill the current window to one below the cap, as 119 earlier requests would.
    await d1.prepare("UPDATE host_last_request SET minute_window_start = ?1, minute_count = ?2, last_request_at = ?1 WHERE host = ?3").bind(start, 119, host).run();
    expect(await claim(target, host, start + 1000)).toBe(true);
    expect(await d1.prepare("SELECT minute_count FROM host_last_request WHERE host = ?1").bind(host).first("minute_count")).toBe(120);
    expect(await claim(target, host, start + 2000)).toBe(false);
    expect(await claim(target, host, start + HOST_WINDOW_MS - 1)).toBe(false);
    expect(await claim(target, host, start + HOST_WINDOW_MS)).toBe(true);
    expect(await d1.prepare("SELECT minute_window_start, minute_count FROM host_last_request WHERE host = ?1").bind(host).first()).toEqual({
      minute_window_start: start + HOST_WINDOW_MS,
      minute_count: 1,
    });
  });

  it("does not cap other hosts per minute", async () => {
    const { d1, db: target } = await db();
    await d1.prepare("INSERT INTO host_last_request VALUES ('dog.ceo', 0, 0, 100000)").run();
    expect(await claim(target, "dog.ceo", 1000)).toBe(true);
  });
});

describe("fossilWriteStatement (R10.6)", () => {
  it("writes a first Fossil, refuses one younger than a cache lifetime later, accepts one a lifetime later", async () => {
    const { d1, db: target } = await db();
    const read = (): Promise<unknown> => d1.prepare("SELECT sample_json, fetched_at FROM fossils WHERE entry_id = 'dog-ceo'").first();
    await target.write(fossilWriteStatement("dog-ceo", { message: "one" }, 1000));
    expect(await read()).toEqual({ sample_json: '{"message":"one"}', fetched_at: 1000 });
    await target.write(fossilWriteStatement("dog-ceo", { message: "two" }, 1000 + SAMPLE_CACHE_LIFETIME_MS - 1));
    expect(await read()).toEqual({ sample_json: '{"message":"one"}', fetched_at: 1000 });
    await target.write(fossilWriteStatement("dog-ceo", { message: "three" }, 1000 + SAMPLE_CACHE_LIFETIME_MS));
    expect(await read()).toEqual({ sample_json: '{"message":"three"}', fetched_at: 1000 + SAMPLE_CACHE_LIFETIME_MS });
  });
});
