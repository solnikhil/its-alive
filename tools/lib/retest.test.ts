import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getCatalogEntry, UPSTREAM_USER_AGENT, type CatalogEntry, type DeadCardTestRecord, type FossilTestRecord } from "@its-alive/shared";
import { describeFetchError, formatReport, HostSpacer, retestEntry, systemClock, type Clock } from "./retest.ts";

// A clock whose sleep advances time instantly, so spacing is observable
// without waiting.
function fakeClock(): Clock & { readonly sleeps: number[] } {
  let t = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => new Date("2026-11-29T12:00:00.000Z"),
    monotonicMs: () => t,
    sleep: (ms) => {
      sleeps.push(ms);
      t += ms;
      return Promise.resolve();
    },
  };
}

interface Seen {
  readonly url: string;
  readonly userAgent: string | null;
  readonly hasSignal: boolean;
}

/** A fetch answering from a URL -> Response table and recording each request. */
function tableFetch(table: Readonly<Record<string, () => Response | Promise<Response>>>, seen: Seen[] = []): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seen.push({ url, userAgent: new Headers(init?.headers).get("user-agent"), hasSignal: init?.signal instanceof AbortSignal });
    const answer = table[url];
    if (answer === undefined) return Promise.reject(new TypeError("fetch failed", { cause: new Error(`no route for ${url}`) }));
    return Promise.resolve(answer());
  };
}

const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`test setup: no entry ${id}`);
  return found;
}

const dog = entry("dog-ceo");
const quotable = entry("quotable");

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "retest-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function options(fetcher: typeof fetch, clock: Clock = fakeClock()) {
  // entriesPath points nowhere: these tests never pass updateAlive, so it must never be read.
  return { fossilDir: dir, entriesPath: join(dir, "no-entries.ts"), updateAlive: false, fetch: fetcher, clock };
}

describe("retestEntry", () => {
  it("writes the Fossil, Second_Sample and test record when both URLs answer with every field", async () => {
    const seen: Seen[] = [];
    const fetch = tableFetch(
      {
        [dog.url]: () => json({ message: "https://images.dog.ceo/breeds/beagle/1.jpg", status: "success" }),
        [dog.secondUrl]: () => json({ message: "https://images.dog.ceo/breeds/pug/2.jpg", status: "success" }),
      },
      seen,
    );
    const clock = fakeClock();
    const report = await retestEntry(dog, options(fetch, clock));

    expect(report.fossilRefreshed).toBe(true);
    expect(report.asExpected).toBe(true);
    expect(report.requests.map((r) => [r.role, r.httpStatus, r.ok])).toEqual([
      ["fixed", 200, true],
      ["second", 200, true],
    ]);
    expect(seen.map((s) => s.url)).toEqual([dog.url, dog.secondUrl]);
    expect(seen.every((s) => s.userAgent === UPSTREAM_USER_AGENT && s.hasSignal)).toBe(true);
    // Same host twice: the second request waited the full 1 s gap (R4.2).
    expect(clock.sleeps).toEqual([1000]);

    const fossil = await readFile(join(dir, "dog-ceo.fossil.json"), "utf8");
    const second = await readFile(join(dir, "dog-ceo.second.json"), "utf8");
    expect(JSON.parse(fossil)).toEqual({ message: "https://images.dog.ceo/breeds/beagle/1.jpg" });
    expect(JSON.parse(second)).toEqual({ message: "https://images.dog.ceo/breeds/pug/2.jpg" });
    const record = JSON.parse(await readFile(join(dir, "dog-ceo.tested.json"), "utf8")) as FossilTestRecord;
    expect(record.testedAt).toBe("2026-11-29T12:00:00.000Z");
    expect(record.fossil.sha256).toBe(createHash("sha256").update(fossil).digest("hex"));
    expect(record.second.sha256).toBe(createHash("sha256").update(second).digest("hex"));
    // No temporaries left behind.
    expect((await readdir(dir)).sort()).toEqual(["dog-ceo.fossil.json", "dog-ceo.second.json", "dog-ceo.tested.json"]);

    const printed = formatReport(report);
    expect(printed).toContain("dog-ceo");
    expect(printed).toMatch(/HTTP 200\s+\d+ ms/);
    expect(printed).toContain("Fossil refreshed: yes");
  });

  it.each([
    ["an error status", () => new Response("oops", { status: 500, statusText: "Internal Server Error" }), "HTTP 500 Internal Server Error"],
    ["invalid JSON", () => new Response("<html>", { status: 200 }), "invalid JSON"],
    ["a missing field", () => json({ status: "success" }), 'missing field "message"'],
  ])("keeps existing files and reports the real error on %s", async (_label, second, error) => {
    await writeFile(join(dir, "dog-ceo.fossil.json"), "OLD FOSSIL");
    await writeFile(join(dir, "dog-ceo.second.json"), "OLD SECOND");
    const fetch = tableFetch({ [dog.url]: () => json({ message: "https://images.dog.ceo/a.jpg" }), [dog.secondUrl]: second });
    const report = await retestEntry(dog, options(fetch));

    expect(report.fossilRefreshed).toBe(false);
    expect(report.asExpected).toBe(false);
    const failed = report.requests[1];
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error).toContain(error);
    expect(await readFile(join(dir, "dog-ceo.fossil.json"), "utf8")).toBe("OLD FOSSIL");
    expect(await readFile(join(dir, "dog-ceo.second.json"), "utf8")).toBe("OLD SECOND");
    expect(await readdir(dir)).not.toContain("dog-ceo.tested.json");
    // The re-test disagrees with the alive flag; the flag is reported, not changed (R7.4).
    expect(report.aliveFlagUpdated).toBe(false);
    expect(report.notes.join("\n")).toContain("MISMATCH");
  });

  it("abandons a request that outlives the time limit", async () => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason as Error);
        });
      });
    // The real clock, so the real AbortSignal timer fires.
    const report = await retestEntry(dog, { ...options(hang, systemClock), timeoutMs: 20, spacer: new HostSpacer(fakeClock()) });
    const [fixed] = report.requests;
    expect(fixed.ok).toBe(false);
    if (!fixed.ok) {
      expect(fixed.error).toBe("timed out after 0.02 s");
      expect(fixed.httpStatus).toBeUndefined();
    }
    expect(await readdir(dir)).toEqual([]);
  });

  it("refuses to save a Second_Sample identical to the Fossil", async () => {
    const same = () => json({ message: "https://images.dog.ceo/same.jpg" });
    const report = await retestEntry(dog, options(tableFetch({ [dog.url]: same, [dog.secondUrl]: same })));
    expect(report.retestAlive).toBe(true);
    expect(report.fossilRefreshed).toBe(false);
    expect(report.notes.join("\n")).toContain("identical");
    expect(await readdir(dir)).toEqual([]);
  });

  it("records a failing Dead_Card's real errors in its dead record and writes no Fossil", async () => {
    const fetch = tableFetch({ [quotable.secondUrl]: () => new Response("gone", { status: 404, statusText: "Not Found" }) });
    const report = await retestEntry(quotable, options(fetch));
    expect(report.retestAlive).toBe(false);
    expect(report.asExpected).toBe(true);
    expect(report.deadRecordWritten).toBe(true);
    expect(report.notes).toEqual([]);
    expect(await readdir(dir)).toEqual(["quotable.dead.json"]);
    const record = JSON.parse(await readFile(join(dir, "quotable.dead.json"), "utf8")) as DeadCardTestRecord;
    expect(record).toEqual({
      entryId: "quotable",
      testedAt: "2026-11-29T12:00:00.000Z",
      fixed: { url: quotable.url, responseMs: 0, error: `fetch failed: no route for ${quotable.url}` },
      second: { url: quotable.secondUrl, httpStatus: 404, responseMs: 0, error: "HTTP 404 Not Found" },
    });
    expect(formatReport(report)).toContain("dead record written: quotable.dead.json");
  });

  it("reports a Dead_Card that answers again without writing a Fossil", async () => {
    const answer = (content: string) => () => json({ content, author: "Ada" });
    const fetch = tableFetch({ [quotable.url]: answer("one"), [quotable.secondUrl]: answer("two") });
    const report = await retestEntry(quotable, options(fetch));
    expect(report.retestAlive).toBe(true);
    expect(report.aliveFlagUpdated).toBe(false);
    expect(report.asExpected).toBe(false);
    expect(report.notes.join("\n")).toMatch(/MISMATCH[\s\S]*Dead_Card keeps no Fossil/);
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("describeFetchError", () => {
  it("keeps every message in the cause chain with its error code", () => {
    const cause = Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" });
    expect(describeFetchError(new TypeError("fetch failed", { cause }), 4000)).toBe(
      "fetch failed: certificate has expired (CERT_HAS_EXPIRED)",
    );
  });

  it("names the time limit for a timeout", () => {
    expect(describeFetchError(new DOMException("aborted", "TimeoutError"), 4000)).toBe("timed out after 4 s");
  });
});
