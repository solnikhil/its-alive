// Tests for build-time catalog validation (task 3.10): `validateCatalog` in
// packages/shared and its Node loader here.
//
// They live in scripts/ rather than beside validate.ts because the baseline
// is the real repository data: the real Catalog, Worked_Examples and fossils
// directory, loaded and hashed with Node APIs that shared code may not use.
// Each failure test makes one targeted change to that baseline and checks
// that the error names the offending entry, Pair or file.

import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  CATALOG,
  FOSSIL_DIR_FROM_ROOT,
  WORKED_EXAMPLES,
  validateCatalog,
  formatCatalogError,
  type CatalogEntry,
  type CatalogFile,
  type CatalogValidationError,
  type CatalogValidationInput,
} from "@its-alive/shared";
import { loadCatalogFiles, validateRepoCatalog } from "./catalog-files.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fossilDir = join(root, FOSSIL_DIR_FROM_ROOT);
const realFiles = loadCatalogFiles(fossilDir);

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function fileNamed(name: string): CatalogFile {
  const file = realFiles.find((candidate) => candidate.name === name);
  if (file === undefined) throw new Error(`test setup: no ${name} in the fossils directory`);
  return file;
}

function entryWithId(id: string): CatalogEntry {
  const entry = CATALOG.find((candidate) => candidate.id === id);
  if (entry === undefined) throw new Error(`test setup: no entry ${id}`);
  return entry;
}

function baseline(): CatalogValidationInput {
  return { catalog: CATALOG, workedExamples: WORKED_EXAMPLES, files: realFiles };
}

/** The baseline with one entry replaced (by id). */
function withEntry(id: string, change: (entry: Record<string, unknown>) => void): CatalogValidationInput {
  const catalog = CATALOG.map((entry) => {
    if (entry.id !== id) return entry;
    const copy: Record<string, unknown> = structuredClone(entry) as unknown as Record<string, unknown>;
    change(copy);
    return copy;
  });
  return { ...baseline(), catalog };
}

/** The baseline with file `name` replaced by `text` (hashed honestly unless `sha` is given), or removed when text is undefined. */
function withFile(name: string, text: string | undefined, sha?: string): CatalogValidationInput {
  const files = realFiles.filter((file) => file.name !== name);
  if (text !== undefined) files.push({ name, text, sha256: sha ?? sha256(text) });
  return { ...baseline(), files };
}

/** Rewrites a JSON file and its test record's hash, so only the intended defect remains. */
function withSampleRewritten(id: string, kind: "fossil" | "second", change: (sample: unknown) => unknown): CatalogValidationInput {
  const name = `${id}.${kind}.json`;
  const text = `${JSON.stringify(change(JSON.parse(fileNamed(name).text)), null, 2)}\n`;
  const testedName = `${id}.tested.json`;
  const tested = JSON.parse(fileNamed(testedName).text) as Record<string, Record<string, unknown>>;
  const request = tested[kind];
  if (request === undefined) throw new Error("test setup: tested record lacks " + kind);
  request.sha256 = sha256(text);
  const testedText = `${JSON.stringify(tested, null, 2)}\n`;
  const files = realFiles.filter((file) => file.name !== name && file.name !== testedName);
  files.push({ name, text, sha256: sha256(text) }, { name: testedName, text: testedText, sha256: sha256(testedText) });
  return { ...baseline(), files };
}

function errorsOf(input: CatalogValidationInput): readonly CatalogValidationError[] {
  return validateCatalog(input);
}

/** Exactly the errors of `code`; asserts there is at least one and every one names `subject`. */
function expectOnly(input: CatalogValidationInput, code: CatalogValidationError["code"], subject: string): CatalogValidationError[] {
  const errors = errorsOf(input);
  const matching = errors.filter((error) => error.code === code);
  expect(matching.length, JSON.stringify(errors, null, 2)).toBeGreaterThan(0);
  for (const error of matching) expect(error.subject).toBe(subject);
  return matching;
}

describe("the real catalog", () => {
  it("passes validation", () => {
    const { files, errors } = validateRepoCatalog(fossilDir);
    expect(errors).toEqual([]);
    // 12 Live_Cards x 3 files + 3 Dead_Cards x 1 file.
    expect(files).toBe(39);
  });
});

describe("entry checks", () => {
  // Every R1.1 field, each removed in turn from a different kind of entry.
  it.each([
    ["id", "usgs-earthquakes"],
    ["name", "noaa-kp-index"],
    ["description", "noaa-tides"],
    ["url", "open-meteo"],
    ["fields", "sunrise-sunset"],
    ["secondUrl", "frankfurter"],
    ["allowedImageHosts", "cat-facts"],
    ["creditLine", "poetrydb"],
    ["dataTypeTags", "jokeapi"],
    ["moodTags", "cleveland-art"],
    ["joinTags", "met-museum"],
    ["alive", "spacex"],
  ] as const)("names the entry missing %s, also in the printed line (R1.6)", (field, id) => {
    const input = withEntry(id, (entry) => {
      Reflect.deleteProperty(entry, field);
    });
    const index = CATALOG.findIndex((entry) => entry.id === id);
    // An entry without an id is named by its position instead.
    const subject = field === "id" ? `entry #${String(index)}` : id;
    const [error] = expectOnly(input, "missing-field", subject);
    expect(error?.message).toBe(`is missing ${field}`);
    if (error !== undefined) expect(formatCatalogError(error)).toBe(`${subject}: is missing ${field} [missing-field]`);
  });

  it("names the entry missing a required field (R1.6)", () => {
    const [error] = expectOnly(
      withEntry("frankfurter", (entry) => {
        delete entry.creditLine;
      }),
      "missing-field",
      "frankfurter",
    );
    expect(error?.message).toContain("creditLine");
  });

  it("names a repeated id (R1.2)", () => {
    const input = { ...baseline(), catalog: [...CATALOG, entryWithId("poetrydb")] };
    expectOnly(input, "duplicate-id", "poetrydb");
  });

  it("names an entry whose trim spec does not compile", () => {
    expectOnly(
      withEntry("cat-facts", (entry) => {
        entry.fields = ["data[].fact", "data[].fact.x"];
      }),
      "invalid-trim-spec",
      "cat-facts",
    );
  });

  it("names an entry with an unknown tag", () => {
    const [error] = expectOnly(
      withEntry("dog-ceo", (entry) => {
        entry.moodTags = ["cute", "grumpy"];
      }),
      "invalid-field",
      "dog-ceo",
    );
    expect(error?.message).toContain("grumpy");
  });

  it("names a JokeAPI URL without safe-mode (R2.7)", () => {
    const [error] = expectOnly(
      withEntry("jokeapi", (entry) => {
        entry.secondUrl = "https://v2.jokeapi.dev/joke/Programming,Pun?type=twopart&idRange=40-79";
      }),
      "url-filter",
      "jokeapi",
    );
    expect(error?.message).toContain("secondUrl");
  });

  it("names a Cleveland URL without cc0=1 (R2.8)", () => {
    expectOnly(
      withEntry("cleveland-art", (entry) => {
        entry.url = String(entry.url).replace("cc0=1", "cc0=0");
      }),
      "url-filter",
      "cleveland-art",
    );
  });

  it("reports the counts when the catalog is not 12 live and 3 dead (R2.1, R3.1)", () => {
    const [error] = expectOnly(
      withEntry("spacex", (entry) => {
        entry.alive = true;
      }),
      "catalog-count",
      "catalog",
    );
    expect(error?.message).toContain("13 Live_Cards and 2 Dead_Cards");
  });
});

describe("saved sample checks", () => {
  it("names a Live_Card without a Fossil or Second_Sample (R1.3)", () => {
    const fossil = expectOnly(withFile("met-museum.fossil.json", undefined), "missing-file", "met-museum");
    expect(fossil[0]?.message).toContain("Fossil");
    const second = expectOnly(withFile("met-museum.second.json", undefined), "missing-file", "met-museum");
    expect(second[0]?.message).toContain("Second_Sample");
  });

  it("names a Live_Card whose Second_Sample equals its Fossil (R1.4)", () => {
    const fossil = JSON.parse(fileNamed("dog-ceo.fossil.json").text) as unknown;
    expectOnly(
      withSampleRewritten("dog-ceo", "second", () => fossil),
      "second-equals-fossil",
      "dog-ceo",
    );
  });

  it("names a sample over 1,536 bytes (R1.5)", () => {
    const [error] = expectOnly(
      withSampleRewritten("jokeapi", "fossil", (sample) => ({ ...(sample as object), setup: "x".repeat(1600) })),
      "sample-too-large",
      "jokeapi.fossil.json",
    );
    expect(error?.message).toContain("1536");
  });

  it("names a sample that no longer matches its entry's fields", () => {
    expectOnly(
      withSampleRewritten("met-museum", "fossil", (sample) => ({ ...(sample as object), extra: "not a kept field" })),
      "sample-not-trimmed",
      "met-museum.fossil.json",
    );
  });

  it("names a sample URL that is not on the entry's allowed image hosts", () => {
    const [error] = expectOnly(
      withSampleRewritten("dog-ceo", "fossil", () => ({ message: "https://evil.example/dog.jpg" })),
      "sample-url-host",
      "dog-ceo.fossil.json",
    );
    expect(error?.message).toContain("evil.example");
  });

  it("names a sample file whose bytes no longer match the test record's SHA-256", () => {
    const original = fileNamed("cat-facts.second.json");
    expectOnly(withFile(original.name, original.text.replace("\n}", "\n }")), "hash-mismatch", "cat-facts.second.json");
  });

  it("names a test record whose URL is not the entry's current URL", () => {
    expectOnly(
      withEntry("open-meteo", (entry) => {
        entry.secondUrl = "https://api.open-meteo.com/v1/forecast?latitude=1&longitude=2&current=temperature_2m,weather_code,wind_speed_10m";
      }),
      "test-record",
      "open-meteo.tested.json",
    );
  });

  it("names a file that is not valid JSON", () => {
    expectOnly(withFile("noaa-tides.tested.json", "{ not json"), "invalid-json", "noaa-tides.tested.json");
  });
});

describe("Dead_Card checks (R3.2, R3.3)", () => {
  it("names a Fossil saved for a Dead_Card", () => {
    expectOnly(withFile("spacex.fossil.json", '{ "name": "x" }\n'), "unexpected-file", "spacex.fossil.json");
  });

  it("names a Dead_Card without its dead record", () => {
    expectOnly(withFile("numbers-api.dead.json", undefined), "missing-file", "numbers-api");
  });

  it("names a dead record whose fixed URL is not the one in the Catalog", () => {
    expectOnly(
      withEntry("quotable", (entry) => {
        entry.url = "https://api.quotable.io/quotes";
      }),
      "dead-record",
      "quotable.dead.json",
    );
  });

  it("names a dead record that records no error", () => {
    const record = JSON.parse(fileNamed("spacex.dead.json").text) as Record<string, Record<string, unknown>>;
    for (const request of [record.fixed, record.second]) delete request?.error;
    expectOnly(withFile("spacex.dead.json", JSON.stringify(record)), "dead-record", "spacex.dead.json");
  });
});

describe("file name checks", () => {
  it("names a stray file and a file for an unknown id", () => {
    const input = {
      ...baseline(),
      files: [...realFiles, { name: "notes.txt", text: "", sha256: sha256("") }, { name: "pokeapi.fossil.json", text: "{}", sha256: sha256("{}") }],
    };
    const errors = errorsOf(input).filter((error) => error.code === "unexpected-file");
    expect(errors.map((error) => error.subject).sort()).toEqual(["notes.txt", "pokeapi.fossil.json"]);
  });
});

describe("Worked_Example checks (R6.3)", () => {
  it("names a live Pair without a Worked_Example", () => {
    const workedExamples: Record<string, string> = { ...WORKED_EXAMPLES };
    delete workedExamples["frankfurter+jokeapi"];
    const [error] = expectOnly({ ...baseline(), workedExamples }, "missing-worked-example", "frankfurter+jokeapi");
    expect(error?.message).toContain("frankfurter and jokeapi");
  });

  it("names a Worked_Example for a Pair that is not two Live_Cards", () => {
    const workedExamples = { ...WORKED_EXAMPLES, "quotable+spacex": "A dead pair." };
    expectOnly({ ...baseline(), workedExamples }, "unexpected-worked-example", "quotable+spacex");
  });
});

describe("loadCatalogFiles", () => {
  const dir = mkdtempSync(join(tmpdir(), "catalog-files-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("hashes exact bytes, skips dotfiles and returns subdirectories as unexpected names", () => {
    writeFileSync(join(dir, "dog-ceo.fossil.json"), "{}\n");
    writeFileSync(join(dir, ".DS_Store"), "junk");
    mkdirSync(join(dir, "nested"));
    const files = loadCatalogFiles(dir).sort((a, b) => a.name.localeCompare(b.name));
    expect(files.map((file) => file.name)).toEqual(["dog-ceo.fossil.json", "nested (not a regular file)"]);
    expect(files[0]?.sha256).toBe(sha256("{}\n"));
    expect(files[0]?.text).toBe("{}\n");
  });
});
