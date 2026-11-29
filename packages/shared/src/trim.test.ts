import { describe, expect, it } from "vitest";

import {
  TRIMMED_SAMPLE_MAX_BYTES,
  compileTrimSpec,
  serialisedByteLength,
  trimSample,
  utf8ByteLength,
  type TrimResult,
  type TrimSource,
} from "./trim.ts";
import type { JsonValue } from "./types.ts";

function expectOk(result: TrimResult): Extract<TrimResult, { ok: true }> {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.kind}: ${result.error.message}`);
  return result;
}

function expectError(result: TrimResult): Extract<TrimResult, { ok: false }>["error"] {
  if (result.ok) throw new Error(`expected a failure, got ${JSON.stringify(result.sample)}`);
  return result.error;
}

function quake(i: number): Record<string, unknown> {
  return {
    type: "Feature",
    id: `us${i}`,
    properties: { mag: 1 + i / 10, place: `${i} km N of Somewhere, CA`, time: 1795000000000 + i, url: "https://x" },
    geometry: { type: "Point", coordinates: [-120, 35, 5] },
  };
}

const usgs: TrimSource = { fields: ["features[].properties.{mag,place,time}"] };

describe("utf8ByteLength", () => {
  it("counts 1, 2, 3 and 4-byte characters", () => {
    expect(utf8ByteLength("")).toBe(0);
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("é")).toBe(2);
    expect(utf8ByteLength("€")).toBe(3);
    expect(utf8ByteLength("😀")).toBe(4);
    expect(utf8ByteLength("a😀é€")).toBe(10);
  });

  it("counts a lone surrogate as U+FFFD (3 bytes), as TextEncoder does", () => {
    expect(utf8ByteLength("\ud800")).toBe(3);
    expect(utf8ByteLength("\udc00x")).toBe(4);
    expect(utf8ByteLength("\ud800\ud800")).toBe(6);
  });
});

describe("trimSample: keeping named fields (R10.3)", () => {
  it("keeps only USGS mag, place and time, in field order", () => {
    const response = { type: "FeatureCollection", metadata: { count: 2 }, features: [quake(1), quake(2)] };
    const { sample, droppedItems } = expectOk(trimSample(usgs, response));
    expect(sample).toEqual({
      features: [
        { properties: { mag: 1.1, place: "1 km N of Somewhere, CA", time: 1795000000001 } },
        { properties: { mag: 1.2, place: "2 km N of Somewhere, CA", time: 1795000000002 } },
      ],
    });
    expect(droppedItems).toBe(0);
    expect(JSON.stringify(sample)).toBe(
      '{"features":[{"properties":{"mag":1.1,"place":"1 km N of Somewhere, CA","time":1795000000001}},' +
        '{"properties":{"mag":1.2,"place":"2 km N of Somewhere, CA","time":1795000000002}}]}',
    );
  });

  it("keeps whole values, including null, at a leaf", () => {
    const response = { a: { b: [1, { c: null }] }, z: 1 };
    expect(expectOk(trimSample({ fields: ["a"] }, response)).sample).toEqual({ a: { b: [1, { c: null }] } });
  });

  it("keeps NOAA K-index columns from an array of arrays, header included", () => {
    const response = [
      ["time_tag", "Kp", "a_running", "station_count"],
      ["2026-12-01 00:00:00.000", "2.33", "9", "8"],
    ];
    const { sample } = expectOk(trimSample({ fields: ["[][1]", "[][0]"] }, response));
    expect(sample).toEqual([
      ["time_tag", "Kp"],
      ["2026-12-01 00:00:00.000", "2.33"],
    ]);
  });

  it("keeps NOAA K-index fields from an array of objects", () => {
    const response = [{ time_tag: "2026-12-01T00:00:00", Kp: 2.33, a_running: 9, station_count: 8 }];
    expect(expectOk(trimSample({ fields: ["[].{time_tag,Kp}"] }, response)).sample).toEqual([
      { time_tag: "2026-12-01T00:00:00", Kp: 2.33 },
    ]);
  });

  it("keeps NOAA Tides readings and the station name", () => {
    const response = {
      metadata: { id: "9414290", name: "San Francisco", lat: "37.8" },
      data: [{ t: "2026-12-01 00:00", v: "1.234", s: "0.01", f: "0,0,0,0", q: "p" }],
    };
    expect(expectOk(trimSample({ fields: ["metadata.name", "data[].{t,v}"] }, response)).sample).toEqual({
      metadata: { name: "San Francisco" },
      data: [{ t: "2026-12-01 00:00", v: "1.234" }],
    });
  });

  it("reads the first key alternative present and writes it under the first name", () => {
    const kp: TrimSource = { fields: ["[].{time_tag,Kp|kp}"] };
    const observed = [{ time_tag: "a", Kp: 1.67, a_running: 6 }];
    const forecast = [{ time_tag: "b", kp: 2.33, observed: "predicted" }];
    expect(expectOk(trimSample(kp, observed)).sample).toEqual([{ time_tag: "a", Kp: 1.67 }]);
    expect(expectOk(trimSample(kp, forecast)).sample).toEqual([{ time_tag: "b", Kp: 2.33 }]);
    expect(expectOk(trimSample(kp, [{ time_tag: "c", kp: 0, Kp: 9 }])).sample).toEqual([{ time_tag: "c", Kp: 9 }]);
    expect(expectError(trimSample(kp, [{ time_tag: "d" }]))).toEqual({
      kind: "missing-field",
      path: "[0].Kp",
      message: 'missing field "[0].Kp" (also looked for "kp")',
    });
    expect(expectOk(trimSample({ fields: ["data|items.x"] }, { items: { x: 1 } })).sample).toEqual({ data: { x: 1 } });
  });

  it("keeps a __proto__ key as an ordinary own key", () => {
    const response: unknown = JSON.parse('{"__proto__":{"x":1},"y":2}');
    const { sample } = expectOk(trimSample({ fields: ["__proto__.x"] }, response));
    expect(JSON.stringify(sample)).toBe('{"__proto__":{"x":1}}');
    expect(Object.getPrototypeOf(sample)).toBe(Object.prototype);
  });

  it("does not modify the response and gives the same sample every time", () => {
    const response = { features: Array.from({ length: 60 }, (_, i) => quake(i)) };
    const before = JSON.stringify(response);
    const first = expectOk(trimSample(usgs, response));
    const second = expectOk(trimSample(usgs, response));
    expect(JSON.stringify(response)).toBe(before);
    expect(second).toEqual(first);
  });
});

describe("trimSample: per-entry caps (R2.6)", () => {
  const poetry: TrimSource = {
    fields: ["[].{title,author,lines}"],
    trimRules: { maxItems: { "[]": 1, "[].lines": 12 } },
  };

  it("keeps one PoetryDB poem and at most 12 lines", () => {
    const lines = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`);
    const response = [
      { title: "Ozymandias", author: "Percy Bysshe Shelley", lines, linecount: "14" },
      { title: "Other", author: "Someone" },
    ];
    const { sample } = expectOk(trimSample(poetry, response));
    expect(sample).toEqual([{ title: "Ozymandias", author: "Percy Bysshe Shelley", lines: lines.slice(0, 12) }]);
  });

  it("never reads items past a cap, so they cannot fail the sample", () => {
    const response = [{ title: "Ozymandias", author: "Shelley", lines: ["a"] }, { broken: true }];
    expect(expectOk(trimSample(poetry, response)).sample).toEqual([{ title: "Ozymandias", author: "Shelley", lines: ["a"] }]);
  });

  it("caps an array that is projected item by item", () => {
    const response = { features: Array.from({ length: 5 }, (_, i) => quake(i)) };
    const { sample } = expectOk(trimSample({ ...usgs, trimRules: { maxItems: { features: 2 } } }, response));
    expect((sample as { features: unknown[] }).features).toHaveLength(2);
    const same = expectOk(trimSample({ ...usgs, trimRules: { maxItems: { "features[]": 2 } } }, response));
    expect(same.sample).toEqual(sample);
  });

  it("keeps the last items of an oldest-first feed with lastItems", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ time_tag: `t${i}`, Kp: i, a_running: 0 }));
    const kp: TrimSource = { fields: ["[].{time_tag,Kp}"], trimRules: { lastItems: { "[]": 3 } } };
    expect(expectOk(trimSample(kp, rows)).sample).toEqual([
      { time_tag: "t7", Kp: 7 },
      { time_tag: "t8", Kp: 8 },
      { time_tag: "t9", Kp: 9 },
    ]);
    expect(expectOk(trimSample(kp, rows.slice(0, 2))).sample).toHaveLength(2);
    const lines: TrimSource = { fields: ["lines"], trimRules: { lastItems: { lines: 2 } } };
    expect(expectOk(trimSample(lines, { lines: ["a", "b", "c"] })).sample).toEqual({ lines: ["b", "c"] });
  });

  it("never reads items before a lastItems cap, and names failures by upstream index", () => {
    const kp: TrimSource = { fields: ["[].Kp"], trimRules: { lastItems: { "[]": 2 } } };
    expect(expectOk(trimSample(kp, [{ broken: true }, { Kp: 1 }, { Kp: 2 }])).sample).toEqual([{ Kp: 1 }, { Kp: 2 }]);
    expect(expectError(trimSample(kp, [{ Kp: 0 }, { Kp: 1 }, { broken: true }]))).toMatchObject({
      kind: "missing-field",
      path: "[2].Kp",
    });
  });

  it("reports a capped leaf that is not an array as wrong-shape", () => {
    const error = expectError(trimSample(poetry, [{ title: "t", author: "a", lines: "one line" }]));
    expect(error).toMatchObject({ kind: "wrong-shape", path: "[0].lines" });
  });
});

describe("trimSample: the 1,536-byte budget (R1.5, R10.4)", () => {
  it("drops trailing USGS features until the sample fits, keeping a prefix", () => {
    const response = { features: Array.from({ length: 200 }, (_, i) => quake(i)) };
    const { sample, bytes, droppedItems } = expectOk(trimSample(usgs, response));
    const kept = (sample as { features: { properties: { time: number } }[] }).features;
    expect(bytes).toBe(serialisedByteLength(sample));
    expect(bytes).toBeLessThanOrEqual(TRIMMED_SAMPLE_MAX_BYTES);
    expect(kept.length + droppedItems).toBe(200);
    expect(kept.map((f) => f.properties.time)).toEqual(kept.map((_, i) => 1795000000000 + i));
    // One more feature would not have fitted.
    const oneMore = { features: [...kept, { properties: { mag: 1, place: "x", time: 1 } }] };
    expect(kept.length).toBeGreaterThan(0);
    expect(serialisedByteLength(oneMore as JsonValue)).toBeGreaterThan(bytes);
  });

  it("leaves a sample of exactly 1,536 bytes untouched", () => {
    const base = JSON.stringify({ a: [""] });
    const text = "x".repeat(TRIMMED_SAMPLE_MAX_BYTES - utf8ByteLength(base));
    const { sample, bytes, droppedItems } = expectOk(trimSample({ fields: ["a"] }, { a: [text] }));
    expect(bytes).toBe(TRIMMED_SAMPLE_MAX_BYTES);
    expect(droppedItems).toBe(0);
    expect(sample).toEqual({ a: [text] });
  });

  it("counts bytes in UTF-8, not UTF-16 code units", () => {
    const items = Array.from({ length: 400 }, () => "é");
    const { sample, bytes } = expectOk(trimSample({ fields: ["a"] }, { a: items }));
    expect(bytes).toBeLessThanOrEqual(TRIMMED_SAMPLE_MAX_BYTES);
    // Each `"é",` is 5 bytes, so roughly 307 items fit; UTF-16 counting would keep ~383.
    expect((sample as { a: string[] }).a.length).toBeLessThan(310);
  });

  it("drops from the longest array first", () => {
    const response = [{ title: "t", lines: Array.from({ length: 300 }, (_, i) => `line ${i}`) }];
    const { sample } = expectOk(trimSample({ fields: ["[].{title,lines}"] }, response));
    const poems = sample as { title: string; lines: string[] }[];
    expect(poems).toHaveLength(1);
    expect(poems[0]?.lines.length).toBeGreaterThan(0);
  });

  it("counts a removed item once, with the items already popped from inside it", () => {
    // Property 8 counterexample (shrunk by hand from fast-check's): the inner
    // array loses "a" first, then the whole inner array goes. Counting
    // removals gave 2; one item is missing from the final sample.
    const { sample, droppedItems } = expectOk(trimSample({ fields: ["[]"] }, [["x".repeat(1600), "a"]]));
    expect(sample).toEqual([]);
    expect(droppedItems).toBe(1);
  });

  it("fails as too-large when one kept string alone exceeds the limit", () => {
    const error = expectError(trimSample({ fields: ["a", "b"] }, { a: "x".repeat(2000), b: [1, 2, 3] }));
    expect(error.kind).toBe("too-large");
    expect(error.message).toContain("1536");
  });
});

describe("trimSample: bad shapes are returned failures (R10.5)", () => {
  it("names the first missing field", () => {
    const response = { features: [quake(0), { properties: { mag: 1, time: 2 } }] };
    expect(expectError(trimSample(usgs, response))).toEqual({
      kind: "missing-field",
      path: "features[1].properties.place",
      message: 'missing field "features[1].properties.place"',
    });
  });

  it("treats an index past the end of an array as missing", () => {
    expect(expectError(trimSample({ fields: ["[][3]"] }, [[1, 2]]))).toMatchObject({ kind: "missing-field", path: "[0][3]" });
  });

  it("reports the wrong JSON type on a path", () => {
    expect(expectError(trimSample(usgs, { features: {} }))).toMatchObject({
      kind: "wrong-shape",
      path: "features",
      message: 'expected an array at "features" but found an object',
    });
    expect(expectError(trimSample(usgs, [1]))).toMatchObject({ kind: "wrong-shape", path: "" });
    expect(expectError(trimSample(usgs, "<html>"))).toMatchObject({ kind: "wrong-shape" });
  });

  it("rejects values JSON cannot represent", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const value of [undefined, Number.NaN, Infinity, () => 1, new Date(0), cyclic, [undefined]]) {
      expect(expectError(trimSample({ fields: ["a"] }, { a: value })).kind).toBe("not-json");
    }
  });

  it("returns a failure, not an exception, for a throwing Proxy", () => {
    const hostile = new Proxy(
      {},
      {
        has: () => {
          throw new Error("boom");
        },
        getOwnPropertyDescriptor: () => {
          throw new Error("boom");
        },
      },
    );
    expect(expectError(trimSample({ fields: ["a"] }, hostile)).kind).toBe("not-json");
  });
});

describe("compileTrimSpec: catalog spec errors", () => {
  const invalid = (source: TrimSource): string => {
    const result = compileTrimSpec(source);
    if (result.ok) throw new Error("expected invalid-spec");
    expect(result.error.kind).toBe("invalid-spec");
    return result.error.message;
  };

  it("accepts the documented catalog examples", () => {
    for (const source of [
      usgs,
      { fields: ["[][0]", "[][1]"] },
      { fields: ["[].{time_tag,Kp}"] },
      { fields: ["metadata.name", "data[].{t,v}"] },
      { fields: ["[].{title,author,lines}"], trimRules: { maxItems: { "[]": 1, "[].lines": 12 } } },
      { fields: ["rates.{EUR,GBP,JPY,INR}", "base", "date"] },
      { fields: ["[].{time_tag,Kp|kp}"], trimRules: { lastItems: { "[]": 8 } } },
    ]) {
      expect(compileTrimSpec(source).ok).toBe(true);
    }
  });

  it("rejects malformed paths", () => {
    expect(invalid({ fields: [] })).toBe("no fields to keep");
    expect(invalid({ fields: [""] })).toBe("empty field path");
    expect(invalid({ fields: ["a..b"] })).toContain("empty step");
    expect(invalid({ fields: ["a.[]"] })).toContain('write "a[]"');
    expect(invalid({ fields: ["a[x]"] })).toContain("invalid array index");
    expect(invalid({ fields: ["a[01]"] })).toContain("invalid array index");
    expect(invalid({ fields: ["a b"] })).toContain("invalid step");
    expect(invalid({ fields: ["{a,b}.c"] })).toContain("must be the last step");
    expect(invalid({ fields: ["a.{b,}"] })).toContain("invalid key");
  });

  it("rejects repeated, overlapping and conflicting paths", () => {
    expect(invalid({ fields: ["a.b", "a.b"] })).toContain("repeat or overlap");
    expect(invalid({ fields: ["a", "a.b"] })).toContain("repeat or overlap");
    expect(invalid({ fields: ["a.b", "a"] })).toContain("repeat or overlap");
    expect(invalid({ fields: ["a.{b,b}"] })).toContain("repeat or overlap");
    expect(invalid({ fields: ["a[].b", "a.c"] })).toContain('disagree about the shape at "a"');
    expect(invalid({ fields: ["[][0]", "[].x"] })).toContain("disagree about the shape");
  });

  it("rejects caps that are not positive whole numbers or do not name a kept array", () => {
    const fields = ["a[].b", "c.d"];
    expect(invalid({ fields, trimRules: { maxItems: { a: 0 } } })).toContain("at least 1");
    expect(invalid({ fields, trimRules: { maxItems: { a: 1.5 } } })).toContain("at least 1");
    expect(invalid({ fields, trimRules: { maxItems: { x: 1 } } })).toContain("not one of the kept fields");
    expect(invalid({ fields, trimRules: { maxItems: { c: 1 } } })).toContain("an object, not an array");
    expect(invalid({ fields, trimRules: { maxItems: { "c.d.e": 1 } } })).toContain("kept whole");
    expect(invalid({ fields, trimRules: { maxItems: { "a.{b}": 1 } } })).toContain("not allowed here");
  });

  it("rejects malformed or ambiguous key alternatives", () => {
    expect(invalid({ fields: ["a|"] })).toContain('invalid key ""');
    expect(invalid({ fields: ["a|a"] })).toContain('invalid key "a|a"');
    expect(invalid({ fields: ["x.{a|b,c|}"] })).toContain("invalid key");
    expect(invalid({ fields: ["a|b.x", "a|c.y"] })).toContain("different alternatives");
    expect(invalid({ fields: ["{a|b,b}"] })).toContain('"b" is read for two kept keys');
    expect(invalid({ fields: ["{a,b|a}"] })).toContain('"a" is read for two kept keys');
    expect(compileTrimSpec({ fields: ["a|b.x", "a|b.y"] }).ok).toBe(true);
  });

  it("names keys by their first name in caps, and allows one cap per array", () => {
    const fields = ["rows|items[].v"];
    expect(compileTrimSpec({ fields, trimRules: { lastItems: { rows: 2 } } }).ok).toBe(true);
    expect(invalid({ fields, trimRules: { lastItems: { items: 2 } } })).toContain("not one of the kept fields");
    expect(invalid({ fields, trimRules: { lastItems: { "rows|items": 2 } } })).toContain("not allowed here");
    expect(invalid({ fields, trimRules: { lastItems: { rows: 0 } } })).toMatch(/^lastItems "rows": 0 .*at least 1/);
    expect(invalid({ fields, trimRules: { maxItems: { rows: 2 }, lastItems: { rows: 2 } } })).toContain("already has a cap");
    expect(invalid({ fields, trimRules: { maxItems: { rows: 2, "rows[]": 3 } } })).toContain("already has a cap");
  });

  it("reports spec errors from trimSample without reading the response", () => {
    expect(expectError(trimSample({ fields: ["a", "a"] }, { a: 1 })).kind).toBe("invalid-spec");
  });
});
