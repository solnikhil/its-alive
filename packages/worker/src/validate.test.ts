import { describe, expect, it } from "vitest";
import { ApiError } from "./http.ts";
import { anyArray, arrayOf, httpUrl, integer, integerString, member, object, optional, readJsonBody, readQuery, string } from "./validate.ts";

/** The ApiError a check throws, or undefined if it passes. */
function failure(run: () => unknown): ApiError | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  return undefined;
}

async function asyncFailure(run: () => Promise<unknown>): Promise<ApiError | undefined> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  return undefined;
}

describe("object()", () => {
  const shape = object({ id: string({ maxLength: 8 }), count: optional(integer(0, 3)) });

  it("copies only the named fields into a fresh object", () => {
    const input = JSON.parse('{"id":"abc","url":"https://evil.test/","__proto__":{"polluted":true},"count":2}') as unknown;
    const output = shape(input, "");
    expect(output).toEqual({ id: "abc", count: 2 });
    expect(Object.keys(output)).toEqual(["id", "count"]);
    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
  });

  it("leaves an absent optional field absent", () => {
    expect(Object.keys(shape({ id: "abc" }, ""))).toEqual(["id"]);
  });

  it("rejects non-objects, missing required fields and present-but-null optional fields, naming the field", () => {
    for (const value of [null, [], "x", 1, true]) {
      expect(failure(() => shape(value, ""))?.detail).toEqual({ field: "", reason: "must be a JSON object" });
    }
    expect(failure(() => shape({}, ""))?.detail).toEqual({ field: "id", reason: "is required" });
    expect(failure(() => shape({ id: "abc", count: null }, ""))?.detail).toEqual({ field: "count", reason: "must be an integer from 0 to 3" });
  });

  it("names nested fields with a dotted path and never echoes the value", () => {
    const nested = object({ inner: object({ id: string({ maxLength: 2 }) }) });
    const error = failure(() => nested({ inner: { id: "secret-looking-value" } }, ""));
    expect(error?.code).toBe("invalid-request");
    expect(error?.detail).toEqual({ field: "inner.id", reason: "must be at most 2 characters" });
    expect(JSON.stringify(error?.detail)).not.toContain("secret-looking-value");
  });
});

describe("scalar checks", () => {
  it("string() enforces type, non-empty, length and pattern", () => {
    const id = string({ maxLength: 4, pattern: /^[a-z]+$/, patternText: "must be lowercase letters" });
    expect(id("abcd", "f")).toBe("abcd");
    expect(failure(() => id(1, "f"))?.detail.reason).toBe("must be a string");
    expect(failure(() => id("", "f"))?.detail.reason).toBe("must not be empty");
    expect(failure(() => id("abcde", "f"))?.detail.reason).toBe("must be at most 4 characters");
    expect(failure(() => id("AB", "f"))?.detail.reason).toBe("must be lowercase letters");
  });

  it("integer() accepts only integers in range", () => {
    const check = integer(0, 2);
    expect(check(2, "n")).toBe(2);
    for (const bad of [-1, 3, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1", null]) expect(failure(() => check(bad, "n"))).toBeDefined();
  });

  it("integerString() accepts plain decimal digits in range only", () => {
    const check = integerString(1, 10_000);
    expect(check("1", "page")).toBe(1);
    expect(check("10000", "page")).toBe(10_000);
    for (const bad of ["0", "10001", "01", "1e3", "0x10", " 1", "-1", "1.0", "", "9999999999"]) {
      expect(failure(() => check(bad, "page")), bad).toBeDefined();
    }
  });

  it("member() accepts only values of the fixed list", () => {
    const list = ["a", "b"] as const;
    const check = member((value: unknown): value is "a" | "b" => value === "a" || value === "b", list);
    expect(check("a", "x")).toBe("a");
    expect(failure(() => check("c", "x"))?.detail).toEqual({ field: "x", reason: 'must be one of "a", "b"' });
  });

  it("arrayOf() and anyArray check arrays and name the failing index", () => {
    const check = arrayOf(integer(0, 9), 3);
    expect(check([1, 2, 3], "list")).toEqual([1, 2, 3]);
    expect(failure(() => check([1, 2, 3, 4], "list"))?.detail.reason).toBe("must have at most 3 items");
    expect(failure(() => check([1, 10], "list"))?.detail.field).toBe("list[1]");
    expect(anyArray([[{}]], "r")).toEqual([[{}]]);
    expect(failure(() => anyArray({}, "r"))?.detail.reason).toBe("must be an array");
  });

  it("httpUrl() accepts absolute http(s) URLs exactly as sent", () => {
    const check = httpUrl(100);
    expect(check("https://openaccess-cdn.clevelandart.org/a.jpg?x=1", "url")).toBe("https://openaccess-cdn.clevelandart.org/a.jpg?x=1");
    expect(check("http://images.test/a.png", "url")).toBe("http://images.test/a.png");
    for (const bad of ["/relative.png", "javascript:alert(1)", "data:image/png;base64,AA==", "ftp://x.test/a", "not a url"]) {
      expect(failure(() => check(bad, "url")), bad).toBeDefined();
    }
    expect(failure(() => check(`https://x.test/${"a".repeat(100)}`, "url"))?.detail.reason).toBe("must be at most 100 characters");
  });
});

describe("readJsonBody", () => {
  const post = (body: BodyInit | null, headers: Record<string, string> = { "Content-Type": "application/json" }): Request =>
    new Request("https://lab.test/api/x", { method: "POST", body, headers });

  it("parses a JSON body, with or without a charset parameter", async () => {
    expect(await readJsonBody(post('{"a":1}'), 100)).toEqual({ a: 1 });
    expect(await readJsonBody(post('{"a":1}', { "Content-Type": "Application/JSON; charset=utf-8" }), 100)).toEqual({ a: 1 });
  });

  it("refuses a body that is not declared as JSON", async () => {
    for (const headers of [{}, { "Content-Type": "text/plain" }, { "Content-Type": "application/jsonx" }, { "Content-Type": "multipart/form-data" }]) {
      expect((await asyncFailure(() => readJsonBody(post('{"a":1}', headers), 100)))?.code).toBe("unsupported-media-type");
    }
  });

  it("refuses a body over the limit, by declared length or by bytes read", async () => {
    expect((await asyncFailure(() => readJsonBody(post("1".repeat(101)), 100)))?.code).toBe("payload-too-large");
    expect(await readJsonBody(post("1".repeat(100)), 100)).toBe(Number("1".repeat(100)));
    // A streamed body has no Content-Length; the reader stops at the limit.
    const chunks = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 20; i += 1) controller.enqueue(new TextEncoder().encode("[1,1,1,1,1]"));
        controller.close();
      },
    });
    const streamed = new Request("https://lab.test/api/x", {
      method: "POST",
      body: chunks,
      headers: { "Content-Type": "application/json" },
      duplex: "half",
    } as RequestInit);
    expect((await asyncFailure(() => readJsonBody(streamed, 100)))?.code).toBe("payload-too-large");
  });

  it("refuses an empty body, malformed JSON and invalid UTF-8 as invalid-json", async () => {
    expect((await asyncFailure(() => readJsonBody(post(null), 100)))?.code).toBe("invalid-json");
    expect((await asyncFailure(() => readJsonBody(post(""), 100)))?.code).toBe("invalid-json");
    expect((await asyncFailure(() => readJsonBody(post("{a:1}"), 100)))?.code).toBe("invalid-json");
    expect((await asyncFailure(() => readJsonBody(post(new Uint8Array([0x22, 0xff, 0x22])), 100)))?.code).toBe("invalid-json");
  });
});

describe("readQuery", () => {
  it("reads only the named parameters and refuses a repeated one", () => {
    expect(readQuery(new URL("https://lab.test/api/media?runId=r1&url=https%3A%2F%2Fx.test%2Fa&extra=1"), ["runId", "url"])).toEqual({
      runId: "r1",
      url: "https://x.test/a",
    });
    expect(readQuery(new URL("https://lab.test/api/gallery"), ["page"])).toEqual({});
    expect(failure(() => readQuery(new URL("https://lab.test/api/gallery?page=1&page=2"), ["page"]))?.detail).toEqual({
      field: "page",
      reason: "must appear at most once",
    });
  });
});
