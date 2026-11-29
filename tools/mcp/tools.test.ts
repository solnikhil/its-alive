import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CATALOG,
  CATALOG_ENTRIES_FROM_ROOT,
  CATALOG_IDS,
  FOSSIL_DIR_FROM_ROOT,
  getCatalogEntry,
  getWorkedExample,
  scorePair,
  UPSTREAM_USER_AGENT,
  type CatalogEntry,
} from "@its-alive/shared";
import { unknownIdMessage } from "../lib/resurrect-cli.ts";
import { formatReport, retestEntry, type Clock } from "../lib/retest.ts";
import { Morgue, MORGUE_TOOL_NAMES, unknownIdsMessage } from "./tools.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const repoFossilDir = join(repoRoot, FOSSIL_DIR_FROM_ROOT);
const repoEntriesPath = join(repoRoot, CATALOG_ENTRIES_FROM_ROOT);

function entry(id: string): CatalogEntry {
  const found = getCatalogEntry(id);
  if (found === undefined) throw new Error(`test setup: no entry ${id}`);
  return found;
}

// A clock whose sleep advances time instantly, so host spacing is observable without waiting.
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
}

/** An injected fetch answering from a URL -> body table and recording each request. */
function tableFetch(table: Readonly<Record<string, unknown>>, seen: Seen[] = []): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seen.push({ url, userAgent: new Headers(init?.headers).get("user-agent") });
    if (!Object.hasOwn(table, url)) return Promise.reject(new TypeError("fetch failed", { cause: new Error(`no route for ${url}`) }));
    return Promise.resolve(new Response(JSON.stringify(table[url]), { status: 200, headers: { "content-type": "application/json" } }));
  };
}

const dog = entry("dog-ceo");
const dogAnswers = {
  [dog.url]: { message: "https://images.dog.ceo/breeds/beagle/1.jpg", status: "success" },
  [dog.secondUrl]: { message: "https://images.dog.ceo/breeds/pug/2.jpg", status: "success" },
};

const livePairs: (readonly [CatalogEntry, CatalogEntry])[] = [];
const allPairs: (readonly [CatalogEntry, CatalogEntry])[] = [];
for (const [i, a] of CATALOG.entries()) {
  for (const b of CATALOG.slice(i + 1)) {
    allPairs.push([a, b]);
    if (a.alive && b.alive) livePairs.push([a, b]);
  }
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "morgue-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const repoMorgue = (): Morgue => new Morgue({ fossilDir: repoFossilDir, entriesPath: repoEntriesPath });

describe("MORGUE_TOOL_NAMES", () => {
  it("is exactly the four tools of R8.1", () => {
    expect(MORGUE_TOOL_NAMES).toEqual(["list_apis", "inspect_api", "resurrect", "score_pair"]);
  });
});

describe("unknownIdsMessage", () => {
  it("is the CLI's message for one id, naming it and listing every valid id", () => {
    expect(unknownIdsMessage(["nope"])).toBe(unknownIdMessage("nope"));
    expect(unknownIdsMessage(["nope"])).toBe(`Unknown Catalog_Entry id "nope". Valid ids: ${CATALOG_IDS.join(", ")}`);
  });

  it("names every unknown id when there are several", () => {
    expect(unknownIdsMessage(["x", "y"])).toBe(`Unknown Catalog_Entry ids "x", "y". Valid ids: ${CATALOG_IDS.join(", ")}`);
  });

  it("refuses an empty list", () => {
    expect(() => unknownIdsMessage([])).toThrow("at least one id");
  });
});

describe("listApis (R8.2)", () => {
  it("returns every Catalog_Entry in Catalog order with id, name, description, tags and alive flag only", () => {
    const apis = repoMorgue().listApis();
    expect(apis.map((api) => api.id)).toEqual(CATALOG_IDS);
    for (const [index, api] of apis.entries()) {
      const source = CATALOG[index];
      expect(api).toEqual({
        id: source?.id,
        name: source?.name,
        description: source?.description,
        dataTypeTags: source?.dataTypeTags,
        moodTags: source?.moodTags,
        joinTags: source?.joinTags,
        alive: source?.alive,
      });
    }
    expect(apis.filter((api) => api.alive)).toHaveLength(12);
    expect(apis.filter((api) => !api.alive)).toHaveLength(3);
  });
});

describe("inspectApi (R8.3)", () => {
  const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8")) as unknown;

  it("returns a Live_Card's full record, Fossil, Second_Sample, Credit_Line and last test from the repository files", async () => {
    for (const source of CATALOG.filter((e) => e.alive)) {
      const result = await repoMorgue().inspectApi(source.id);
      if (!result.ok) throw new Error(result.error);
      const tested = (await readJson(join(repoFossilDir, `${source.id}.tested.json`))) as { readonly testedAt: string };
      expect(result.value).toEqual({
        entry: source,
        fossil: await readJson(join(repoFossilDir, `${source.id}.fossil.json`)),
        secondSample: await readJson(join(repoFossilDir, `${source.id}.second.json`)),
        creditLine: source.creditLine,
        lastTestedAt: tested.testedAt,
        lastTest: { kind: "tested", record: tested },
      });
    }
  });

  it("returns a Dead_Card with no Fossil or Second_Sample and its dead record as the last test", async () => {
    for (const source of CATALOG.filter((e) => !e.alive)) {
      const result = await repoMorgue().inspectApi(source.id);
      if (!result.ok) throw new Error(result.error);
      const dead = (await readJson(join(repoFossilDir, `${source.id}.dead.json`))) as { readonly testedAt: string };
      expect(result.value).toEqual({
        entry: source,
        fossil: null,
        secondSample: null,
        creditLine: source.creditLine,
        lastTestedAt: dead.testedAt,
        lastTest: { kind: "dead", record: dead },
      });
    }
  });

  it("gives nulls for an entry never tested", async () => {
    const result = await new Morgue({ fossilDir: dir, entriesPath: repoEntriesPath }).inspectApi("dog-ceo");
    expect(result).toEqual({ ok: true, value: { entry: dog, fossil: null, secondSample: null, creditLine: dog.creditLine, lastTestedAt: null, lastTest: null } });
  });

  it("takes the newer of the tested and dead records as the last test", async () => {
    const tested = { entryId: "dog-ceo", testedAt: "2026-11-01T00:00:00.000Z", fossil: {}, second: {} };
    const dead = { entryId: "dog-ceo", testedAt: "2026-11-02T00:00:00.000Z", fixed: {}, second: {} };
    await writeFile(join(dir, "dog-ceo.tested.json"), JSON.stringify(tested));
    await writeFile(join(dir, "dog-ceo.dead.json"), JSON.stringify(dead));
    const morgue = new Morgue({ fossilDir: dir, entriesPath: repoEntriesPath });
    let result = await morgue.inspectApi("dog-ceo");
    expect(result.ok && result.value.lastTest).toEqual({ kind: "dead", record: dead });
    expect(result.ok && result.value.lastTestedAt).toBe(dead.testedAt);

    await writeFile(join(dir, "dog-ceo.tested.json"), JSON.stringify({ ...tested, testedAt: "2026-11-03T00:00:00.000Z" }));
    result = await morgue.inspectApi("dog-ceo");
    expect(result.ok && result.value.lastTest).toEqual({ kind: "tested", record: { ...tested, testedAt: "2026-11-03T00:00:00.000Z" } });
  });

  it("rejects with the file name when a sample is not valid JSON", async () => {
    const path = join(dir, "dog-ceo.fossil.json");
    await writeFile(path, "{ not json");
    await expect(new Morgue({ fossilDir: dir, entriesPath: repoEntriesPath }).inspectApi("dog-ceo")).rejects.toThrow(`${path}: invalid JSON`);
  });

  it("rejects with the file name when a test record is for another entry or has no testedAt", async () => {
    const path = join(dir, "dog-ceo.tested.json");
    const morgue = new Morgue({ fossilDir: dir, entriesPath: repoEntriesPath });
    await writeFile(path, JSON.stringify({ entryId: "cat-facts", testedAt: "2026-11-01T00:00:00.000Z" }));
    await expect(morgue.inspectApi("dog-ceo")).rejects.toThrow(`${path}: not a test record for "dog-ceo" (entryId is "cat-facts")`);
    await writeFile(path, JSON.stringify({ entryId: "dog-ceo" }));
    await expect(morgue.inspectApi("dog-ceo")).rejects.toThrow(`${path}: not a test record (testedAt is not a string)`);
    await writeFile(path, "[]");
    await expect(morgue.inspectApi("dog-ceo")).rejects.toThrow(`${path}: not a test record (expected a JSON object)`);
  });

  it("returns the unknown-id error naming the id and listing valid ids (R8.6)", async () => {
    expect(await repoMorgue().inspectApi("nope")).toEqual({ ok: false, error: unknownIdMessage("nope") });
    // Object prototype names are not Catalog ids.
    expect(await repoMorgue().inspectApi("constructor")).toEqual({ ok: false, error: unknownIdMessage("constructor") });
  });
});

describe("scorePair (R8.5)", () => {
  it("covers the 66 live Pairs", () => {
    expect(livePairs).toHaveLength(66);
  });

  it("equals the shared Pair_Scorer and returns the stored Worked_Example for every live Pair, in both orders", () => {
    const morgue = repoMorgue();
    for (const [a, b] of livePairs) {
      for (const [x, y] of [
        [a, b],
        [b, a],
      ] as const) {
        const { score, reason } = scorePair(x, y);
        const workedExample = getWorkedExample(x.id, y.id);
        expect(workedExample).toBeTypeOf("string");
        expect(morgue.scorePair(x.id, y.id)).toEqual({ ok: true, value: { a: x.id, b: y.id, score, reason, workedExample } });
      }
    }
  });

  it("scores a Pair with a Dead_Card and gives it no Worked_Example", () => {
    const morgue = repoMorgue();
    const deadPairs = allPairs.filter(([a, b]) => !a.alive || !b.alive);
    expect(deadPairs).toHaveLength(allPairs.length - 66);
    for (const [a, b] of deadPairs) {
      expect(morgue.scorePair(a.id, b.id)).toEqual({ ok: true, value: { a: a.id, b: b.id, ...scorePair(a, b), workedExample: null } });
    }
  });

  it("refuses the same id twice", () => {
    expect(repoMorgue().scorePair("dog-ceo", "dog-ceo")).toEqual({ ok: false, error: 'score_pair needs two different Catalog_Entry ids; got "dog-ceo" twice' });
  });

  it("names each unknown id and lists valid ids (R8.6)", () => {
    const morgue = repoMorgue();
    expect(morgue.scorePair("nope", "dog-ceo")).toEqual({ ok: false, error: unknownIdMessage("nope") });
    expect(morgue.scorePair("dog-ceo", "nope")).toEqual({ ok: false, error: unknownIdMessage("nope") });
    expect(morgue.scorePair("x", "y")).toEqual({ ok: false, error: unknownIdsMessage(["x", "y"]) });
    expect(morgue.scorePair("x", "x")).toEqual({ ok: false, error: unknownIdMessage("x") });
  });
});

describe("resurrect (R8.4)", () => {
  it("runs the Resurrect_Script's re-test and returns the report the CLI prints", async () => {
    const seen: Seen[] = [];
    const morgue = new Morgue({ fossilDir: dir, entriesPath: join(dir, "no-entries.ts"), fetch: tableFetch(dogAnswers, seen), clock: fakeClock() });
    const result = await morgue.resurrect("dog-ceo");
    if (!result.ok) throw new Error(result.error);

    // The same re-test, run directly through tools/lib/retest.ts in a second directory.
    const cliDir = await mkdtemp(join(tmpdir(), "morgue-cli-"));
    try {
      const direct = await retestEntry(dog, { fossilDir: cliDir, entriesPath: join(cliDir, "no-entries.ts"), updateAlive: false, fetch: tableFetch(dogAnswers), clock: fakeClock() });
      expect(result.value).toEqual(direct);
      expect(formatReport(result.value)).toBe(formatReport(direct));
      for (const kind of ["fossil", "second", "tested"]) {
        expect(await readFile(join(dir, `dog-ceo.${kind}.json`), "utf8")).toBe(await readFile(join(cliDir, `dog-ceo.${kind}.json`), "utf8"));
      }
    } finally {
      await rm(cliDir, { recursive: true, force: true });
    }

    expect(result.value.fossilRefreshed).toBe(true);
    expect(result.value.aliveFlagUpdated).toBe(false);
    expect(seen).toEqual([
      { url: dog.url, userAgent: UPSTREAM_USER_AGENT },
      { url: dog.secondUrl, userAgent: UPSTREAM_USER_AGENT },
    ]);
  });

  it("leaves files untouched and reports the real error when a request fails (R7.3)", async () => {
    const morgue = new Morgue({ fossilDir: dir, entriesPath: join(dir, "no-entries.ts"), fetch: tableFetch({ [dog.url]: dogAnswers[dog.url] }), clock: fakeClock() });
    const result = await morgue.resurrect("dog-ceo");
    if (!result.ok) throw new Error(result.error);
    expect(result.value.fossilRefreshed).toBe(false);
    expect(result.value.requests[1]).toMatchObject({ ok: false, error: `fetch failed: no route for ${dog.secondUrl}` });
    await expect(readFile(join(dir, "dog-ceo.fossil.json"), "utf8")).rejects.toThrow("ENOENT");
  });

  it("runs calls one at a time and keeps 1 s between requests to one host across calls (R4.2)", async () => {
    const seen: Seen[] = [];
    const clock = fakeClock();
    const morgue = new Morgue({ fossilDir: dir, entriesPath: join(dir, "no-entries.ts"), fetch: tableFetch(dogAnswers, seen), clock });
    const [first, second] = await Promise.all([morgue.resurrect("dog-ceo"), morgue.resurrect("dog-ceo")]);
    expect(first.ok && second.ok).toBe(true);
    expect(seen.map((s) => s.url)).toEqual([dog.url, dog.secondUrl, dog.url, dog.secondUrl]);
    // Every request after the first waits the full spacing: the fake fetch takes no time.
    expect(clock.sleeps).toEqual([1000, 1000, 1000]);
  });

  it("keeps serving after a re-test whose file write fails", async () => {
    // A regular file where the fossils directory should be: every write fails with ENOTDIR or EEXIST.
    const blocker = join(dir, "blocker");
    await writeFile(blocker, "");
    const missingDir = join(blocker, "fossils");
    const failing = new Morgue({ fossilDir: missingDir, entriesPath: join(dir, "no-entries.ts"), fetch: tableFetch(dogAnswers), clock: fakeClock() });
    await expect(failing.resurrect("dog-ceo")).rejects.toThrow(/ENOTDIR|EEXIST/);
    // The queue survives the failure: the next call still runs (and fails the same way, not by hanging).
    await expect(failing.resurrect("dog-ceo")).rejects.toThrow(/ENOTDIR|EEXIST/);
  });

  it("returns the unknown-id error without any request (R8.6)", async () => {
    const seen: Seen[] = [];
    const morgue = new Morgue({ fossilDir: dir, entriesPath: join(dir, "no-entries.ts"), fetch: tableFetch(dogAnswers, seen), clock: fakeClock() });
    expect(await morgue.resurrect("nope")).toEqual({ ok: false, error: unknownIdMessage("nope") });
    expect(seen).toEqual([]);
  });
});
