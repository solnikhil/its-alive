// The `_headers` rules engine (scripts/lib/headers-file.ts), against the
// behaviour Cloudflare documents for static assets.

import { describe, expect, it } from "vitest";
import { applyHeaderRules, headerValue, matchPattern, parseHeadersFile } from "./headers-file.ts";

const at = (pathname: string, host = "example.com") => ({ host, pathname });

describe("parseHeadersFile", () => {
  it("reads rules, headers, detaches and comments", () => {
    const file = parseHeadersFile("# comment\n/secure/page\n  X-Frame-Options: DENY\n\t! Server\n\n/static/*\n  X-Robots-Tag: nosnippet\n");
    expect(file.problems).toEqual([]);
    expect(file.rules).toEqual([
      {
        pattern: "/secure/page",
        line: 2,
        entries: [
          { kind: "set", name: "X-Frame-Options", value: "DENY", line: 3 },
          { kind: "detach", name: "Server", line: 4 },
        ],
      },
      { pattern: "/static/*", line: 6, entries: [{ kind: "set", name: "X-Robots-Tag", value: "nosnippet", line: 7 }] },
    ]);
  });

  it("keeps everything after the first colon as the value", () => {
    expect(parseHeadersFile("/a\n  Link: <https://x.test/a>; rel=preload\n").rules[0]?.entries[0]).toEqual({
      kind: "set",
      name: "Link",
      value: "<https://x.test/a>; rel=preload",
      line: 2,
    });
  });

  it("reports what Cloudflare rejects or ignores", () => {
    const long = `/a\n  X: ${"y".repeat(2_000)}\n  Y: z\n`;
    expect(parseHeadersFile(long).problems).toEqual(["line 2: longer than 2000 characters, ignored"]);
    expect(parseHeadersFile("  X: y\n").problems).toEqual(["line 1: header outside any rule"]);
    expect(parseHeadersFile("/a/*/b/*\n  X: y\n").problems).toEqual(["line 1: pattern /a/*/b/* has more than one splat"]);
    expect(parseHeadersFile("/a\n  no colon here\n").problems).toEqual(['line 2: expected "Name: value" or "! Name", found no colon here', "line 1: rule /a has no headers"]);
    expect(parseHeadersFile("/a\n  Bad Name: x\n  Empty:\n  Y: z\n").problems).toEqual(['line 2: "Bad Name" is not a header name', "line 3: header Empty has no value"]);
    expect(parseHeadersFile("/a\n/b\n  X: y\n").problems).toEqual(["line 1: rule /a has no headers"]);
    expect(parseHeadersFile(Array.from({ length: 101 }, (_, index) => `/r${index}\n  X: y`).join("\n")).problems).toEqual([
      "line 201: more than 100 rules; Cloudflare ignores the rest of the file",
    ]);
  });

  it("finds rules by their first character, not by indentation, as Cloudflare does", () => {
    expect(parseHeadersFile("/a\nX: y\n    /b\n  Z: w\n").rules.map((rule) => [rule.pattern, rule.entries.length])).toEqual([
      ["/a", 1],
      ["/b", 1],
    ]);
  });

  it("keeps only the later rule's headers when a pattern repeats, at the first rule's position", () => {
    const file = parseHeadersFile("/a\n  X: 1\n/*\n  Y: 2\n/a\n  Z: 3\n");
    expect(file.rules.map((rule) => [rule.pattern, rule.entries.map((entry) => entry.name)])).toEqual([
      ["/a", ["Z"]],
      ["/*", ["Y"]],
    ]);
    expect(file.problems).toEqual(["line 5: a second rule for /a (line 1); Cloudflare keeps only this one's headers"]);
  });
});

describe("matchPattern", () => {
  it("matches exact paths only exactly", () => {
    expect(matchPattern("/frame", at("/frame"))).toEqual({});
    expect(matchPattern("/frame", at("/frame/"))).toBeUndefined();
    expect(matchPattern("/frame", at("/frame.html"))).toBeUndefined();
    expect(matchPattern("/frame", at("/framed"))).toBeUndefined();
  });

  it("matches a splat greedily and placeholders by one segment", () => {
    expect(matchPattern("/*", at("/"))).toEqual({ splat: "" });
    expect(matchPattern("/*", at("/a/b.js"))).toEqual({ splat: "a/b.js" });
    expect(matchPattern("/movies/:title", at("/movies/alien"))).toEqual({ title: "alien" });
    expect(matchPattern("/movies/:title", at("/movies/a/b"))).toBeUndefined();
  });

  it("matches absolute URLs by host, ignoring the port", () => {
    expect(matchPattern("https://:sub.workers.dev/*", at("/x", "lab.workers.dev:8787"))).toEqual({ sub: "lab", splat: "x" });
    expect(matchPattern("https://example.com/x", at("/x", "other.test"))).toBeUndefined();
  });
});

describe("applyHeaderRules", () => {
  const rules = parseHeadersFile(
    [
      "/secure/page",
      "  X-Frame-Options: DENY",
      "  X-Content-Type-Options: nosniff",
      "/static/*",
      "  X-Robots-Tag: nosnippet",
      "https://myworker.mysubdomain.workers.dev/*",
      "  X-Robots-Tag: noindex",
    ].join("\n"),
  ).rules;

  it("applies every matching rule and joins a repeated header with a comma (the documented example)", () => {
    expect(applyHeaderRules(rules, at("/static/styles.css", "myworker.mysubdomain.workers.dev"))).toEqual([["X-Robots-Tag", "nosnippet, noindex"]]);
    expect(applyHeaderRules(rules, at("/secure/page", "custom.domain"))).toEqual([
      ["X-Frame-Options", "DENY"],
      ["X-Content-Type-Options", "nosniff"],
    ]);
  });

  it("replaces a platform default instead of joining it", () => {
    const cache = parseHeadersFile("/*\n  Cache-Control: no-store\n").rules;
    expect(applyHeaderRules(cache, at("/a"), [["Cache-Control", "public, max-age=0, must-revalidate"]])).toEqual([["Cache-Control", "no-store"]]);
  });

  it("detaches only what earlier rules added, in file order", () => {
    const after = parseHeadersFile("/*\n  Content-Security-Policy: default-src 'self'\n/a.jpg\n  ! Content-Security-Policy\n  Content-Security-Policy: img-src data:\n").rules;
    expect(applyHeaderRules(after, at("/a.jpg"))).toEqual([["Content-Security-Policy", "img-src data:"]]);
    const before = parseHeadersFile("/a.jpg\n  ! Content-Security-Policy\n  Content-Security-Policy: img-src data:\n/*\n  Content-Security-Policy: default-src 'self'\n").rules;
    expect(applyHeaderRules(before, at("/a.jpg"))).toEqual([["Content-Security-Policy", "img-src data:, default-src 'self'"]]);
  });

  it("detaches before it sets within one rule, whatever the line order", () => {
    const setThenDetach = parseHeadersFile("/*\n  Content-Security-Policy: default-src 'self'\n/a\n  Content-Security-Policy: img-src data:\n  ! Content-Security-Policy\n").rules;
    expect(applyHeaderRules(setThenDetach, at("/a"))).toEqual([["Content-Security-Policy", "img-src data:"]]);
  });

  it("joins two lines of one header in one rule", () => {
    expect(applyHeaderRules(parseHeadersFile("/a\n  X-Robots-Tag: a\n  x-robots-tag: b\n").rules, at("/a"))).toEqual([["X-Robots-Tag", "a, b"]]);
  });

  it("detaches a platform header", () => {
    expect(applyHeaderRules(parseHeadersFile("/*\n  ! ETag\n").rules, at("/x"), [["ETag", '"1"'], ["Content-Type", "text/html"]])).toEqual([["Content-Type", "text/html"]]);
  });

  it("fills :splat and placeholders into values", () => {
    const rules2 = parseHeadersFile("/movies/:title\n  x-movie-name: You are watching \":title\"\n/files/*\n  Link: </:splat>\n").rules;
    expect(applyHeaderRules(rules2, at("/movies/alien"))).toEqual([["x-movie-name", 'You are watching "alien"']]);
    expect(applyHeaderRules(rules2, at("/files/a/b"))).toEqual([["Link", "</a/b>"]]);
  });

  it("looks headers up without regard to case", () => {
    expect(headerValue([["Content-Security-Policy", "x"]], "content-security-policy")).toBe("x");
    expect(headerValue([], "x")).toBeUndefined();
  });
});
